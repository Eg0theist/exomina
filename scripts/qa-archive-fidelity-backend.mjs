// Synthetic profile and IPC only; archive/search/export are production services.
import path from 'node:path';
import {ArchiveStore} from '../desktop/archive.mjs';
import {writeDataExportFile} from '../desktop/data-export.mjs';
import {PROVIDER_CATALOG} from '../desktop/provider-catalog.mjs';

export async function archiveFidelityBackend(profile){
 const archive=new ArchiveStore(profile);await archive.init();
 const original='\uFEFFBEFORE\0AFTER_NUL SUFFIXNEEDLE café 🛰 e\u0301\nOriginal final line';
 const title='\uFEFFArchive\0 title tail',sourceFile='synthetic\0source-tail.json';
 const long='\uFEFFLong\0'+('雪😀 page '.repeat(1900))+' FARNEEDLE final';
 try{
  await archive.importDocuments([
   {provider:'synthetic',kind:'memory',title,text:original,sourceFile,sourceId:'source\0tail'},
   {provider:'synthetic',kind:'conversation',title:'Long source',text:long,sourceFile:'long.json',sourceId:'long-source'},
  ]);
 }catch(error){archive.close();throw error;}
 const calls=[],exports=[],searches=[];
 const settings={provider:'codex',model:'auto',memoryEnabled:true,memoryCapture:'automatic',autoTitle:false,chatMemorySummaries:false,appearance:{motion:'reduced',companionEnabled:false},decisionLayer:{enabled:false},agent:{enabled:false}};
 const store={state:{settings,conversations:[]}},memory={list:async()=>[]};
 const bootstrap=()=>({settings,providers:PROVIDER_CATALOG,connections:[],providerModels:{},conversations:[],memories:[],memoryReview:{unreviewedCount:0},archive:archive.summary(),activeRuns:[],queues:{},approvals:[],tools:[],usage:{},version:'synthetic',runtime:{capabilities:{localFiles:true,nativeBrowser:false,desktopControl:false}},security:{ready:true,protected:false,supported:true,needsRecovery:false}});
 return {archive,original,title,sourceFile,long,calls,exports,searches,
  async invoke(method,payload={}){
   calls.push({method,payload});
   switch(method){
    case 'bootstrap':return bootstrap();
    case 'security.status':return {ready:true,mode:'standard',protected:false,supported:true,needsRecovery:false};
    case 'settings.save':Object.assign(settings,payload);return settings;
    case 'archive.search':{
     const result=archive.search(payload.query,payload.limit);searches.push({query:payload.query,fts:archive.fts,total:result.total});return result;
    }
    case 'archive.read':return archive.read(payload.id,payload.offset,payload.limit);
    case 'data.export':{
     const target=path.join(profile,'export-'+exports.length+(payload.format==='markdown'?'.md':'.json'));
     const result=await writeDataExportFile({store,memory,archive},payload,target);exports.push({target,input:payload});return result;
    }
    case 'data.exportInfo':return {};
    case 'themes.live':case 'themes.list':case 'memory.search':case 'memory.list':case 'memory.quality':case 'notes.list':case 'scratchpad.list':return [];
    case 'scratchpad.status':return {notes:[],total:0};
    case 'features.view':return {packages:[],previews:[],warning:''};
    case 'update.status':return {supported:false};
    default:return {};
   }
  },
  close(){archive.close();}
 };
}
