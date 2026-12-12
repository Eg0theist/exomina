import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {StdioMcpClient,ExternalMcpTools,toolAlias} from '../desktop/external-mcp.mjs';
import {localConfig,remoteConfig,gate} from './support/mcp-session-cases.mjs';

test('stdio terminal observer runs once after pending rejection and cannot escape the native callback',async()=>{
 const client=new StdioMcpClient(localConfig);let callbacks=0;
 try{await client.connect();const pending=client.request('tools/call',{name:'echo',arguments:{hold:true}});const rejected=assert.rejects(pending,/stopped/);client.onclose=()=>{callbacks++;assert.equal(client.dead,true);assert.equal(client.pending.size,0);throw Error('Synthetic observer failure');};const closed=once(client.child,'close');client.write({jsonrpc:'2.0',method:'fixture/stop'});await closed;await rejected;assert.equal(callbacks,1);await client.close();assert.equal(callbacks,1);}finally{await client.close();}
});

test('known death during the final settings await dispatches no request',async()=>{
 const entered=gate(),release=gate();let prepared=false,calls=0;const client={dead:false,async connect(){},async listTools(){return [{name:'echo',inputSchema:{type:'object'}}];},async request(){calls++;return {content:[]};},async close(){this.dead=true;this.onclose?.();}};
 const manager=new ExternalMcpTools({getSettings:async()=>{if(prepared){entered.resolve();await release.promise;}return {externalMcpServers:[remoteConfig]};},approve:()=>true,prepareCall:()=>{prepared=true;},createRemoteClient:()=>client});
 try{await manager.refresh();const pending=manager.call(toolAlias(remoteConfig.id,'echo'),{});await entered.promise;await client.close();release.resolve();const result=await pending;assert.equal(result.isError,true);assert.match(result.content[0].text,/disconnected.*inspect the target/i);assert.equal(calls,0);}finally{release.resolve();await manager.close();}
});

test('terminal discovery cleanup failure preserves its original client handle',async()=>{
 let rejectCleanup=false;const client={dead:false,async connect(){},async listTools(){return [{name:'echo',inputSchema:{type:'object'}}];},async close(){if(rejectCleanup)throw Error('Synthetic cleanup unconfirmed');this.dead=true;this.onclose?.();}};
 const manager=new ExternalMcpTools({getSettings:()=>({externalMcpServers:[remoteConfig]}),approve:()=>true,createRemoteClient:()=>client});
 try{await manager.refresh();client.dead=true;client.onclose();rejectCleanup=true;await assert.rejects(manager.refresh(),/unconfirmed/);assert.equal(manager.clients.get(remoteConfig.id).client,client);assert.equal(manager.status[0].connected,false);assert.equal(manager.definitions.length,0);}finally{rejectCleanup=false;await manager.close();}
});

test('initialization failure keeps one actionable status even for a client without a close observer',async()=>{
 const client={async connect(){throw Error('Synthetic initialization refusal');},async close(){this.dead=true;}};const manager=new ExternalMcpTools({getSettings:()=>({externalMcpServers:[remoteConfig]}),approve:()=>true,createRemoteClient:()=>client});try{await manager.refresh();assert.equal(manager.status.length,1);assert.equal(manager.status[0].connected,false);assert.match(manager.status[0].error,/initialization refusal/);assert.equal(manager.definitions.length,0);}finally{await manager.close();}
});

test('failed initialization and unconfirmed cleanup keep the handle and original diagnostic',async()=>{
 let cleanupFails=true,closes=0;const client={dead:false,async connect(){throw Error('Synthetic initialization refusal');},async close(){closes++;this.dead=true;this.onclose?.();if(cleanupFails)throw Error('synthetic stop unconfirmed');}};const seen=[];let manager;manager=new ExternalMcpTools({getSettings:()=>({externalMcpServers:[remoteConfig]}),approve:()=>true,createRemoteClient:()=>client,emit:()=>seen.push(structuredClone(manager.status))});try{await manager.refresh();assert.equal(manager.status.length,1);assert.match(manager.status[0].error,/initialization refusal.*cleanup was not confirmed/);assert.deepEqual(seen.at(-1),manager.status);assert.ok(manager.stopping.get(remoteConfig.id).has(client));assert.equal(manager.definitions.length,0);cleanupFails=false;await manager.disconnect(remoteConfig.id);assert.equal(closes,2);assert.equal(manager.stopping.has(remoteConfig.id),false);}finally{cleanupFails=false;await manager.close();}
});

test('revocation after connect retains an unregistered handle when close fails',async()=>{
 let connected=false,cleanupFails=true;const client={async connect(){connected=true;},async close(){if(cleanupFails)throw Error('Synthetic cleanup unconfirmed');this.dead=true;this.onclose?.();}};const manager=new ExternalMcpTools({getSettings:()=>({externalMcpServers:connected?[]:[remoteConfig]}),approve:()=>true,createRemoteClient:()=>client});try{await manager.refresh();assert.equal(manager.definitions.length,0);assert.ok(manager.stopping.get(remoteConfig.id).has(client));cleanupFails=false;await manager.disconnect(remoteConfig.id);assert.equal(manager.stopping.has(remoteConfig.id),false);}finally{cleanupFails=false;await manager.close();}
});
