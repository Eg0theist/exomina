import test from 'node:test';
import assert from 'node:assert/strict';
import {reviewFixture,reviewFor,realGitReview,deferred} from './support/diff-review-fixture.mjs';
const patch=(oldPath,newPath,hunk,rows)=>['diff --git a/'+oldPath+' b/'+newPath,'--- '+oldPath,'+++ '+newPath,hunk,...rows].join('\n');
const anchors=fixture=>fixture.plain(fixture.render().lines.filter(row=>row.selectable).map(row=>({text:row.text,...row.anchor})));
const short=fixture=>anchors(fixture).map(({text,file,line,side})=>({text,file,line,side}));
const entry=(text,file,line,side)=>({text,file,line,side});

test('deleted files keep old-side anchors for every removed line',()=>{
 const f=reviewFixture(reviewFor(patch('a/gone.txt','/dev/null','@@ -1,3 +0,0 @@',['-first','--- looks like a header','-third'])));
 assert.deepEqual(short(f),[entry('-first','gone.txt',1,'old'),entry('--- looks like a header','gone.txt',2,'old'),entry('-third','gone.txt',3,'old')]);
});

test('new files receive new-side anchors and no metadata anchors',()=>{
 const f=reviewFixture(reviewFor(patch('/dev/null','b/new.txt','@@ -0,0 +1,2 @@',['+first','+second'])));
 assert.deepEqual(short(f),[entry('+first','new.txt',1,'new'),entry('+second','new.txt',2,'new')]);
 assert.ok(f.render().lines.slice(0,4).every(row=>!row.selectable));
});

test('marker-leading body rows remain commentable and advance both counters',()=>{
 const f=reviewFixture(reviewFor(patch('a/file.txt','b/file.txt','@@ -10,4 +20,4 @@',['--- a/fake-old.txt','+++ b/fake-new.txt','---another old marker','+++another new marker',' context','-old tail','+new tail'])));
 assert.deepEqual(short(f),[
  entry('--- a/fake-old.txt','file.txt',10,'old'),entry('+++ b/fake-new.txt','file.txt',20,'new'),
  entry('---another old marker','file.txt',11,'old'),entry('+++another new marker','file.txt',21,'new'),
  entry(' context','file.txt',22,'new'),entry('-old tail','file.txt',13,'old'),entry('+new tail','file.txt',23,'new')
 ]);
});

test('ordinary replacement and context anchors retain their distinct old/new positions',()=>{
 const f=reviewFixture(reviewFor(patch('a/file.txt','b/file.txt','@@ -3,3 +8,3 @@',[' before','-old','+new',' after'])));
 assert.deepEqual(short(f),[entry(' before','file.txt',8,'new'),entry('-old','file.txt',4,'old'),entry('+new','file.txt',9,'new'),entry(' after','file.txt',10,'new')]);
});

test('a fresh hunk resets omitted and explicit counts',()=>{
 const diff=patch('a/file.txt','b/file.txt','@@ -2 +5 @@',['-old','+new','@@ -10,2 +20,2 @@ function example',' same','-old later','+new later']);
 const f=reviewFixture(reviewFor(diff));
 assert.deepEqual(short(f),[entry('-old','file.txt',2,'old'),entry('+new','file.txt',5,'new'),entry(' same','file.txt',20,'new'),entry('-old later','file.txt',11,'old'),entry('+new later','file.txt',21,'new')]);
});

test('a following file cannot inherit deleted-file paths or counters',()=>{
 const diff=patch('a/removed.txt','/dev/null','@@ -7 +0,0 @@',['-removed'])+'\n'+patch('/dev/null','b/added.txt','@@ -0,0 +1 @@',['+added']);
 const f=reviewFixture(reviewFor(diff));
 assert.deepEqual(short(f),[entry('-removed','removed.txt',7,'old'),entry('+added','added.txt',1,'new')]);
});

test('rename modifications use the corresponding old and new paths',()=>{
 const f=reviewFixture(reviewFor(patch('a/before.txt','b/after.txt','@@ -4 +6 @@',['-old','+new'])));
 assert.deepEqual(short(f),[entry('-old','before.txt',4,'old'),entry('+new','after.txt',6,'new')]);
});

test('no-final-newline records are metadata and do not consume a line',()=>{
 const f=reviewFixture(reviewFor(patch('a/file.txt','b/file.txt','@@ -2 +3 @@',['-old','\\ No newline at end of file','+new','\\ No newline at end of file'])));
 assert.deepEqual(short(f),[entry('-old','file.txt',2,'old'),entry('+new','file.txt',3,'new')]);
});

test('a final empty split record and post-hunk text are never commentable',()=>{
 const f=reviewFixture(reviewFor(patch('a/file.txt','b/file.txt','@@ -1 +1 @@',['-old','+new','not hunk content','+not declared by hunk',''])));
 assert.deepEqual(short(f),[entry('-old','file.txt',1,'old'),entry('+new','file.txt',1,'new')]);
});

test('headers without a hunk cannot acquire a line-zero comment',()=>{
 const f=reviewFixture(reviewFor(patch('a/file.txt','b/file.txt','not a hunk',['+unknown','-unknown',''])));
 assert.deepEqual(short(f),[]);
});

test('CRLF file data remains intact while CRLF header records parse',()=>{
 const diff=patch('a/folder/a file.txt','b/folder/a file.txt','@@ -1 +1 @@',['-old','+new']).replaceAll('\n','\r\n');
 const f=reviewFixture(reviewFor(diff));
 assert.deepEqual(short(f),[entry('-old\r','folder/a file.txt',1,'old'),entry('+new','folder/a file.txt',1,'new')]);
});

test('truncated diffs have no selectable rows but retain accurate body positions',()=>{
 const f=reviewFixture(reviewFor(patch('a/gone.txt','/dev/null','@@ -4,2 +0,0 @@',['-first','-second']),{truncated:true}));
 assert.equal(anchors(f).length,0);
 assert.deepEqual(f.plain(f.render().lines.slice(-2).map(row=>row.anchor)),[{file:'gone.txt',line:4,side:'old',index:4},{file:'gone.txt',line:5,side:'old',index:5}]);
});

test('display stays bounded to 2000 rows with valid visible anchors',()=>{
 const f=reviewFixture(reviewFor(patch('/dev/null','b/large.txt','@@ -0,0 +1,2100 @@',Array.from({length:2100},(_,index)=>'+'+index))));
 const view=f.render();assert.equal(view.lines.length,2000);assert.equal(view.clipped,true);
 assert.equal(view.lines.at(-1).anchor.line,1996);assert.equal(view.lines.at(-1).selectable,true);
});

test('binary, mode-only and empty diffs offer no line comments',()=>{
 for(const diff of ['', 'diff --git a/a.bin b/a.bin\nBinary files a/a.bin and b/a.bin differ', 'diff --git a/a b/a\nold mode 100644\nnew mode 100755'])assert.deepEqual(short(reviewFixture(reviewFor(diff))),[]);
});

test('actual batch handler emits correct deletion and marker-leading anchors with line breaks',async()=>{
 const review=reviewFor(patch('a/one.txt','/dev/null','@@ -3 +0,0 @@',['--- heading'])+'\n'+patch('/dev/null','b/two.txt','@@ -0,0 +5 @@',['+++ heading']));
 const f=reviewFixture(review),view=f.render();
 for(const row of view.lines.map((line,index)=>line.selectable?index:-1).filter(index=>index>=0))f.keep(row,'Comment for '+row);
 assert.equal(f.render().comments.length,2,'both rows can be commented before dispatch');
 await f.render().addToDraft();
 assert.equal(f.drafts.length,1);assert.equal(f.drafts[0].id,'synthetic-chat');
 assert.match(f.drafts[0].text,/\n1\. one\.txt:3 \(old\): Comment/);
 assert.match(f.drafts[0].text,/\n\n2\. two\.txt:5 \(new\): Comment/);
 assert.match(f.drafts[0].text,/Reviewed diff SHA-256: synthetic-revision/);
 assert.equal(f.render().comments.length,0);assert.equal(f.render().busy,false);
 assert.deepEqual(f.calls,[{method:'taskWorkspace.diff',args:{conversationId:'synthetic-chat'}}]);
});

for(const mode of ['changed','truncated','failure'])test('batch '+mode+' keeps comments and emits no draft',async()=>{
 const review=reviewFor(patch('a/file.txt','b/file.txt','@@ -1 +1 @@',['-old','+new']));
 const f=reviewFixture(review,{read:async()=>{if(mode==='failure')throw Error('Synthetic read failure');return {...review,...(mode==='changed'?{revision:'new-revision'}:{truncated:true})};}});
 f.keep(5,'Keep this comment');await f.render().addToDraft();
 assert.equal(f.drafts.length,0);assert.equal(f.render().comments.length,1);assert.ok(f.render().error);assert.equal(f.render().busy,false);
});

test('batch remains pending until the actual diff read settles',async()=>{
 const gate=deferred(),review=reviewFor(patch('a/file.txt','b/file.txt','@@ -1 +1 @@',['-old','+new']));
 const f=reviewFixture(review,{read:()=>gate.promise});f.keep(5,'Review this');const pending=f.render().addToDraft();
 assert.equal(f.render().busy,true);assert.equal(f.drafts.length,0);gate.resolve(review);await pending;assert.equal(f.drafts.length,1);
});

test('actual TaskWorkspaces.diff from real Git supplies commentable deleted and marker-leading rows',async()=>{
 const {review}=await realGitReview(),f=reviewFixture(review),rows=short(f);
 assert.deepEqual(rows.filter(row=>row.file==='removed.txt'),[
  entry('-first removed','removed.txt',1,'old'),entry('--- a/not-a-header','removed.txt',2,'old'),entry('-last removed','removed.txt',3,'old')
 ]);
 assert.ok(rows.some(row=>row.text==='+++ b/not-a-header'&&row.file==='changed.txt'&&row.line===1&&row.side==='new'));
 const deletedIndex=f.render().lines.findIndex(row=>row.text==='-last removed');f.keep(deletedIndex,'Reconsider removing this');await f.render().addToDraft();
 assert.match(f.drafts[0].text,/removed\.txt:3 \(old\): Reconsider removing this/);
});

test('unsupported quoted paths still consume hunks without inventing filenames from body text',()=>{
 const diff=['diff --git "a/quoted.txt" "b/quoted.txt"','--- "a/quoted.txt"','+++ "b/quoted.txt"','@@ -1 +1 @@','--- a/fake.txt','+++ b/fake.txt','@@ -10 +10 @@','-old','+new'].join('\n');
 const f=reviewFixture(reviewFor(diff));assert.deepEqual(short(f),[]);
});

test('combined diffs remain visible without two-sided anchors',()=>{
 const diff=['diff --cc merge.txt','--- a/merge.txt','+++ b/merge.txt','@@@ -1,1 -1,1 +1,1 @@@','--old','++new'].join('\n');
 const f=reviewFixture(reviewFor(diff));assert.equal(f.render().lines.length,6);assert.deepEqual(short(f),[]);
});
