// Independent small expectations for the app's existing inline dialect.
// Token: [UTF-16 start, complete spelling, active capture number, capture value].
export const inlineMarkdownCases=[
 {id:'literal-prose',family:'literal',text:'Plain α😀 text.',tokens:[]},
 {id:'literal-brackets',family:'literal',text:'Literal [[[[[[[[ end',tokens:[]},
 {id:'literal-ticks',family:'literal',text:'Literal `````` end',tokens:[]},
 {id:'literal-url',family:'literal',text:'https://',tokens:[]},
 {id:'code-one',family:'code',text:'`one`',tokens:[[0,'`one`',2,'one']]},
 {id:'code-inner-tick',family:'code',text:'xx ``a`b`` end',tokens:[[3,'``a`b``',2,'a`b']]},
 {id:'code-pair',family:'code',text:'`one` and `two`',tokens:[[0,'`one`',2,'one'],[10,'`two`',2,'two']]},
 {id:'code-unicode',family:'code',text:'`α😀`',tokens:[[0,'`α😀`',2,'α😀']]},
 {id:'strong-star',family:'strong',text:'**bold**',tokens:[[0,'**bold**',3,'bold']]},
 {id:'strong-underscore',family:'strong',text:'__wide__',tokens:[[0,'__wide__',4,'wide']]},
 {id:'strong-offset',family:'strong',text:'a **x** z',tokens:[[2,'**x**',3,'x']]},
 {id:'strong-nested',family:'strong',text:'**a *b* c**',tokens:[[0,'**a *b* c**',3,'a *b* c']]},
 {id:'emphasis-star',family:'emphasis',text:'*word*',tokens:[[0,'*word*',6,'word']]},
 {id:'emphasis-underscore',family:'emphasis',text:'_word_',tokens:[[0,'_word_',7,'word']]},
 {id:'emphasis-word-control',family:'emphasis',text:'x*no*word',tokens:[]},
 {id:'emphasis-spaces',family:'emphasis',text:'*two words*',tokens:[[0,'*two words*',6,'two words']]},
 {id:'strike-one',family:'strike',text:'~~gone~~',tokens:[[0,'~~gone~~',5,'gone']]},
 {id:'strike-offset',family:'strike',text:'before ~~x~~ after',tokens:[[7,'~~x~~',5,'x']]},
 {id:'strike-tilde-control',family:'strike',text:'~~a~b~~',tokens:[]},
 {id:'strike-unicode-offset',family:'strike',text:'😀 ~~β~~',tokens:[[3,'~~β~~',5,'β']]},
 {id:'link-label',family:'links',text:'[Read](https://example.com/a)',tokens:[[0,'[Read](https://example.com/a)',8,'Read']]},
 {id:'link-url',family:'links',text:'Go https://example.com/x.',tokens:[[3,'https://example.com/x',10,'https://example.com/x']]},
 {id:'link-parentheses',family:'links',text:'[x](https://example.com/a(b))',tokens:[[0,'[x](https://example.com/a(b))',8,'x']]},
 {id:'link-path',family:'links',text:'See C:/work/a.txt now',tokens:[[4,'C:/work/a.txt',10,'C:/work/a.txt']]},
];
export const inlineStressText=(family,size)=>'Literal: '+(family==='brackets'?'[':family==='backticks'?'`':'x').repeat(size)+' END_SENTINEL';
