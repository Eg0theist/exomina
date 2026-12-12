// Stand-in for the app during an update handoff: starts the update coordinator
// with the production command, waits for its acknowledgement, then exits the
// way the app does when it closes for an update. Prints one JSON line.
import {spawn} from 'node:child_process';
import {readFileSync} from 'node:fs';
import path from 'node:path';
import {updateHandoffCommand} from '../../desktop/updates.mjs';
const input=JSON.parse(process.argv[2]);
const {args,options}=updateHandoffCommand({...input,appPid:process.pid});
const child=spawn(path.join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe'),args,options);
const deadline=Date.now()+20000;
setInterval(()=>{
  let ready=null;try{ready=JSON.parse(readFileSync(path.join(input.stateDir,'update-ready.json'),'utf8'));}catch{}
  const acknowledged=ready?.attemptId===input.attemptId&&ready.pid===child.pid;
  if(!acknowledged&&Date.now()<deadline)return;
  console.log(JSON.stringify({acknowledged,childPid:child.pid,exitCode:child.exitCode,supervisorPid:ready?.supervisorPid??null}));
  if(!acknowledged)child.kill();
  process.exit(0);
},50);
