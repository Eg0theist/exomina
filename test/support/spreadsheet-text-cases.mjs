// Frozen before the repair. Expected values are declared from the source data.
// These table cells are literals; no Markdown pipe, CR/LF or formatting ambiguity.
const controls = Array.from({ length: 32 }, (_, code) => code)
  .filter(code => ![9, 10, 13].includes(code))
  .map(code => ({ id: `C0-${code.toString(16).padStart(2, '0')}`, value: `left${String.fromCharCode(code)}right` }));
export const SPREADSHEET_TEXT_CASES = Object.freeze([
  ...controls,
  { id: 'noncharacter-fffe', value: 'left\uffferight' },
  { id: 'noncharacter-ffff', value: 'left\uffffright' },
  { id: 'internal-tab', value: 'left\tright' },
  ...[
    'literal_x0041_', '_x0000_', '_x005F_', '_x005F_x0041_',
    '_x005f_x0041_', '_x0041__x0042_', '_X0041_', '_xD83E__xDD8A_',
  ].map((value, index) => ({ id: `literal-${index + 1}`, value })),
].map(item => Object.freeze(item)));
export const spreadsheetTextSource = () => '| Case | Value |\n| --- | --- |\n' + SPREADSHEET_TEXT_CASES.map(item => `| ${item.id} | \`${item.value}\` |`).join('\n');
