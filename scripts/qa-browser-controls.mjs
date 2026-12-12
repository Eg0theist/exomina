import {readFile, writeFile} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {_electron} from 'playwright';
import {createRenderedQaOutput, killQaProcessTree, QA_HEADLESS_LAUNCHER_GUARD} from './qa-rendered-output.mjs';

const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
// Use a fresh synthetic Chromium profile in OS temporary storage.
export async function runBrowserControlsQa(){
  const {output, scratch, finish} = await createRenderedQaOutput('exomina-browser-controls-');
  const reportPath = path.join(output, 'report.json');
  const profile = path.join(scratch, 'profile');
  const launcher = path.join(scratch, 'launcher.cjs');
  await writeFile(launcher,`${QA_HEADLESS_LAUNCHER_GUARD}
const {app}=require('electron');
app.setPath('userData',${JSON.stringify(profile)});app.setPath('sessionData',${JSON.stringify(profile)});
app.on('window-all-closed',()=>{});
app.whenReady().then(async()=>{
  const {runBrowserControlsHost}=await import(${JSON.stringify(pathToFileURL(path.join(root,'scripts/qa-browser-controls-host.mjs')).href)});
  await runBrowserControlsHost({output:${JSON.stringify(output)},reportPath:${JSON.stringify(reportPath)}});
}).catch(error=>{console.error(error);app.exit(1)});`);
  const env={...process.env};delete env.ELECTRON_RUN_AS_NODE;
  for(const key of Object.keys(env))if(/(?:token|secret|password|api_?key|credential|authorization)/i.test(key))delete env[key];
  const application=await _electron.launch({args:[launcher],cwd:root,env,timeout:20000});
  const child=application.process();let timedOut=false;
  const timer=setTimeout(()=>{timedOut=true;killQaProcessTree(child);},75000);
  try{
    if (child.exitCode === null && child.signalCode === null) {
      await new Promise(resolve => child.once('exit', resolve));
    }
    if(timedOut)throw Error('Synthetic browser controls exceeded 75 seconds: '+output);
    const report = JSON.parse(await readFile(reportPath, 'utf8'));
    if (child.exitCode === 0) {
      await finish(report);
    }
    return {...report, exitCode: child.exitCode, output, reportPath};
  }finally{clearTimeout(timer);}
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  const report=await runBrowserControlsQa();console.log(JSON.stringify(report,null,2));
  if(!report.passed||report.exitCode!==0)process.exitCode=1;
}
