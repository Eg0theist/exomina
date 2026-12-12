import test from 'node:test';import assert from 'node:assert/strict';import {EventEmitter} from 'node:events';import {PassThrough} from 'node:stream';
import {mkdtemp,rm} from 'node:fs/promises';import os from 'node:os';import path from 'node:path';
import {LocalDictation} from '../desktop/dictation-local.mjs';import {DictationRecorder} from '../src/dictation-recorder.js';import {releaseLocalModel} from '../desktop/decision-local-llm.mjs';
test('stop and close kill active recognizer and reject transcript',async t=>{
 for(const method of ['stop','close']){
 const dir=await mkdtemp(path.join(os.tmpdir(),'recognizer-'));try{
 let child;const service=new LocalDictation({root:dir,platform:'win32',arch:'x64',verifyImpl:async()=>{},spawnImpl(){child=new EventEmitter();child.stdout=new PassThrough();child.stderr=new PassThrough();child.kill=()=>{child.killed=true;};return child;}});
 const run=await service.start(),r=new DictationRecorder();r.append(new Float32Array(16000),16000);
 const pending=service.transcribe({sessionId:run.sessionId,wav:r.finish()}),reject=assert.rejects(pending,/stopped/);
 while(!child)await new Promise(resolve=>setImmediate(resolve));service[method]();assert.equal(child.killed,true);child.emit('close',0);await reject;await service.settled();assert.equal(service.busy,false);
 }finally{await rm(dir,{recursive:true,force:true});}
 }
});
test('Ollama release is real request, LM Studio lifecycle is server owned',async()=>{
 const calls=[],fetchImpl=async(...args)=>{calls.push(args);return {ok:true,json:async()=>({})};};
 assert.equal(await releaseLocalModel({name:'Ollama',url:'http://127.0.0.1:11434/v1',model:'synthetic'},{fetchImpl}),true);
 assert.equal(JSON.parse(calls[0][1].body).keep_alive,0);
 assert.equal(await releaseLocalModel({name:'LM Studio'},{fetchImpl}),false);assert.equal(calls.length,1);
});
