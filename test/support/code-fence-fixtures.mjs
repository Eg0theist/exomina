// Independently declared synthetic source/body pairs. No evidence-directory or account dependency.
const bt = '`', tick = n => bt.repeat(n);
function example(id, opener, body, language, { closer = tick(3), before = '', after = true } = {}) {
  const prefix = '# Fixture ' + id + '\n\n' + before + opener + '\n';
  const suffix = after ? '\n\nAfter ' + id + '.' : '';
  const source = prefix + body + (closer === null ? '' : (body ? '\n' : '') + closer) + suffix;
  const tokenAt = language ? opener.indexOf(language, opener.search(/[`~]/) + (opener.match(/[`~]+/)?.[0].length || 0)) : 0;
  return Object.freeze({ id, source, body, language, start: body ? prefix.length : prefix.length - 1, languageStart: '# Fixture '.length + id.length + 2 + before.length + tokenAt,
    after: after ? 'After ' + id + '.' : null, query: body ? body.split('\n').find(line => line.trim()) : language });
}
export const annotatedFences = Object.freeze([
  example('attributes', tick(3)+'js title="sample.js"', 'const literal = "**keep-attributes**";\n// [source](https://example.invalid)', 'js'),
  example('spaced', '  '+tick(3)+'  python\tlinenums', 'print("**keep-spaced**")\n\tprint("茶 🌙")', 'python'),
  example('tilde', '~~~ruby startline=3 $%@#$', 'value = "**keep-tilde**"', 'ruby', {closer:'~~~~~'}),
  example('mime', tick(3)+'application/json title=data', '{"literal":"**keep-mime**","n":42}', 'application/json'),
  example('unicode', tick(3)+'café title=日本語', 'café **keep-unicode** 茶 🌙', 'café'),
  example('long', tick(5)+'markdown title=example', tick(3)+'js\n**keep-long**\n'+tick(3)+'\n~~~', 'markdown', {closer:tick(6)}),
  example('tilde-info', '~~~python title="a'+bt+'b" ~~~', '**keep-tilde-info**', 'python', {closer:'~~~'}),
  example('unclosed', tick(3)+'sh title=unfinished', 'echo "**keep-unclosed**"\n'+tick(2)+'\n~~~', 'sh', {closer:null,after:false}),
  example('empty', tick(3)+'text title=empty', '', 'text'),
  example('adjacent', tick(3)+'json {.numberLines}', '{"literal":"**keep-adjacent**"}', 'json', {before:'Intro adjacent.\n'}),
  example('attribute-only', tick(3)+'title="sample.js"', '**keep-attribute-only**', 'title="sample.js"'),
  example('marker-label', '~~~ ~~~ title=x', '**keep-marker-label**', '~~~', {closer:'~~~'})
]);

export const fenceControls = Object.freeze([
  { id:'ordinary', source:'```js\n**literal**\n```\nAfter', types:['code','paragraph'], code:'**literal**', language:'js', txt:'**literal**\n\nAfter\n' },
  { id:'blank-language', source:'```   \nplain\n```', types:['code'], code:'plain', language:'', txt:'plain\n' },
  { id:'longer-close', source:'````js\n```\nbody\n`````', types:['code'], code:'```\nbody', language:'js', txt:'```\nbody\n' },
  { id:'mixed-and-short', source:'~~~~text\n~~~\n```\nbody\n~~~~', types:['code'], code:'~~~\n```\nbody', language:'text', txt:'~~~\n```\nbody\n' },
  { id:'close-info', source:'```text\n``` title=x\nbody\n```', types:['code'], code:'``` title=x\nbody', language:'text', txt:'``` title=x\nbody\n' },
  { id:'invalid-backtick-info', source:'```js title="a`b"\n**prose**', types:['paragraph'], txt:'``js title="ab"\nprose\n' },
  { id:'inline-not-fence', source:'```npm install``` then run it\n**prose**', types:['paragraph'], txt:'npm install then run it\nprose\n' },
  { id:'two-ticks', source:'``inline``\nplain', types:['paragraph'], txt:'inline\nplain\n' },
  { id:'crlf', source:'```js\r\nx\r\n```\r\nAfter', types:['code','paragraph'], code:'x\r', language:'js', txt:'x\n\nAfter\n' },
  { id:'legacy-indent', source:'    ```js\n    x\n    ```', types:['code'], code:'    x', language:'js', txt:'    x\n' },
  { id:'ordinary-structures', source:'# Title\n\n> Quote\n\n- Item\n\nPlain **bold**.', types:['heading','quote','list','paragraph'], txt:'Title\n\nQuote\n\n• Item\n\nPlain bold.\n' },
  { id:'table', source:'| A | B |\n| --- | --- |\n| 1 | literal |', types:['table'], txt:'A\tB\n1\tliteral\n' }
]);
