import test from 'node:test';
import assert from 'node:assert/strict';
import { parseChatLink, decodeChatFilePath, normalizeLocalFileLink } from '../desktop/chat-links.mjs';

test('chat links handle web addresses and local paths with spaces, parentheses and line suffixes',()=>{
  assert.deepEqual(parseChatLink('https://example.com/a(b)?q=x'),{kind:'web',url:'https://example.com/a(b)?q=x'});
  assert.deepEqual(parseChatLink('<C:/Program Files/Exomina/icon (2).png>'),{kind:'file',path:'C:/Program Files/Exomina/icon (2).png'});
  assert.deepEqual(parseChatLink('C:\\Project\\app.py:12:3'),{kind:'file',path:'C:\\Project\\app.py',line:12,column:3});
  assert.deepEqual(parseChatLink('C:/Project/notes.md#L10-L20'),{kind:'file',path:'C:/Project/notes.md',line:10});
  assert.deepEqual(parseChatLink('file:///C:/My%20Files/report.pdf'),{kind:'file',path:'C:/My Files/report.pdf'});
  assert.deepEqual(parseChatLink('/tmp/report.pdf:7'),{kind:'file',path:'/tmp/report.pdf',line:7});
  assert.equal(decodeChatFilePath('E:/Workshop/Play%20The%20Ninth%20Toll.cmd'), 'E:/Workshop/Play The Ninth Toll.cmd');
  assert.equal(decodeChatFilePath('./R%C3%A9sum%C3%A9%20%28final%29.txt'), './Résumé (final).txt');
  assert.equal(decodeChatFilePath('E:/Workshop/100% done.txt'), null);
  assert.equal(decodeChatFilePath('E:/Workshop/bad%00.txt'), null);
  assert.equal(decodeChatFilePath('E:/Workshop/bad%3Astream'), null);
});
test('unsafe schemes, embedded credentials, device paths and alternate streams are not links',()=>{
  for(const input of ['javascript:alert(1)','data:text/html,test','https://user:pass@example.com','\\\\.\\PhysicalDrive0','C:/image.png:stream','file://remotehost/share/report.pdf','C:/foo\nbar'])assert.equal(parseChatLink(input),null,input);
});

test('the path forms models are told to write are exactly the ones that render as links', async () => {
  const { workingInstructions } = await import('../desktop/context.mjs');
  assert.match(workingInstructions, /full absolute path/);
  assert.match(workingInstructions, /starting with \.\/ relative to the chat workspace/);
  assert.equal(parseChatLink(String.raw`C:\Program Files\Exomina\Workspace\notes-review\form.docx`)?.kind, 'file');
  assert.equal(parseChatLink('./notes-review/form.docx')?.kind, 'file');
  // The form the guidance warns against stays plain text.
  assert.equal(parseChatLink(String.raw`Workspace\notes-review\form.docx`), null);
  assert.equal(parseChatLink('folder/file.md'), null);
});

test('normalizeLocalFileLink prefixes bare workspace-relative file paths while rejecting non-file and unsafe forms', () => {
  assert.equal(normalizeLocalFileLink('UEKhyra/Fleurs/ProductionPass/index.html'), './UEKhyra/Fleurs/ProductionPass/index.html');
  assert.equal(normalizeLocalFileLink('UEKhyra\\Fleurs\\WindowProd.png'), './UEKhyra\\Fleurs\\WindowProd.png');
  assert.equal(normalizeLocalFileLink('report.html'), './report.html');
  assert.equal(normalizeLocalFileLink('./UEKhyra/Fleurs/ProductionPass/index.html'), './UEKhyra/Fleurs/ProductionPass/index.html');
  assert.equal(normalizeLocalFileLink('E:/KhyraWorkshop/Procession.png'), 'E:/KhyraWorkshop/Procession.png');
  assert.equal(normalizeLocalFileLink('file:///E:/KhyraWorkshop/Procession.png'), 'file:///E:/KhyraWorkshop/Procession.png');
  for (const rejected of [
    '',
    '   ',
    'https://example.com/a.png',
    'exomina://settings/models',
    'mailto:user@example.com',
    'javascript:alert(1)',
    'data:text/html,test',
    '//server/share/file.png',
    '\\\\.\\PhysicalDrive0',
    'foo.png:stream',
    'C:/foo.png:stream',
    'C:relative.png',
    'foo\nbar.png',
  ]) {
    assert.equal(normalizeLocalFileLink(rejected), null, rejected);
  }
});

test('allowlisted exomina:// navigation links resolve to read-only UI destinations and reject unsafe forms', async () => {
  const { workingInstructions } = await import('../desktop/context.mjs');
  assert.match(workingInstructions, /exomina:\/\/library\/projects/);
  assert.match(workingInstructions, /exomina:\/\/composer\/context/);
  assert.deepEqual(parseChatLink('exomina://library/projects'), {
    kind: 'app', destination: 'workbench:projects', page: 'workbench', tab: 'projects', label: 'Library · Projects', url: 'exomina://library/projects',
  });
  assert.equal(parseChatLink('exomina://projects')?.destination, 'workbench:projects');
  assert.equal(parseChatLink('exomina://settings/models')?.destination, 'settings:models');
  assert.equal(parseChatLink('exomina://settings/local-ai')?.destination, 'settings:local-ai');
  assert.equal(parseChatLink('exomina://settings')?.destination, 'settings:general');
  assert.equal(parseChatLink('exomina://settings/connections')?.destination, 'connections');
  assert.equal(parseChatLink('exomina://composer/context')?.control, 'context');
  assert.equal(parseChatLink('exomina://composer/council')?.control, 'council');
  assert.equal(parseChatLink('exomina://composer/permissions')?.control, 'permissions');
  assert.equal(parseChatLink('exomina://composer/model')?.control, 'model');
  assert.equal(parseChatLink('EXOMINA://Tools/')?.destination, 'tools');
  for (const bad of [
    'exomina://',
    'exomina://delete-all',
    'exomina://library/unknown',
    'exomina://settings/secret',
    'exomina://composer',
    'exomina://composer/unknown',
    'exomina://projects/extra',
    'exomina://settings/models?reset=1',
    'exomina://library/projects#run',
    'exomina://user@settings/models',
    'exomina://settings/models%2f..',
    'exomina://settings\\models',
  ]) {
    assert.equal(parseChatLink(bad), null, bad);
  }
});
