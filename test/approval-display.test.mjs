import test from 'node:test';
import assert from 'node:assert/strict';
import {plainAppApproval} from '../desktop/approval-display.mjs';
test('R&D remote approvals show the actual change and no contradictory restart label',()=>{
  const shown={tool:'app_control',detail:JSON.stringify({operation:'rnd.toggle',before:{id:'brief',name:'Improve Exomina',enabled:false,stepIds:['opaque-history']},after:{id:'brief',enabled:true,recoveryRequired:false},authority:'Uses the reviewed allowance and approved candidate tools.',restartRequired:false})};
  const output=plainAppApproval(shown);assert.match(output,/Resume recurring R&D/);assert.match(output,/No app restart/);assert.match(output,/Uses the reviewed allowance/);assert.doesNotMatch(output,/stepIds|opaque-history|restartRequired|"enabled"/);
});
test('the full revised objective is shown; unknown operations never get a partial summary',()=>{
  const detail={operation:'rnd.save',before:{name:'Research',objective:'old'},after:{id:'brief',objective:'Explore repos, papers and X.\nKeep evidence.',enabled:false},restartRequired:false};
  assert.match(plainAppApproval({tool:'app_control',detail:JSON.stringify(detail)}),/Explore repos, papers and X\.\nKeep evidence\./);
  for(const change of [{tool:'workspace_shell'},{desktopOnly:true},{detail:'not json'},{detail:JSON.stringify({...detail,after:{...detail.after,unknownAuthority:'extra'}})},{detail:JSON.stringify({...detail,operation:'settings.patch'})}])assert.equal(plainAppApproval({tool:'app_control',detail:JSON.stringify(detail),...change}),null);
});
