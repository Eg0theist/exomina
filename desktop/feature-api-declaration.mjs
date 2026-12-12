// Public JavaScript paths, not internal bridge method names. null arity means optional arguments.
export const FEATURE_API=Object.freeze(Object.fromEntries([
 ['ready',0],['info',0],['storage.get',1],['storage.set',2],['storage.remove',1],['storage.keys',0],
 ['settings.get',0],['draft.insert',1,'draft'],['notify',1,'notify'],['fetch',null,'network'],
 ['ai.ask',null,'ai'],['chats.list',null,'chats'],['chats.read',null,'chats'],['chats.open',1,'chats|tasks'],
 ['notes.list',0,'notes'],['notes.read',null,'notes'],['memory.search',null,'memory'],
 ['tasks.ais',0,'tasks'],['tasks.start',null,'tasks'],['tasks.status',1,'tasks'],
 ['on',2,'activity'],['tools.handle',2],['automations.handle',2]
].map(([path,arity,permission=null])=>[path,Object.freeze({path,arity,permission})])));
