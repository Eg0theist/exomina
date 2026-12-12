// Short-lived fixed-query worker. The parent supplies only its own temporary snapshot.
import {querySqliteSnapshot} from './workspace-sqlite-query.mjs';
import {readSqliteWorkerRequest} from './workspace-sqlite-protocol.mjs';
try{
 const request = await readSqliteWorkerRequest(process.stdin);
 const started = performance.now();
 const result = querySqliteSnapshot(request.file, request.options, request.delivery);
 process.stdout.write(JSON.stringify({ok:true,result,stats:{queryMs:performance.now()-started,rssBytes:process.memoryUsage().rss,maxRssKiB:process.resourceUsage().maxRSS}}));
}catch(error){
 // Fixed refusals only. Native SQL errors can quote source identifiers or schema.
 const message=error.code==='WORKSPACE_SQLITE_REFUSED'?error.message:'SQLite snapshot could not be inspected with the supported literal-table contract.';
 process.stdout.write(JSON.stringify({ok:false,error:message}));process.exitCode=1;
}
