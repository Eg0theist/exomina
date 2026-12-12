// Presentation only: the original complete request still supplies the digest
// and is checked again by the host when an answer arrives.
export function plainAppApproval(shown){
  if(shown?.tool!=='app_control'||shown.desktopOnly)return null;
  let plan;try{plan=JSON.parse(shown.detail);}catch{return null;}
  if(!['rnd.save','rnd.toggle','rnd.run','rnd.overnight'].includes(plan?.operation)||!plan.after||typeof plan.after!=='object'||Array.isArray(plan.after))return null;
  const labels={id:'Brief ID',name:'Name',objective:'Research objective',sourceFolder:'Source folder',provider:'Subscription',model:'Model',effort:'Reasoning',reservePercent:'Normal reserve (%)',nearResetReserve:'Near-reset reserve (%)',nearResetMinutes:'Near-reset window (minutes)',useFinalReserve:'Use final reserve',finalReservePercent:'Final reserve (%)',finalResetMinutes:'Final reset window (minutes)',continuous:'Continuous work',intervalMinutes:'Interval (minutes)',stepMinutes:'Save-point interval (minutes)',maxCyclesPerDay:'Daily steps when scheduled',scale:'Project size',enabled:'Recurring work enabled',recoveryRequired:'Recovery review required',hours:'Session hours',dailyStepLimit:'Session step limit',normalPolicyRetained:'Normal policy retained',endsNoLaterThanFirstCurrentAllowanceReset:'Ends by the next allowance reset',status:'State'};
  if(Object.keys(plan.after).some(key=>!labels[key]))return null;
  const title={'rnd.save':'Save the revised R&D brief. It stays paused until separately resumed.','rnd.toggle':plan.after.enabled?'Resume recurring R&D.':'Pause R&D.','rnd.run':'Run one R&D step.','rnd.overnight':'Start the reviewed overnight R&D session.'}[plan.operation];
  const lines=[title,plan.before?.name?`Brief: ${plan.before.name}`:'',...Object.entries(plan.after).filter(([key,value])=>key==='id'||JSON.stringify(value)!==JSON.stringify(plan.before?.[key])).map(([key,value])=>`${labels[key]}: ${typeof value==='boolean'?(value?'Yes':'No'):typeof value==='string'||typeof value==='number'?value:JSON.stringify(value)}`),plan.authority||'',plan.restartRequired===false?'Takes effect immediately. No app restart.':''];
  return lines.filter(Boolean).join('\n\n');
}
