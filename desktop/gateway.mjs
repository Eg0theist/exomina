import http from 'node:http';
import {randomBytes,createHash,timingSafeEqual} from 'node:crypto';
export async function createGateway({definitions,callTool,isActive,getRun,keepAliveMs=15000}){
  // A shared server never hands its root credential to a runtime. Capabilities
  // bind to the exact active run object, so a later turn cannot revive one.
  const token=getRun?undefined:randomBytes(32).toString('hex'),leases=new Map();
  let closed = false;
  const digest=value=>createHash('sha256').update(value).digest('hex');
  const current = lease => !closed && isActive(lease.conversationId)
    && getRun(lease.conversationId) === lease.run;
  function forConversation(conversationId){
    if (closed) {
      throw Error('The Exomina tool gateway is closed.');
    }
    if(!getRun)throw Error('This dedicated gateway does not issue shared capabilities.');
    const run=getRun(conversationId);if(!run||!isActive(conversationId))throw Error('This conversation has no active run.');
    for(const [key,lease]of leases)if(!current(lease))leases.delete(key);
    if(leases.size>=256)throw Error('Too many active tool bridge capabilities.');
    const secret=randomBytes(32).toString('hex'),key=digest(secret),lease={conversationId,run};leases.set(key,lease);
    return {url:address,token:secret,get script(){return result.script;},revoke(){leases.delete(key);}};
  }
  const server=http.createServer(async(req,res)=>{
    res.setHeader('Content-Type','application/json');res.setHeader('Cache-Control','no-store');
    const given=Buffer.from(String(req.headers.authorization||'').replace(/^Bearer /,''));
    const lease=getRun&&given.length===64?leases.get(digest(given)):null;
    const expected=Buffer.from(token||'');
    const authenticated=getRun?!!lease&&current(lease):given.length===expected.length&&timingSafeEqual(given,expected);
    if(req.headers.origin||!authenticated){res.writeHead(403);res.end('{}');return}
    if(req.method!=='POST'||req.url!=='/rpc'){res.writeHead(404);res.end('{}');return}
    const chunks=[];let size=0;try{for await(const chunk of req){size+=chunk.length;if(size>1048576)throw Error('Request too large');chunks.push(chunk);}
      const {method,params,conversationId}=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks,size)));
      if(lease&&conversationId!==lease.conversationId)throw Error('The tool capability belongs to another conversation.');
      if (closed || !isActive(conversationId) || (lease && !current(lease))) {
        throw Error('This conversation has no active run.');
      }
      const scope=lease?{isActive:()=>current(lease)}:undefined;
      if (method === 'tools/list') {
        res.end(JSON.stringify({tools: definitions(conversationId, scope)}));
        return;
      }
      if (method !== 'tools/call') {
        throw Error('Unsupported gateway method');
      }

      const stream = req.headers['x-exomina-stream'] === '1';
      let heartbeat;
      if (stream) {
        // Whitespace keeps the connection alive while a long tool call runs.
        res.setHeader('X-Exomina-Stream', '1');
        res.writeHead(200);
        res.write(' ');
        heartbeat = setInterval(() => {
          if (!closed && !res.writableEnded && !res.destroyed) {
            res.write(' ');
          }
        }, keepAliveMs);
        heartbeat.unref();
        res.once('close', () => clearInterval(heartbeat));
      }
      try {
        const result = await callTool(params.name, params.arguments || {}, conversationId, scope);
        if (!closed && !res.destroyed) {
          res.end(JSON.stringify(stream ? {ok: true, result} : result));
        }
      } finally {
        clearInterval(heartbeat);
      }
    } catch (error) {
      if (closed || res.destroyed) {
        return;
      }
      // Only a single message belongs on the wire. Never stringify a thrown object.
      const message = typeof error?.message === 'string' && !/[\r\n]/.test(error.message) ? error.message : 'The tool call failed.';
      if (res.headersSent) {
        if (!res.writableEnded) {
          res.end(JSON.stringify({ok: false, error: message}));
        }
        return;
      }
      res.writeHead(400);
      res.end(JSON.stringify({error: message}));
    }
  });
  await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve)});
  const address=`http://127.0.0.1:${server.address().port}/rpc`;
  const result = {
    url: address,
    token,
    ...(getRun ? {forConversation} : {}),
    close() {
      if (closed) {
        return;
      }
      closed = true;
      leases.clear();
      // This ends the transport. The tool's own lifecycle governs admitted work.
      server.close();
      server.closeAllConnections();
    },
  };
  return result;
}
