/** Stop the queue immediately, without waiting for its persistence operation,
 * so the active reply and its tools can be cancelled in the same turn.
 */
export function cancelChat(id,{
  queues,emit,active,workers,terminalPty,updater,chatCompactor,connectorForms,
  appAnalysis,ghidraWorkspaces,browser,liveFollowups,userQuestions,assist,
  approvals,providers,imageSupport,apiAgent,workspaceTools,
}){
  queues.stop(id).catch(error=>emit({type:'chat.queue.error',conversationId:id,error:error.message}));
  active.get(id)?.toolController?.abort();
  workers?.cancel(id);
  terminalPty?.stopAgentConversation(id);
  if(updater.merge.owner===id)updater.merge.cancel();
  chatCompactor?.stopChat(id,{keepBackfill:true}).catch(()=>{});
  connectorForms?.cancel(id);
  appAnalysis?.cancel(id);
  ghidraWorkspaces?.stop(id).catch(()=>{});
  browser?.cancel(id);
  liveFollowups?.cancel(id);
  userQuestions?.cancel(id).catch(()=>{});
  assist?.cancel(id,child=>{providers?.cancel(child);apiAgent?.cancel(child)});
  for(const request of [...approvals.values()])if(request.conversationId===id)request.finish(false);
  providers.cancel(id);
  imageSupport?.cancel(id);
  apiAgent?.cancel(id);
  workspaceTools?.cancel(id);
  if(active.has(id))active.get(id).cancelled=true;
}
