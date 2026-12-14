// The existing manual beta channel is separate from authenticated automatic updates.
// Only the five installers qualified in this same trusted workflow may be published.
import {readFile,writeFile,readdir,mkdir} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {createReadStream} from 'node:fs';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
const digest=async file=>{const h=createHash('sha256');for await(const chunk of createReadStream(file))h.update(chunk);return h.digest('hex');};
async function filesIn(directory){
 const result=[];
 for(const item of await readdir(directory,{withFileTypes:true})){
  const file=path.join(directory,item.name);
  if(item.isSymbolicLink())throw Error('Release inputs cannot contain links.');
  if(item.isDirectory())result.push(...await filesIn(file));else if(item.isFile())result.push(file);
 }
 return result;
}
export async function qualifyManualBeta(directory,version){
 if(!/^\d+\.\d+\.\d+$/.test(version))throw Error('Use the exact stable-format package version.');
 const files=await filesIn(path.resolve(directory));
 const one=name=>{const matches=files.filter(file=>path.basename(file)===name);if(matches.length!==1)throw Error('Expected exactly one '+name);return matches[0];};
 const read=async name=>JSON.parse(await readFile(one(name),'utf8'));
 const expected=[['windows','x64','windows-x64-Setup.exe'],['darwin','arm64','macos-arm64.dmg'],['darwin','x64','macos-x64.dmg'],['linux','x64','linux-amd64.deb'],['linux','arm64','linux-arm64.deb']];
 const installers=[];
 for(const [platform,arch,suffix]of expected){
  const name=`Exomina-Beta-${version}-${suffix}`,file=one(name);installers.push({platform,arch,name,file,sha256:await digest(file)});
 }
 const install=await read('windows-install.json'),startup=await read('windows-startup.json'),connector=await read('windows-connector.json'),windows=installers[0];
 if(install.ok!==true||startup.ok!==true||connector.passed!==true||install.installerSha256!==windows.sha256||startup.installerSha256!==windows.sha256||connector.installerSha256!==windows.sha256||install.build?.version!==version||startup.buildStamp?.version!==version||connector.version!==version)throw Error('Windows qualification does not match the exact installer and version.');
 const native=[];
 for(const file of files.filter(file=>path.basename(file)==='native-install-report.json'))native.push(JSON.parse(await readFile(file,'utf8')));
 for(const item of installers.slice(1)){
  const reports=native.filter(report=>report.platform===item.platform&&report.arch===item.arch);
  if(reports.length!==1||reports[0].passed!==true||reports[0].installer!==item.name||reports[0].sha256!==item.sha256)throw Error('Native qualification does not match '+item.name);
 }
 const knownIssues=[];
 return {version,installers,knownIssues,qualification:{windowsInstall:true,windowsInstalledStartup:true,windowsConnectorInput:connector.passed,nativeInstallers:4},distribution:{profile:'beta',manualUpdates:true,windowsPublisherSignature:false,macosNotarized:false,automaticDelivery:false}};
}
async function main(){
 const args=process.argv.slice(2),option=name=>{const i=args.indexOf(name);return i<0?undefined:args[i+1];};
 const directory=option('--artifacts'),version=option('--version');if(!directory||!version)throw Error('Pass --artifacts and --version.');
 const qualified=await qualifyManualBeta(directory,version);
 if(!args.includes('--publish')){console.log(JSON.stringify(qualified,null,2));return;}
 const commit=option('--commit'),repository=option('--repository');
 if(!/^[a-f0-9]{40}$/.test(commit||'')||!/^[-\w.]+\/[-\w.]+$/.test(repository||''))throw Error('Publication requires an exact trusted source commit and repository.');
 if(!/^\d+$/.test(process.env.GITHUB_RUN_ID||'')||commit!==process.env.GITHUB_SHA||repository!==process.env.GITHUB_REPOSITORY)throw Error('Publication requires the current workflow source and repository identity.');
 const run=promisify(execFile),gh=(...values)=>run('gh',values,{encoding:'utf8',maxBuffer:1048576});
 const tag='v'+version;
 try{await gh('api',`repos/${repository}/releases/tags/${tag}`);throw Error('This release already exists. Inspect it before publishing.');}
 catch(error){if(!String(error.stderr||'').includes('(HTTP 404)'))throw error;}
 const releaseTags=(await gh('api','--paginate',`repos/${repository}/releases?per_page=100`,'--jq','.[].tag_name')).stdout.split(/\r?\n/);
 if(releaseTags.includes(tag))throw Error('An existing release or draft requires review before publication.');
 try{await gh('api',`repos/${repository}/git/ref/tags/${tag}`);throw Error('This version tag already exists. Inspect it before publishing.');}
 catch(error){if(!String(error.stderr||'').includes('(HTTP 404)'))throw error;}
 const output=path.resolve('.verification','manual-beta-publication');await mkdir(output,{recursive:true});
 const receipt=path.join(output,'QUALIFICATION.json'),checksums=path.join(output,'SHA256SUMS.txt'),notes=path.join(output,'RELEASE-NOTES.md');
 const summary={...qualified,sourceRevision:commit,workflowRun:process.env.GITHUB_RUN_ID,installers:qualified.installers.map(({file,...item})=>item)};
 await writeFile(receipt,JSON.stringify(summary,null,2)+'\n','utf8');
 await writeFile(checksums,qualified.installers.map(item=>item.sha256+'  '+item.name).join('\n')+'\n','utf8');
 await writeFile(notes,`# Exomina ${version} public beta\n\n**Put several AI models on one project. Give each a different job.**

Exomina is a free, open-source desktop workspace for writing, research and building software with AI. Your chats live on your computer. You can change models mid-project and return to the original messages behind a decision.

In 0.7 you could switch from one model to another. **In 0.8 they can work together, and you can change what Exomina itself can do.**

## What’s new in 0.8

**Ask for independent judgments with Council.** Is a chapter giving away the ending too soon? Put the question to up to three other models. Each answers before seeing the others’ replies. Your lead model compares their arguments and points to what could settle the disagreement.

**Divide up the work.** A lead model can hand a research question, a code change and a test run to different helpers. They use the tools allowed in your chat. You can add a constraint while they work, see what they did and check the result.

**Build your own Features in chat.** Ask for a panel that tracks which characters know each secret, a page for comparing sources or a tool your AI can call. Try the preview, review permissions and enable it without restarting. Share compatible Features as a single file or roll back a revision while keeping your data.

**Give R&D mode a standing brief.** Ask it to investigate a slow import, try alternatives and measure the difference. It works on a separate copy of the project and presents changes for you to review and adopt. R&D works with tool-capable local models, hosted APIs and subscription connections (hosted API use needs approval and may cost money) while Exomina is open and the computer is awake. Commands still follow your tool permissions.

## More control over long projects

- Track long-running work with the **Live Task Board** and sticky status strip: see the current phase, checklist, pinned highlights, visual previews, inline follow-ups and reasoning without scrolling through long histories.
- Mid-turn model handoffs on long runs preserve recent tool history, refresh briefings during extended turns and near usage limits, carry the live Task Board, in-turn questions and unfinished follow-ups, and refresh shared memory with notes saved earlier in the same turn.
- Built-in browser downloads follow the chat’s browser permissions, running automatically in Full access and supporting per-chat or saved site approvals in Ask and Auto-edit modes.
- Find the original request in **Topics**, check which memories depend on a corrected note and carry selected conversation text to another app with **Continue elsewhere**.
- Open images at full size, mark a region or passage for revision and recover unsent text in supported chats after a restart.
- Arrange the browser, Notes and terminal around your chat. Standard view keeps routine steps brief, leaves questions visible and shows the chat’s reasoning level beside Send on desktop layouts.
- Manage schedules, folder watches and work plans in **Automations**. Review scheduled reports before sending them to Discord or Telegram.
- Save versioned skills and run approved commands on configured Docker or SSH workers. Inspect selected rows in CSV and SQLite files or read individual entries in ZIP archives.
- File edits preserve UTF-8 formatting and check for conflicting changes. Editing a schedule clears obsolete delays. Library backups retain model choices.

[Quick start](https://github.com/Eg0theist/exomina/blob/${tag}/START-HERE.txt) · [Connections and tools](https://github.com/Eg0theist/exomina/blob/${tag}/PROVIDER-TOOLS.md) · [Installation and data](https://github.com/Eg0theist/exomina/blob/${tag}/BETA.md)

Bring your own account, API key or local model server. Model availability, tools, costs and usage limits depend on your setup. Cloud providers process the messages, files and context you share with them.

## Downloads\n\n${qualified.installers.map(item=>`- [${item.platform} ${item.arch}](${`https://github.com/${repository}/releases/download/${tag}/${item.name}`})`).join('\n')}\n\nSee SHA256SUMS.txt and QUALIFICATION.json for exact installer hashes and automated checks.\n\n## Beta status\n\nWindows installers are unsigned. Mac installers are ad-hoc signed and are not notarized. The automated checks cover fresh installation, packaged startup and removal. Windows also checks opening a library from the previous release, reinstallation${qualified.qualification.windowsConnectorInput?' and no-HUD connector input':''}. Physical devices, live provider sign-in, microphone use, third-party antivirus acceptance and upgrades of customized installations remain unverified.${qualified.knownIssues.length?`\n\nKnown issue: ${qualified.knownIssues.join(' ')}`:''}\n\nUpdates are manual. Back up your library before upgrading. Signed automatic delivery remains disabled in this beta.\n`,'utf8');
 try{
  await gh('api','--method','POST',`repos/${repository}/git/refs`,'-f',`ref=refs/tags/${tag}`,'-f',`sha=${commit}`);
  const reference=JSON.parse((await gh('api',`repos/${repository}/git/ref/tags/${tag}`)).stdout);
  if(reference.object?.type!=='commit'||reference.object.sha!==commit)throw Error('The release tag does not match the qualified source.');
  await gh('release','create',tag,...qualified.installers.map(item=>item.file),checksums,receipt,'--repo',repository,'--target',commit,'--title',`Exomina ${version} public beta`,'--notes-file',notes,'--draft','--prerelease');
  await gh('release','edit',tag,'--repo',repository,'--draft=false','--prerelease','--latest=false');
 }catch(error){throw Error('Release publication did not finish. Inspect the existing tag and draft before any retry: '+error.message);}
 console.log(JSON.stringify({published:true,tag,url:`https://github.com/${repository}/releases/tag/${tag}`,sourceRevision:commit,installers:summary.installers},null,2));
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url))await main();
