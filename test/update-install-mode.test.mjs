import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import {currentUserProgramHome,updateInstallPlan} from '../desktop/update-install-mode.mjs';
import {phoneApproval,checkPhoneApproval} from '../desktop/remote-bridge.mjs';

const home='C:\\Program Files\\Exomina',local='C:\\Users\\Owner\\AppData\\Local',p=path.win32;
test('current-user updates keep the profile and select a stable isolated program directory',()=>{
  const root=currentUserProgramHome(home,local,{pathApi:p});
  assert.equal(root,currentUserProgramHome(home.toUpperCase()+'\\',local,{pathApi:p}));
  assert.notEqual(root,currentUserProgramHome('D:\\Other profile',local,{pathApi:p}));
  const plan=updateInstallPlan({home,appDir:p.join(home,'App'),localAppData:local,platform:'win32',pathApi:p});
  assert.equal(plan.installHome,root);assert.equal(plan.mode,'current-user');assert.equal(plan.profileHome,home);assert.equal(plan.migrating,true);
  assert.equal(updateInstallPlan({home,appDir:p.join(root,'App'),localAppData:local,platform:'win32',pathApi:p}).migrating,false);
  assert.throws(()=>updateInstallPlan({home,appDir:'D:\\unrelated\\App',localAppData:local,platform:'win32',pathApi:p}),/outside/);
  assert.throws(()=>currentUserProgramHome(home,'relative',{pathApi:p}),/locate/);
});
const request=()=>({id:'approval',tool:'app_restart_to_update',kind:'restart',target:'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee',title:'Restart Exomina to install the update?',requireConfirmation:true,detail:'Install reviewed build 0.7.77',updateApproval:{schema:1,mode:'current-user',buildId:'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee',version:'0.7.77'}});
test('only the host-bound current-user update can be approved remotely and changed previews fail',()=>{
  const value=request(),shown=phoneApproval(value);assert.equal(shown.desktopOnly,false);
  checkPhoneApproval(value,{digest:shown.digest,decision:'once'});
  assert.throws(()=>checkPhoneApproval({...value,detail:'changed build'},{digest:shown.digest,decision:'once'}),/changed/);
  for(const override of [{tool:'update.install'},{kind:'execute'},{target:'changed-build'},{requireConfirmation:false},{updateApproval:undefined},{updateApproval:{...value.updateApproval,mode:'administrator'}},{previewTruncated:true},{tool:'provider.connect'},{title:'Change permissions'}]){
    const changed={...value,...override};assert.equal(phoneApproval(changed).desktopOnly,true,JSON.stringify(override));
  }
});
