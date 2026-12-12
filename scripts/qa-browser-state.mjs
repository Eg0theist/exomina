import {readFile, writeFile} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {_electron} from 'playwright';
import {createRenderedQaOutput, killQaProcessTree, QA_HEADLESS_LAUNCHER_GUARD} from './qa-rendered-output.mjs';
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
export async function runBrowserStateQa({mode='verify'}={}){
  if(!['baseline','verify'].includes(mode))throw Error('Unsupported mode');
  const {output, scratch, finish} = await createRenderedQaOutput('exomina-browser-state-');
  const reportPath = path.join(output, 'report.json');
  const profile = path.join(scratch, 'profile');
  const launcher = path.join(scratch, 'launcher.cjs');
  await writeFile(launcher + '.json', JSON.stringify({
    profile,
    backendUrl: pathToFileURL(path.join(root,'scripts/qa-browser-state-host.mjs')).href,
    output,
    reportPath,
    mode
  }), 'utf8');
  await writeFile(launcher,`const launchData = require(__filename + '.json');\n${QA_HEADLESS_LAUNCHER_GUARD}
const {app}=require('electron');app.setPath('userData',launchData.profile);app.setPath('sessionData',launchData.profile);app.on('window-all-closed',()=>{});app.whenReady().then(async()=>{const {runBrowserStateHost}=await import(launchData.backendUrl);await runBrowserStateHost({output:launchData.output,reportPath:launchData.reportPath,mode:launchData.mode});}).catch(error=>{console.error(error);app.exit(1)});`);
  const env={...process.env};delete env.ELECTRON_RUN_AS_NODE;
  for(const key of Object.keys(env))if(/(?:token|secret|password|api_?key|credential|authorization)/i.test(key))delete env[key];
  const application=await _electron.launch({args:[launcher],cwd:root,env,timeout:15000});
  const child=application.process();let timedOut=false;
  const timer=setTimeout(()=>{timedOut=true;killQaProcessTree(child);},45000);
  try{
    if (child.exitCode === null && child.signalCode === null) {
      await new Promise(resolve => child.once('exit', resolve));
    }
    if(timedOut)throw Error('Synthetic browser state run exceeded45seconds: '+output);
    const report = JSON.parse(await readFile(reportPath, 'utf8'));
    if (process.env.EXOMINA_QA_VISUALS === '1' && report.capturePath) {
      const capture = await readFile(report.capturePath);
      console.log('QA_VISUAL ' + capture.toString('base64'));
    }
    if (child.exitCode === 0) {
      await finish(report);
    }
    return {...report, exitCode: child.exitCode, output};
  }finally{clearTimeout(timer);}
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  const report=await runBrowserStateQa({mode:process.argv[2]||'verify'});console.log(JSON.stringify(report,null,2));
  if(!report.passed||report.exitCode!==0)process.exitCode=1;
}
