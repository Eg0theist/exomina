// Produces an independently buildable, allowlisted share copy. Never copies user data.
import {cp,mkdir,readFile,writeFile,readdir} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {
 applyPublicTemplate, applyPublicRuntimeScope, reconcilePublicBase, privatePublicPath,
 inspectPublicTree, copyAllowlisted, exportVendorInputs, applyPublicFixtureReplacements,
} from './public-export.mjs';

const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
// Export-only fixture substitutions; generated public source has no rules.
const fixtureReplacements=[
];
const args=process.argv.slice(2),arg=name=>args[args.indexOf(name)+1];
const publicRelease=args.includes('--public');
const sourcePackage=JSON.parse(await readFile(path.join(root,'package.json'),'utf8'));
const publicSource=sourcePackage.license==='Apache-2.0';
const publicContents=publicRelease||publicSource;
const publicBase=args.includes('--public-base')?path.resolve(arg('--public-base')):undefined;
const publicAncestor=args.includes('--public-base-ancestor')?path.resolve(arg('--public-base-ancestor')):undefined;
if((publicBase||publicAncestor)&&(!publicRelease||!publicBase||!publicAncestor))throw Error('Use --public with both --public-base and --public-base-ancestor.');
const output=path.resolve(args.includes('--output')?arg('--output'):path.join(root,'..','Workspace',publicRelease?'exomina-public':publicSource?'exomina-beta':'exomina-private-beta'));
const inside=(parent,child)=>{const relative=path.relative(parent,child);return !relative||(!relative.startsWith(`..${path.sep}`)&&relative!=='..'&&!path.isAbsolute(relative));};
if(inside(root,output)||inside(output,root))throw Error('The share copy must be outside the source tree.');
try {if((await readdir(output)).length)throw Error('Choose an empty output folder. Existing share copies are never overwritten.');}catch(e){if(e.code!=='ENOENT')throw e;}
const repository=args.includes('--repository')?arg('--repository'):'https://github.com/Eg0theist/exomina';
if(!/^https:\/\/github\.com\/[\w-]+\/[\w.-]+$/.test(repository))throw Error('Use a plain GitHub repository URL.');
await mkdir(output,{recursive:true});
const excluded=privatePublicPath;
const copy=relative=>copyAllowlisted(root,output,relative,{excluded});
for(const relative of ['desktop','src','test','cloud','public'])await copy(relative);
await mkdir(path.join(output,'scripts'));await mkdir(path.join(output,'build'));
if(!publicContents)await copy('scripts/beta-docs');
await copy('scripts/public-template');
const scripts=['prepare-version.mjs','prepare-beta-release.mjs','public-export.mjs','check-changes.mjs','prepare-beta-vendor.mjs','prepare-taskbar-icon.mjs','prepare-grok-runtime.mjs','prepare-analysis-node.mjs','prepare-windows-interop.mjs','release-windows.mjs','verify-windows-signatures.ps1','verify-vendor-binaries.mjs','beta-installer-config.mjs','beta-installer-path-limits.mjs','beta-installer-path-limits.nsh','beta-installer.nsh','verify-beta-update.ps1','qa-beta-installer.mjs','qa-profile.mjs','qa-packaged.mjs','qa-grok-native.mjs','qa-grok-connection.mjs','install-windows.ps1','create-public-update.mjs','create-update.ps1'];
scripts.push('public-installer-config.mjs','public-installer.nsh','install-public.ps1','public-readiness.mjs','decrypt-package.ps1','security-maintenance.mjs','refresh-update-metadata.mjs','package-local.mjs','package-official.mjs','stamp-build.mjs','stage-build.mjs','stage-build-idle.ps1','prepare-muse-runtime.mjs');
scripts.push('qa-profile-owner.mjs');
scripts.push('package-dependencies.mjs','package-dependencies-before.mjs','package-dependencies-after.mjs');
scripts.push('package-version.mjs','qa-tool-update-archive.ps1','qa-installer-locks.ps1');
scripts.push('qa-current-user-update.ps1','qa-damaged-program-update.ps1','check-ps-scope.ps1');
scripts.push('qa-app-usage-backend.mjs','qa-app-usage-delivery.mjs','qa-browser-controls-host.mjs','qa-browser-controls.mjs','qa-chat-read-order-backend.mjs','qa-chat-read-order.mjs','qa-disk-usage-backend.mjs','qa-disk-usage.mjs','qa-feature-preview-cold-backend.mjs','qa-feature-preview-cold-lifecycle.mjs','qa-feature-preview-cold.mjs','qa-next-prompt-text.mjs','qa-note-conflict.mjs','qa-usage-refresh-order.mjs','qa-work-plan-start-stop.mjs');
scripts.push('prepare-dependency-compat.mjs');
scripts.push('runtime-download.mjs','prepare-electron.mjs');
scripts.push('qa-update-candidate.mjs','qa-update-handoff.mjs','qa-output-cleanup.mjs');
scripts.push('qa-archive-fidelity.mjs','qa-archive-fidelity-backend.mjs','qa-waiting-adoption.mjs','qa-waiting-backend.mjs','qa-followup-recovery.mjs','qa-followup-recovery-backend.mjs');
scripts.push('qa-update-recovery.ps1','dictation-evaluation.mjs','evaluate-dictation.mjs','evaluate-dictation-local.mjs','evaluate-dictation-windows.ps1','crosscheck-protocols.mjs','check-protocols.mjs','evaluate-memory-blind.mjs','qa-report-workflow.mjs','qa-report-workflow-permissions.mjs');
scripts.push('prepare-report-model-evaluation.mjs','score-report-model-evaluation.mjs');
scripts.push('qa-journeys.mjs','qa-library-drafts.mjs','qa-note-work-recovery.mjs','qa-save-window.mjs','qa-save-window-backend.mjs','qa-trigger-settings.mjs','qa-waiting-restart.mjs','qa-workspace-choices.mjs','qa-workspace-choices-backend.mjs','benchmark-recent-cleanup.mjs','benchmark-save-cooperation.mjs','check-save-cooperation-electron.mjs');
scripts.push('evaluate-dictation-local.mjs');
scripts.push('qa-rnd-reserves.mjs','qa-skill-folder-import.mjs');
scripts.push('qa-terminal-exit.mjs','qa-terminal-startup.mjs','qa-update-space.mjs','qa-update-space-backend.mjs','qa-diagnostic-history.mjs','qa-diagnostic-history-backend.mjs');
scripts.push('benchmark-inline-markdown.mjs','qa-inline-markdown.mjs','qa-inline-markdown-backend.mjs','qa-browser-session.mjs','qa-browser-session-backend.mjs','qa-browser-state.mjs','qa-browser-state-host.mjs','qa-mcp-session.mjs','qa-mcp-session-backend.mjs','qa-native-helper-details.mjs','qa-project-schedule-navigation.mjs','qa-schedule-run-limits.mjs','qa-tutorial-demos.mjs','qa-context-dialogs-backend.mjs');
scripts.push('qa-context-dialogs.mjs','qa-draft-recovery.mjs','qa-draft-recovery-backend.mjs','qa-composer-attachment-recovery.mjs','qa-composer-attachment-backend.mjs');
scripts.push('qa-trigger-observations.mjs','qa-verified-folder-watch.mjs');
scripts.push('benchmark-typing-latency.mjs','benchmark-typing-latency-main.cjs');
scripts.push('qa-feature-draft-target.mjs','qa-feature-draft-backend.mjs','qa-code-fences.mjs','qa-code-fences-backend.mjs');
scripts.push('evaluate-retrieval-recall.mjs','evaluate-task-aware-context.mjs','evaluate-tool-selection.mjs');
scripts.push('qa-report-diagnostics.mjs','qa-claude-stream-backend.mjs','qa-claude-stream-observations.mjs','qa-feature-action-feedback.mjs','qa-feature-directory-preview.mjs','qa-feature-dispatch.mjs','qa-feature-host-recovery.mjs','qa-feature-host-recovery-backend.mjs','qa-feature-input.mjs','qa-feature-input-backend.mjs','qa-feature-input-diagnostics.mjs','qa-feature-live-logic.mjs','qa-feature-relaunch.mjs','qa-feature-relaunch-backend.mjs','qa-feature-save-paint.mjs','qa-feature-storage.mjs','qa-feature-storage-backend.mjs','qa-feature-transport.mjs');
scripts.push('qa-notebook-refresh-recovery.mjs','qa-rendered-output.mjs','qa-design-preview.mjs','qa-activity-reopen.mjs','qa-browser-capture.cjs','qa-browser-inspect.cjs','qa-browser-hidden-input.cjs');
for(const file of scripts){try{await copy('scripts/'+file);}catch(e){if(e.code!=='ENOENT')throw e;}}
// These inputs are required by the exported preflight and rendered work tests.
for(const relative of ['preview.html','preview/mock-studio.mjs','scripts/qa-design-main.cjs',
 'examples/feature-counter/exomina-feature.json','examples/feature-counter/panel.html','examples/feature-counter/worker.mjs',
 'examples/feature-release-checklist/exomina-feature.json','examples/feature-release-checklist/panel.html'])await copy(relative);
for(const relative of ['index.html','remote.html','vite.config.mjs','build/icon.ico','build/icon.png','build/release-notes.txt'])await copy(relative);
if(!publicContents)for(const file of ['README.md','PRIVATE-BETA.md','FEEDBACK.md','LICENSE','THIRD-PARTY-NOTICES.txt','SECURITY-AUDIT.txt','VALIDATION.txt'])await cp(path.join(root,'scripts/beta-docs',file),path.join(output,file));
for(const file of ['PROVIDER-TOOLS.md','PUBLIC-UPDATES.md','TERMINAL.md','WORKFLOWS.txt'])await copy(file);
let publicOverlay;
if(publicContents){
 publicOverlay=await applyPublicTemplate(root,output);
 // Public CI must exercise the same maintained startup and upgrade gates as
 // the local source. Older templates must not replace these current scripts.
 for(const file of ['package-dependencies.mjs','qa-native-install.mjs','qa-connector-forms.mjs','qa-connection-signin.mjs','qa-startup-protection-failure.mjs','qa-public-upgrade.mjs','qa-efs-upgrade-compat.mjs'])await copy('scripts/'+file);
 if(publicSource)await copy('.github');
 // Re-exporting a reconciled public tree retains its documentation and website.
 // The selected release's own docs take precedence over default templates.
 if(publicSource)for(const relative of ['README.md','LICENSE','NOTICE','BETA.md','BUILDING.md','BUILD-WINDOWS.md','CHAT-MEMORY.md','FEEDBACK.md','START-HERE.txt','SUPPORT.md','THIRD-PARTY-NOTICES.txt','SECURITY-AUDIT.txt','VALIDATION.txt','docs','scripts'])await copy(relative);
}else await cp(path.join(root,'scripts/beta-docs/.github'),path.join(output,'.github'),{recursive:true});
await writeFile(path.join(output,'build/update-channel.json'),publicRelease?await readFile(path.join(root,'build/update-channel.json'),'utf8'):'{"feedUrl":""}\n');
await writeFile(path.join(output,'desktop/theme-catalog.mjs'),"export {THEMES,THEME_PROFILE} from './theme-catalog-standard.mjs';\n");
await writeFile(path.join(output,'desktop/distribution.mjs'),`export const DISTRIBUTION_PROFILE=${JSON.stringify(publicRelease?'public':'beta')};\nexport const DISTRIBUTION_REPOSITORY=${JSON.stringify(repository)};\n`);
await writeFile(path.join(output,'src/voice-preview-clips.js'),"export {VOICE_PREVIEW_CLIPS,VOICE_CLEAR_PREVIEW_CLIPS} from './voice-preview-clips-beta.js';\n");
await applyPublicFixtureReplacements(output, fixtureReplacements.filter(rule=>rule.length===2));
// Exact, file-scoped substitutions keep local vocabulary out of shared defaults.
// These rules, like the test fixture rules, are removed from the exported script.
for (const [original,replacement,relative] of fixtureReplacements) {
 if (!relative) continue;
 const target = path.join(output,relative);
 const text = await readFile(target,'utf8');
 if (text.includes(original)) await writeFile(target,text.replaceAll(original,replacement),'utf8');
}
// Do not publish the private fixture rules or turn them into identity mappings.
// An empty generated table also keeps public-to-public exports idempotent.
const exportedExporter=path.join(output,'scripts/prepare-beta-release.mjs'),exporterText=await readFile(exportedExporter,'utf8');
const fixtureRules=/^const fixtureReplacements=\[[\s\S]*?^\];/m;
if(!fixtureRules.test(exporterText))throw Error('The exported fixture rules declaration needs review.');
await writeFile(exportedExporter,exporterText.replace(fixtureRules,'const fixtureReplacements=[\n];'),'utf8');
const pkg=JSON.parse(await readFile(path.join(root,'package.json'),'utf8'));
pkg.description=publicRelease?'Open-source desktop workspace where AI models collaborate on projects, share context and help you build your own tools':publicSource?'Exomina cross-platform beta':'Exomina private Windows beta';pkg.author='Exomina';pkg.homepage=repository;
delete pkg.dependencies['@anthropic-ai/claude-code-win32-x64'];
pkg.scripts={...(publicContents?pkg.scripts:{}),prebuild:'node scripts/prepare-version.mjs',build:'vite build',start:'electron .',test:'node --test --test-concurrency=1 "test/feature-*-app.test.mjs" && node --test --test-concurrency=3 "test/!(feature-*-app).test.mjs"','version:sync':'node scripts/prepare-version.mjs',
 'prepare:runtimes':'node scripts/prepare-beta-vendor.mjs && node scripts/prepare-grok-runtime.mjs && node scripts/prepare-analysis-node.mjs',
 package:publicRelease?'node scripts/package-local.mjs':'node scripts/release-windows.mjs --beta',
 'package:public':'node scripts/release-windows.mjs','package:official':'node scripts/package-official.mjs','release:update':'node scripts/create-public-update.mjs','security:check':'node scripts/security-maintenance.mjs --check','security:prepare':'node scripts/security-maintenance.mjs --prepare',
 'qa:package':'node scripts/qa-packaged.mjs','qa:installer':'node scripts/qa-beta-installer.mjs'};
if(publicContents){
 pkg.license='Apache-2.0';
 pkg.scripts={...pkg.scripts,...publicOverlay.scripts};
 const grokVersion=pkg.dependencies['@xai-official/grok-win32-x64']||pkg.optionalDependencies?.['@xai-official/grok-win32-x64'];
 if(grokVersion&&Object.values(publicOverlay.optionalDependencies).some(version=>version!==grokVersion))throw Error('Public runtime templates need the selected Grok version and verified lock entries.');
 delete pkg.dependencies['@xai-official/grok-win32-x64'];
 pkg.optionalDependencies={...pkg.optionalDependencies,...publicOverlay.optionalDependencies};
 pkg.build.files=[...new Set([...pkg.build.files,'LICENSE','NOTICE'])];
}
await writeFile(path.join(output,'package.json'),JSON.stringify(pkg,null,2)+'\n');
const lock=JSON.parse(await readFile(path.join(root,'package-lock.json'),'utf8'));lock.version=pkg.version;lock.packages[''].version=pkg.version;lock.packages[''].dependencies=pkg.dependencies;delete lock.packages['node_modules/@anthropic-ai/claude-code-win32-x64'];
if(publicContents){lock.packages[''].license=pkg.license;lock.packages[''].optionalDependencies=pkg.optionalDependencies;Object.assign(lock.packages,publicOverlay.runtimeLocks);}
await writeFile(path.join(output,'package-lock.json'),JSON.stringify(lock,null,2)+'\n');
await writeFile(path.join(output,'.gitignore'),`node_modules/\ndist/\nrelease/\ndata/\nPrivate/\naccounts/\nWorkspace/\noutput/\n.verification/\n.exomina*/\n__pycache__/\n*.pyc\n*.pyo\n*.log\n.env\n.env.*\n!.env.example\n!server.env.example\n*.sqlite*\n*.db\n*.pfx\n*.p12\n*.key\n*.pem\nvendor/**/*.exe\nvendor/**/*.dll\nvendor/**/*.node\nvendor/**/*.pyd\nvendor/**/*.zip\nvendor/**/*.cat\n`);
if(publicContents)await cp(path.join(root,'scripts/public-template/.gitignore'),path.join(output,'.gitignore'));
// Build inputs with redistribution notices; executable bytes stay outside Git.
const withLocalRuntimeAssets = args.includes('--with-local-runtime-assets');
for (const {path: relative} of exportVendorInputs(withLocalRuntimeAssets)) {
 await copy(relative);
}
try{const p=path.join(output,'vendor/cua-driver/provenance.json'),provenance=JSON.parse(await readFile(p,'utf8'));delete provenance.validation;delete provenance.authenticode;await writeFile(p,JSON.stringify(provenance,null,2)+'\n');}catch{}
const reconciliation=publicBase?await reconcilePublicBase(output,publicBase,publicAncestor):undefined;
if(publicContents)await applyPublicRuntimeScope(output);
const inspection = await inspectPublicTree(output, {
 privateBeta: !publicContents,
 withLocalRuntimeAssets,
});
console.log(JSON.stringify({output,repository,version:pkg.version,profile:publicRelease?'public':'beta',inspection,claudeCodeBundled:false,reconciliation},null,2));
