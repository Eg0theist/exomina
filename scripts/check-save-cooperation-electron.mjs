// Exercise production storage modules with Electron's bundled Node, without
// starting the app or opening an owner profile. All test scratch is synthetic.
import electron from 'electron';
import {spawn} from 'node:child_process';
const tests=[
  'test/state-journal-cooperation.test.mjs',
  'test/state-journal.test.mjs',
  'test/store-backpressure.test.mjs',
  'test/durable-state.test.mjs',
  'test/complete-writes.test.mjs'
];
const child=spawn(electron,['--test',...tests],{
  cwd:new URL('../',import.meta.url),env:{...process.env,ELECTRON_RUN_AS_NODE:'1'},
  stdio:'inherit',windowsHide:true
});
child.on('error',error=>{console.error(error.message);process.exitCode=1;});
child.on('exit',(code,signal)=>{if(signal)console.error('Electron storage checks ended with '+signal);process.exitCode=code??1;});
