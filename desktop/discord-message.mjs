import {createHash} from 'node:crypto';
import {recordDeliveryProgress} from './delivery-contract.mjs';
import {chunk} from './messaging.mjs';

export const DISCORD_MESSAGE_TOOL={name:'discord_message',description:'Send a message as Exomina’s connected Discord bot to a paired private DM. recipients lists available DMs, send goes straight to the user’s own Discord account (the one chosen to receive desktop requests) and asks approval for the exact recipient and full text for anyone else, receipt checks a previous request without sending again. Supply a stable requestId for each intended message and reuse it after an uncertain result. Interrupted or partially delivered requests are never replayed. No arbitrary users, servers, credentials or account changes. Available only in an active saved desktop chat.',inputSchema:{type:'object',properties:{action:{type:'string',enum:['recipients','send','receipt']},recipient:{type:'string',pattern:'^[0-9]{1,32}$',description:'Exact paired DM id from recipients.'},text:{type:'string',minLength:1,maxLength:10000},requestId:{type:'string',pattern:'^[A-Za-z0-9_-]{8,100}$',description:'Stable unique id for this exact message. Reuse on an uncertain response; never invent a new id to retry.'},verify:{type:'boolean',description:'For receipt only: read acknowledged message IDs back from Discord and check the bot author and content hashes.'}},required:['action'],additionalProperties:false}};
const hash=value=>createHash('sha256').update(value).digest('hex');
const stamp=()=>new Date().toISOString();
// Unprompted messages to the user's own DM; beyond this, each one asks again.
export const OWNER_HOURLY=20;

/** Exact outgoing text is reviewed once and never reconstructed from a receipt.
 * The saved record precedes dispatch; an interrupted record cannot be replayed.
 * The existing MessagingHub owns credentials and the paired-recipient boundary. */
export class DiscordMessages {
  constructor({getChat,getScope,getHub,check,approve,save}){
    Object.assign(this,{getChat,getScope,getHub,check,approve,save});this.pending=new Map();
  }
  access(id,action){
    const chat=this.getChat(id),scope=this.getScope(id);
    if(!chat||chat.private||chat.archived||chat.channel||chat.background)throw Error('Discord messages require a saved desktop chat.');
    if(!scope?.active||scope.cancelled)throw Error('The Discord message task has stopped.');
    if(chat.noteWork||scope.noteWork||scope.discovery||scope.rnd||scope.followup||scope.scheduled||scope.delegated||scope.client)throw Error('Discord messages are unavailable in scoped or unattended tasks.');
    this.check(action,id);return chat;
  }
  action(kind,recipient=''){return {kind,tool:'discord_message',target:recipient?`discord:${recipient}`:'discord'};}
  recipients(){
    const owner=this.owner();
    return (this.getHub()?.recipients('discord')||[]).map(row=>row.chatKey===owner?{...row,owner:true}:row);
  }
  /** The user's own DM: the account they chose to receive desktop requests. */
  owner(){try{return this.getHub()?.desktopIdentity?.()?.chatKey||'';}catch{return '';}}
  ownerNotice(){
    return this.owner()?`Only paired private DMs are available. Messages to the user's own account (owner: true) send without approval, up to ${OWNER_HOURLY} per hour per chat; other recipients need approval.`:
      'Only paired private DMs are available. Sending requires approval. To let tasks message the user without approval, the user chooses their account under Settings → Messaging → Discord → "Send desktop requests to Discord".';
  }
  view(record){
    const acknowledged=record.parts.filter(p=>p.status==='acknowledged');
    return {requestId:record.requestId,recipient:record.recipient,name:record.name,status:record.status,createdAt:record.createdAt,updatedAt:record.updatedAt,sha256:record.sha256,bytes:record.bytes,parts:structuredClone(record.parts),acknowledgedParts:acknowledged.length,delivered:record.status==='acknowledged',notice:record.status==='acknowledged'?'Discord acknowledged these messages. This does not establish that the recipient read them.':'This request will not be sent again. Reconcile any dispatching part in Discord before creating another request.'};
  }
  async call(args,id){
    if(!args||typeof args!=='object'||Array.isArray(args)||Object.keys(args).some(k=>!['action','recipient','text','requestId','verify'].includes(k)))throw Error('Use only documented discord_message fields.');
    const {action,recipient,text,requestId,verify}=args;
    if(!['recipients','send','receipt'].includes(action))throw Error('Choose recipients, send or receipt.');
    this.access(id,this.action(action==='send'?'external':'read',recipient));
    if(action==='recipients'){
      if(Object.keys(args).some(k=>k!=='action'))throw Error('recipients accepts action only.');
      return {channel:'discord',sender:'Exomina bot',recipients:this.recipients(),notice:this.ownerNotice()};
    }
    if(typeof requestId!=='string'||! /^(?:[A-Za-z0-9_-]{8,100})$/.test(requestId))throw Error('Supply a stable requestId of 8–100 letters, digits, underscores or hyphens.');
    if(action==='receipt'){
      if(recipient!==undefined||text!==undefined||verify!==undefined&&typeof verify!=='boolean')throw Error('receipt accepts requestId and optional verify only.');
      const record=this.getChat(id).discordOutbox?.find(r=>r.requestId===requestId);
      if(!record)throw Error('No Discord message receipt for this request in this chat.');
      const result=this.view(record);
      if(verify)result.verification=await this.verify(record,id);
      return result;
    }
    if(verify!==undefined||typeof recipient!=='string'||!/^\d{1,32}$/.test(recipient)||typeof text!=='string'||!text.trim()||text.length>10000||/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(text))throw Error('send requires a paired recipient and 1–10000 characters of message text.');
    // Snapshot primitives before the first await; callers cannot edit approved text.
    const input=Object.freeze({action,recipient,text,requestId});
    const digest=hash(JSON.stringify({recipient,text})),key=JSON.stringify([id,requestId]);
    const previous=this.getChat(id).discordOutbox?.find(r=>r.requestId===requestId);
    if(previous){
      if(previous.digest!==digest)throw Error('This requestId already belongs to a different message.');
      return this.view(previous);
    }
    const pending=this.pending.get(key);
    if(pending){if(pending.digest!==digest)throw Error('This requestId is waiting on a different message.');return pending.promise;}
    const promise=this.send(input,id,digest).finally(()=>this.pending.delete(key));
    this.pending.set(key,{digest,promise});return promise;
  }
  async send(input,id,digest){
    const {recipient,text,requestId}=input,action=this.action('external',recipient);
    const chat=this.access(id,action),hub=this.getHub();
    if((chat.discordOutbox?.length||0)>=200)throw Error('This chat already has 200 Discord message receipts. Use a new chat; existing receipts are retained.');
    const target=this.recipients().find(row=>row.chatKey===recipient);
    if(!target)throw Error('Choose a paired private DM from recipients.');
    const binding=hub.scheduledDeliveryBinding('discord',recipient);
    const fresh=()=>{
      if(this.access(id,action)!==chat||this.getHub()!==hub||hub.scheduledDeliveryBinding('discord',recipient)!==binding)throw Error('The paired recipient, connection or chat changed. Nothing further will be sent.');
      return true;
    };
    fresh();
    const detail=JSON.stringify({sender:'Exomina bot',recipient:{id:recipient,name:target.name},requestId,messages:chunk(text,1900)},null,2);
    if(detail.length>24000)throw Error('The full Discord message exceeds the approval display limit. Shorten it before sending.');
    // Messaging the user's own account is how a task reaches them while they are away;
    // a desktop approval for it would wait for the very person who is not there.
    const sentRecently=(chat.discordOutbox||[]).filter(r=>r.unprompted&&Date.now()-Date.parse(r.createdAt)<3600_000).length;
    const unprompted=this.owner()===recipient&&sentRecently<OWNER_HOURLY;
    if(!unprompted){
      const decision=await this.approve({conversationId:id,action,input,requireConfirmation:true,title:'Send a Discord message as Exomina?',detail});
      const approved=typeof decision==='object'&&decision?decision.approved:decision;
      if(!approved)throw Error(decision?.timedOut?'Discord message was not sent: nobody answered the approval before it expired. The user did not decline it.':decision?.stopped?'Discord message was not sent: the reply stopped before the approval was answered.':'Discord message was not sent: approval declined.');
    }
    fresh();
    if(unprompted&&this.owner()!==recipient)throw Error('The Discord account that receives desktop requests changed. Nothing was sent.');
    // Do not prune these keys: forgetting an uncertain dispatch permits duplicates.
    const record={requestId,digest,recipient,name:target.name,sha256:hash(text),bytes:Buffer.byteLength(text,'utf8'),status:'prepared',parts:[],createdAt:stamp(),updatedAt:stamp(),...(unprompted?{unprompted:true}:{})};
    (chat.discordOutbox??=[]).push(record);
    try{
      await this.save();fresh();
      await hub.sendScheduled('discord',recipient,text,{validate:fresh,onProgress:async progress=>{
        recordDeliveryProgress(record,progress,stamp());record.status='dispatching';record.updatedAt=stamp();await this.save();
      }});
      record.status='acknowledged';record.updatedAt=stamp();await this.save();
    }catch{
      record.status=record.parts.some(p=>p.status==='dispatching')?'uncertain':record.parts.length?'partial':'not_sent';record.updatedAt=stamp();
      await this.save().catch(()=>{});
      // Transport errors are deliberately not echoed; the receipt, not an error
      // string that could contain remote data, says what was observed.
      return this.view(record);
    }
    return this.view(record);
  }
  async verify(record,id){
    const action=this.action('read',record.recipient),hub=this.getHub();
    this.access(id,action);
    const binding=hub?.scheduledDeliveryBinding('discord',record.recipient),bridge=hub?.bridges.get('discord');
    const fresh=()=>{this.access(id,action);if(this.getHub()!==hub||hub.scheduledDeliveryBinding('discord',record.recipient)!==binding||hub.bridges.get('discord')!==bridge)throw Error('The Discord connection changed.');return true;};
    if(!bridge?.me?.id||!record.parts.length||record.parts.some(p=>p.status!=='acknowledged'))return {status:'unavailable',notice:'Only acknowledged messages can be checked. Reconcile uncertain dispatches in Discord.'};
    for(const part of record.parts){
      if(!/^\d{1,32}$/.test(part.messageId||''))throw Error('Invalid saved Discord message reference.');
      fresh();
      const message=await bridge.rest(`/channels/${record.recipient}/messages/${part.messageId}`,undefined,'GET',undefined,fresh);
      fresh();
      if(message?.id!==part.messageId||message.channel_id!==record.recipient||message.author?.id!==bridge.me.id||message.author?.bot!==true||typeof message.content!=='string'||hash(message.content)!==part.sha256)return {status:'contradicted',notice:'Discord no longer returns the recorded bot message with identical content.'};
    }
    return {status:'verified',checkedAt:stamp(),notice:'Discord returned every recorded message with the expected bot author and exact content. Reading by the recipient remains unknown.'};
  }
}
