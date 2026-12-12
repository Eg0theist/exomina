// Frozen synthetic questions/goldens declared before the premise-review implementation.
export const memoryPremiseCases = [
 {id:'direct',needle:'Nacre',root:'r',notes:[['a','The archive is on shelf 4.'],['r','Nacre plan uses the recorded archive.']],edges:[['a','r']],expected:[['a','r',[]]]},
 {id:'chain',needle:'Tamarind',root:'r',notes:[['a','The retained service port is 6812.'],['b','The adapter uses the retained port.'],['r','Tamarind report uses the adapter.']],edges:[['a','b'],['b','r']],expected:[['b','r',[]],['a','b',[]]]},
 {id:'diamond',needle:'Copperfinch',root:'r',notes:[['a','The base measurement is 12.'],['b','The first calculation uses the base measurement.'],['c','The second calculation uses the base measurement.'],['r','Copperfinch report combines both calculations.']],edges:[['a','b'],['a','c'],['b','r'],['c','r']],expected:[['b','r',[]],['c','r',[]],['a','b',[]],['a','c',[]]]},
 {id:'fork-change',needle:'Winterglass',root:'r',notes:[['a','The base capacity is 20.'],['b','The first plan uses the base capacity.'],['c','The second plan uses the base capacity.'],['r','Winterglass combines both plans.']],edges:[['a','b'],['a','c'],['b','r'],['c','r']],updates:[['a','The base capacity is 30.']],expected:[['b','r',[]],['c','r',[]],['a','b',['source-changed']],['a','c',['source-changed']]]},
 {id:'ancestor-change',needle:'Morgenstern',root:'r',notes:[['a','The approved layout is version 1.'],['b','The importer uses the approved layout.'],['r','Morgenstern instructions use the importer.']],edges:[['a','b'],['b','r']],updates:[['a','The approved layout is version 2.']],expected:[['b','r',[]],['a','b',['source-changed']]]},
 {id:'dependent-change',needle:'Sandpiper',root:'r',notes:[['a','The source limit is 7.'],['r','Sandpiper summary uses the source limit.']],edges:[['a','r']],updates:[['r','Sandpiper summary now proposes another limit.']],expected:[['a','r',['dependent-changed']]]},
 {id:'middle-change',needle:'Juniper',root:'r',notes:[['a','The source format is plain text.'],['b','The parser uses the source format.'],['r','Juniper export uses the parser.']],edges:[['a','b'],['b','r']],updates:[['b','The parser now uses a different source format.']],expected:[['b','r',['source-changed']],['a','b',['dependent-changed']]]},
 {id:'independent',needle:'Kestrel',root:'r',notes:[['a','The unrelated format is v1.'],['b','The unrelated report uses that format.'],['r','Kestrel has no recorded premises.']],edges:[['a','b']],updates:[['a','The unrelated format is v2.']],expected:[]},
 {id:'superseded',needle:'Starling',root:'r',notes:[['a','The old endpoint is west.'],['n','The replacement endpoint is east.'],['r','Starling plan uses the old endpoint.']],edges:[['a','r']],correction:['a','n'],expected:[['a','r',['source-superseded']]]},
 {id:'explicit-rerecord',needle:'Mica',root:'r',notes:[['a','The recorded batch size is 8.'],['r','Mica plan uses the recorded batch size.']],edges:[['a','r']],updates:[['a','The recorded batch size is 16.']],rerecord:[['a','r']],expected:[['a','r',[]]]},
 {id:'restored-bytes',needle:'Saffron',root:'r',notes:[['a','The retained format is UTF-8.'],['r','Saffron plan uses the retained format.']],edges:[['a','r']],updates:[['a','The retained format is UTF-16.'],['a','The retained format is UTF-8.']],expected:[['a','r',[]]]},
 {id:'legacy-unpinned',needle:'Iolite',root:'r',notes:[['a','The legacy source predates pins.'],['r','Iolite summary predates pins.']],edges:[],legacy:[['a','r']],expected:[['a','r',['unpinned']]]}
];
export async function setupMemoryPremiseCase(store,item) {
 for (const [id,text] of item.notes) await store.note(text,{id,conversationId:'synthetic-premise',createdAt:'2026-01-01T00:00:00.000Z'});
 for (const [sourceId,dependentId] of item.edges) await store.knowledgeOperation({action:'depends',sourceId,dependentId});
 for (const [sourceId,dependentId] of item.legacy||[]) store.db.prepare('INSERT INTO memory_dependencies(source_id,dependent_id,recorded_at) VALUES(?,?,?)').run(sourceId,dependentId,'2025-01-01T00:00:00.000Z');
 for (const [id,text] of item.updates||[]) await store.applySyncedNote({id,text,createdAt:'2026-02-01T00:00:00.000Z'});
 if (item.correction) await store.recordEvidence({action:'superseded',id:item.correction[0],otherId:item.correction[1]});
 for (const [sourceId,dependentId] of item.rerecord||[]) await store.knowledgeOperation({action:'depends',sourceId,dependentId});
}
