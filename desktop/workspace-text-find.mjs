import {createHash} from 'node:crypto';
import {workspaceTextResultFits} from './workspace-text-result.mjs';

const MAX_NEEDLE=256,MAX_MATCHES=20,CONTEXT=80;

/** Snapshot the optional find/precondition contract before approval or file IO. */
export function workspaceFindInput(args){
 const {find,expectedSha256,offset=0,limit=16000}=args;
 if(find!==undefined){
  if(typeof find!=='string'||!find.length||find.length>MAX_NEEDLE||!find.isWellFormed())throw Error('Find a literal, well-formed text string of 1 to 256 UTF-16 units.');
  if(!Number.isSafeInteger(offset)||offset<0)throw Error('Choose a nonnegative UTF-16 find offset.');
  if(!Number.isSafeInteger(limit)||limit<1||limit>64000)throw Error('Search between 1 and 64000 UTF-16 start positions per page.');
 }
 if(expectedSha256!==undefined&&(typeof expectedSha256!=='string'||!/^[a-f0-9]{64}$/.test(expectedSha256)))throw Error('Provide a lowercase 64-character SHA-256 fingerprint.');
 return Object.freeze({find,expectedSha256,offset,limit});
}

/** Hash exactly the raw bytes supplied to the decoder, including a BOM. */
export function workspaceTextFingerprint(bytes,expectedSha256){
 const sha256=createHash('sha256').update(bytes).digest('hex');
 if(expectedSha256!==undefined&&sha256!==expectedSha256)throw Object.assign(Error('The file bytes changed. Start a new read or find after reviewing the file.'),{code:'WORKSPACE_TEXT_CHANGED'});
 return sha256;
}

const high=unit=>unit>=0xd800&&unit<=0xdbff;
const low=unit=>unit>=0xdc00&&unit<=0xdfff;
function excerpt(data,start,end){
 let excerptStart=Math.max(0,start-CONTEXT),excerptEnd=Math.min(data.length,end+CONTEXT);
 if(low(data.charCodeAt(excerptStart))&&high(data.charCodeAt(excerptStart-1)))excerptStart++;
 if(high(data.charCodeAt(excerptEnd-1))&&low(data.charCodeAt(excerptEnd)))excerptEnd--;
 return {start,end,excerptStart,excerptEnd,text:data.slice(excerptStart,excerptEnd)};
}

/** Literal case-sensitive search; coverage refers to match START positions.
 * Caller supplies validated options. Overlapping matches are retained. Each
 * complete needle may extend past the half-open scanned interval. No cache or
 * multi-call snapshot is implied: pin sha256 on every continuation/read to make
 * a consistent source claim, and require contiguous intervals from zero.
 */
export function findWorkspaceText(data, {find, offset, limit}, {path, sha256, inlineBytes}) {
 const totalCharacters=data.length,searchedFrom=Math.min(offset,totalCharacters),spanEnd=Math.min(totalCharacters,searchedFrom+limit),matches=[];
 // Include only the small tail needed to complete a crossing needle. Do not
 // search the rest of a large file merely to learn that this span has no hit.
 const window=data.slice(searchedFrom,Math.min(totalCharacters,spanEnd+find.length-1));
 let local=window.indexOf(find),at=local<0?-1:searchedFrom+local;
 while(at>=0&&at<spanEnd&&matches.length<MAX_MATCHES){
  matches.push(excerpt(data,at,at+find.length));
  local=window.indexOf(find,local+(data.codePointAt(at)>0xffff?2:1));
  at=local<0?-1:searchedFrom+local;
 }
 const searchedTo = at >= 0 && at < spanEnd ? at : spanEnd;
 const page = {path, find, sha256, matches, searchedFrom, searchedTo, totalCharacters,
  nextOffset: searchedTo < totalCharacters ? searchedTo : null};
 while (inlineBytes !== undefined && !workspaceTextResultFits(page, inlineBytes)) {
  if (matches.length <= 1) {
   throw Error('A literal find result exceeds the response limit. Use a pinned offset read.');
  }
  page.nextOffset = page.searchedTo = matches.pop().start;
 }
 return page;
}
