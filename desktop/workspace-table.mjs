import {workspaceTextResultFits} from './workspace-text-result.mjs';

const MAX_ROWS=100000,MAX_COLUMNS=1024,MAX_CELLS=1000000,MAX_VALUE=8192;
const fail=(message,code='WORKSPACE_TABLE_INVALID')=>Object.assign(Error(message),{code});

// Tool adapters preserve error text. Keep the location first and use the same
// UTF-16 offset and raw-byte fingerprint as an ordinary pinned workspace read.
function structuralError(message,row,column,offset,sha256){
 return fail(`Record ${row}, column ${column}, UTF-16 offset ${offset}. File SHA-256 ${sha256}.\n${message}`);
}
const integer=(value,min,max)=>Number.isSafeInteger(value)&&value>=min&&value<=max;
function object(value,keys){return value!==null&&typeof value==='object'&&!Array.isArray(value)&&Object.keys(value).every(key=>keys.includes(key));}

/** Validate and copy optional selection before approval. Ordinary reads are unchanged. */
export function workspaceTableInput(args){
 if(args.table===undefined)return null;
 if(args.find!==undefined||args.offset!==undefined||args.limit!==undefined)throw fail('Table selection cannot be combined with find, offset or limit.');
 const value=args.table;
 if(!object(value,['delimiter','fromRow','maxRows','columns','equals']))throw fail('Provide a table selection with only delimiter, fromRow, maxRows, columns and equals.');
 const {delimiter,fromRow=1,maxRows=10,columns,equals}=value;
 if(![',','\t',';'].includes(delimiter))throw fail('Choose an explicit comma, tab or semicolon delimiter.');
 if(!integer(fromRow,1,Number.MAX_SAFE_INTEGER)||!integer(maxRows,1,20))throw fail('Choose a positive source record number and 1 to 20 records per page.');
 if(fromRow>1&&args.expectedSha256===undefined)throw fail('Continuing a table requires its expectedSha256 fingerprint.');
 let projection;
 if(columns!==undefined){
  if(!Array.isArray(columns)||!columns.length||columns.length>32||[...columns].some(column=>!integer(column,1,MAX_COLUMNS))||new Set(columns).size!==columns.length)throw fail('Select 1 to 32 distinct column numbers between 1 and 1024.');
  projection=Object.freeze([...columns]);
 }
 let filter;
 if(equals!==undefined){
  if(!object(equals,['column','value'])||!integer(equals.column,1,MAX_COLUMNS)||typeof equals.value!=='string'||equals.value.length>256||!equals.value.isWellFormed())throw fail('Match an exact decoded value of at most 256 UTF-16 units in one numbered column.');
  filter=Object.freeze({column:equals.column,value:equals.value});
 }
 return Object.freeze({delimiter,fromRow,maxRows,columns:projection,equals:filter});
}

function decoded(data,field){return field.quoted?data.slice(field.start+1,field.end-1).replaceAll('""','"'):data.slice(field.start,field.end);}
function cell(data,field,column){
 // No selected string allocation can exceed twice the decoded bound plus quotes.
 if(field.end-field.start>MAX_VALUE*2+2)throw fail('A selected cell exceeds 8192 UTF-16 units; use an ordinary pinned text read.','WORKSPACE_TABLE_ROW_TOO_LARGE');
 const value=decoded(data,field);
 if(value.length>MAX_VALUE)throw fail('A selected cell exceeds 8192 UTF-16 units; use an ordinary pinned text read.','WORKSPACE_TABLE_ROW_TOO_LARGE');
 return {column,value,start:field.start,end:field.end};
}

/** Parse only the approved stable decoded snapshot. No header/type inference.
 * Full-file grammar and width validation are intentional, even after page fill.
 * Memory retains only projected field ranges/current row and complete bounded rows.
 */
export function selectWorkspaceTable(data, options, {path, sha256, inlineBytes}) {
 const {delimiter, fromRow, maxRows, equals} = options;
 let index = 0, totalRows = 0, columnCount = 0, scannedCells = 0, nextRow = null;
 let columns = options.columns;
 const selected = columns ? new Set(columns) : null;
 if (selected && equals) {
  selected.add(equals.column);
 }
 // Input validation limits delimiter to comma, tab or semicolon.
 const separator = delimiter.charCodeAt(0);
 const unquoted = new RegExp('[^"' + delimiter + '\\r\\n]*', 'y');
 const fields = new Map(), rows = [];
 const result = () => ({
  path, sha256, table: {delimiter, columns: columns || [], ...(equals ? {equals} : {})},
  totalRows, columnCount, fromRow, rows, nextRow,
 });
 // Reserve room for the final counts and cursor before admitting each row.
 const fits = () => workspaceTextResultFits({
  ...result(), totalRows: MAX_ROWS, columnCount: MAX_COLUMNS, nextRow: MAX_ROWS,
 });
 while (index < data.length) {
  if (++totalRows > MAX_ROWS) {
   throw fail('This table exceeds the 100000-record scan limit.');
  }
  const selecting = totalRows >= fromRow && nextRow === null;
  if (selecting) {
   fields.clear();
  }
  let column = 0, firstExtraStart, recordEnd;
  for (;;) {
   if (++column > MAX_COLUMNS || ++scannedCells > MAX_CELLS) {
    throw fail('This table exceeds the 1024-column or 1000000-cell scan limit.');
   }
   const start = index;
   let endUnit = data.charCodeAt(index);
   const quoted = endUnit === 34;
   if (quoted) {
    index++;
    let closed = false;
    while (index < data.length) {
     if (data.charCodeAt(index++) !== 34) {
      continue;
     }
     if (data.charCodeAt(index) !== 34) {
      closed = true;
      break;
     }
     index++;
    }
    if (!closed) {
     throw structuralError('An unclosed quoted field makes this table ambiguous.',
      totalRows, column, start, sha256);
    }
    endUnit = data.charCodeAt(index);
    if (index < data.length && endUnit !== separator && endUnit !== 13 && endUnit !== 10) {
     throw structuralError('Only a delimiter or record end may follow a closing quote.',
      totalRows, column, index, sha256);
    }
   } else {
    // Short fields stay in the loop. Long ones use the native span scan.
    const shortEnd = Math.min(index + 8, data.length);
    while (index < shortEnd && endUnit !== separator && endUnit !== 34
        && endUnit !== 13 && endUnit !== 10) {
     endUnit = data.charCodeAt(++index);
    }
    if (index === shortEnd && index < data.length) {
     unquoted.lastIndex = index;
     unquoted.test(data);
     index = unquoted.lastIndex;
     endUnit = data.charCodeAt(index);
    }
    if (endUnit === 34) {
     throw structuralError('A quote inside an unquoted field makes this table ambiguous.',
      totalRows, column, index, sha256);
    }
   }
   if (selecting && (selected ? selected.has(column) : column <= 32)) {
    fields.set(column, {start, end: index, quoted});
   }
   if (endUnit === separator) {
    index++;
    if (column === columnCount) {
     firstExtraStart = index;
    }
    continue;
   }
   recordEnd = index;
   if (endUnit === 13) {
    endUnit = data.charCodeAt(++index);
   }
   if (endUnit === 10) {
    index++;
   }
   break;
  }
  if (totalRows === 1) {
   columnCount = column;
   if (!columns) {
    if (columnCount > 32) {
     throw fail('This table has more than 32 columns; request an explicit projection.');
    }
    columns = Array.from({length: columnCount}, (_, i) => i + 1);
   }
   if (columns.some(value => value > columnCount) || equals && equals.column > columnCount) {
    throw fail('A requested column is outside this table.');
   }
  } else if (column !== columnCount) {
   const hasExtra = column > columnCount;
   throw structuralError('Records have different column counts; choose the correct '
    + 'dialect or use an ordinary text read.', totalRows,
   hasExtra ? columnCount + 1 : column + 1, hasExtra ? firstExtraStart : recordEnd, sha256);
  }
  if (!selecting) {
   continue;
  }
  if (equals) {
   const field = fields.get(equals.column);
   // A <=256-unit literal cannot match a raw quoted spelling longer than 514.
   if (field.end - field.start > 514 || decoded(data, field) !== equals.value) {
    continue;
   }
  }
  if (rows.length === maxRows) {
   nextRow = totalRows;
   continue;
  }
  try{
   const cells = columns.map(column => cell(data, fields.get(column), column));
   rows.push({row: totalRows, cells});
   if (!fits()) {
    rows.pop();
    throw fail('A selected record cannot fit the 64 KiB response limit; '
     + 'request fewer columns or use pinned text reads.', 'WORKSPACE_TABLE_ROW_TOO_LARGE');
   }
  }catch(error){
   if(error.code!=='WORKSPACE_TABLE_ROW_TOO_LARGE'||!rows.length)throw error;
   nextRow=totalRows;
  }
 }
 if(!totalRows&&(columns||equals))throw fail('An empty file has no columns to select or filter.');
 const output=result();
 if (!workspaceTextResultFits(output)) {
  throw fail('Table metadata exceeds the 64 KiB response limit.');
 }
 if (inlineBytes !== undefined) {
  // Counts are final. Keep an already-fitting page byte-identical.
  while (!workspaceTextResultFits(output, inlineBytes)) {
   if (!rows.length) {
    throw fail('Table metadata exceeds the inline response limit.');
   }
   if (rows.length === 1) {
    throw fail('A selected record cannot fit the inline response limit; '
     + 'request fewer columns or use pinned text reads.', 'WORKSPACE_TABLE_ROW_TOO_LARGE');
   }
   output.nextRow = rows.pop().row;
  }
 }
 return output;
}
