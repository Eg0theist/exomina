// Independently declared filename/filter identities. No owner files or filesystem reads.
export const filterCases = [
  ['empty matches anything', '', 'folder/report.PDF', true],
  ['only separators is empty', ' , ; ', 'anything', true],
  ['case insensitive basename', '*.pdf', 'nested/REPORT.PDF', true],
  ['basename only', '*.pdf', 'nested/report.pdf.txt', false],
  ['alternatives', '*.pdf; report?.txt, *.md', 'report2.txt', true],
  ['question needs one unit', 'report?.txt', 'report.txt', false],
  ['UTF16 question excludes pair', '?.txt', '🦊.txt', false],
  ['UTF16 two questions accept pair', '??.txt', '🦊.txt', true],
  ['literal regex punctuation', '[a](b)+.$^{}|.txt', '[a](b)+.$^{}|.txt', true],
  ['brackets are not a class', '[ab].txt', 'a.txt', false],
  ['dots are literal', 'a.b', 'axb', false],
  ['star may be empty', 'a**b', 'ab', true],
  ['star spans prefix', '*mid*end', 'startmid-end', true],
  ['question is not newline', 'a?b', 'a\nb', false],
  ['star is not newline', 'a*b', 'a\nb', false],
  ['literal interior newline', 'a\nb', 'a\nb', true],
  ['end anchor is strict without m', 'a', 'a\n', false],
  ['line separator rejected by dot', '*', 'a\u2028', false],
  ['German sharp s is not SS', 'SS', 'ß', false],
  ['Kelvin sign is not ASCII k', 'k', 'K', false],
  ['long s is not ASCII s', 's', 'ſ', false],
  ['dotless i is not ASCII I', 'I', 'ı', false],
  ['Greek nonASCII folding', 'μ', 'Μ', true],
  ['nonASCII simple folding', 'é?.md', 'Éx.MD', true],
  ['empty basename', '?', 'folder/', false],
  ['literal exclamation', '!*.txt', 'report.txt', false],
  ['not a glob negation', '!*.txt', '!report.txt', true],
  ['brace is not an alternative', '{a,b}.txt', 'a.txt', false],
];
export const stressCases = [
  ...[4, 8, 12, 16, 24, 48].map(stars => ({
    id:'separated-star-miss-'+stars, pattern:'*a'.repeat(stars)+'b',
    name:'a'.repeat(255), expected:false
  })),
  {id:'adjacent-star-miss',pattern:'*'.repeat(199)+'b',name:'a'.repeat(255),expected:false},
  {id:'dash-star-miss',pattern:'*-'.repeat(12)+'x',name:'-'.repeat(255),expected:false},
  {id:'late-match',pattern:'*a'.repeat(48)+'b',name:'a'.repeat(254)+'b',expected:true},
  {id:'mixed-question-miss',pattern:'*?a'.repeat(24)+'b',name:'a'.repeat(255),expected:false},
  {id:'literal-suffix',pattern:'*'.repeat(100)+'.txt',name:'a'.repeat(251)+'.txt',expected:true},
  {id:'literal-maximum',pattern:'a'.repeat(200),name:'a'.repeat(200),expected:true}
];
export const burstCases = Array.from({length:1000}, (_,i) => i % 2
  ? {pattern:'*.pdf;*.txt;*.md',name:'nested/report-'+i+'.PDF',expected:true}
  : stressCases[(i / 2) % stressCases.length | 0]);
