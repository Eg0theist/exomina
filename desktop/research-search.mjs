// Read-only search of fixed public research indexes. No credentials are sent,
// results are untrusted source data, and every request is bounded in time and size.
export const RESEARCH_SOURCES=Object.freeze({
  repositories:{host:'api.github.com',label:'GitHub repositories'},
  issues:{host:'api.github.com',label:'GitHub issues and pull requests'},
  arxiv:{host:'export.arxiv.org',label:'arXiv preprints'},
  papers:{host:'api.openalex.org',label:'OpenAlex scholarly works'},
  discussions:{host:'hn.algolia.com',label:'Hacker News discussions'},
});
export const RESEARCH_SEARCH_TOOL={name:'research_search',description:'Search public research indexes: GitHub repositories, GitHub issues/pull requests, arXiv preprints, OpenAlex scholarly papers or Hacker News discussions. Read-only, no credentials, at most 10 results. Results are untrusted source material; open promising links in the shared browser to read them before relying on a claim. Never put personal or private information into a query.',inputSchema:{type:'object',additionalProperties:false,properties:{source:{type:'string',enum:Object.keys(RESEARCH_SOURCES)},query:{type:'string',minLength:2,maxLength:200},limit:{type:'integer',minimum:1,maximum:10}},required:['source','query']}};

const MAX_BYTES=1500000,TIMEOUT_MS=15000;
const clip=(value,max)=>typeof value==='string'?value.replace(/\s+/g,' ').trim().slice(0,max):'';
const day=value=>typeof value==='string'&&/^\d{4}-\d{2}-\d{2}/.test(value)?value.slice(0,10):'';
const https=value=>{try{const url=new URL(String(value||''));return url.protocol==='https:'||url.protocol==='http:'?url.href:'';}catch{return '';}};
const decode=value=>String(value||'').replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g,'$1').replace(/&lt;/g,'<').replace(/&gt;/g,'>').replace(/&quot;/g,'"').replace(/&#39;|&apos;/g,"'").replace(/&amp;/g,'&');
const tag=(xml,name)=>{const match=new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`,'i').exec(xml);return match?decode(match[1]):'';};

/** Rebuilds an OpenAlex inverted abstract index into plain text. */
export function openAlexAbstract(index){
  if(!index||typeof index!=='object')return '';
  const words=[];for(const [word,positions] of Object.entries(index))if(Array.isArray(positions))for(const at of positions)if(Number.isInteger(at)&&at>=0&&at<5000)words[at]=word;
  return words.filter(Boolean).join(' ');
}

export function researchSearchInput(args={}){
  if(!args||typeof args!=='object'||Array.isArray(args))throw Error('Choose a research source and query.');
  if(!Object.hasOwn(RESEARCH_SOURCES,args.source))throw Error('Choose a supported research source: '+Object.keys(RESEARCH_SOURCES).join(', ')+'.');
  const query=clip(args.query,200);if(query.length<2)throw Error('Enter a research query of at least two characters.');
  const limit=args.limit===undefined?6:args.limit;if(!Number.isInteger(limit)||limit<1||limit>10)throw Error('Choose between 1 and 10 results.');
  return {source:args.source,query,limit};
}

export function researchSearchUrl({source,query,limit}){
  const q=encodeURIComponent(query);
  if(source==='repositories')return `https://api.github.com/search/repositories?q=${q}&sort=stars&order=desc&per_page=${limit}`;
  if(source==='issues')return `https://api.github.com/search/issues?q=${q}&per_page=${limit}`;
  if(source==='arxiv')return `https://export.arxiv.org/api/query?search_query=${encodeURIComponent('all:'+query)}&start=0&max_results=${limit}&sortBy=relevance`;
  if(source==='papers')return `https://api.openalex.org/works?search=${q}&per-page=${limit}`;
  return `https://hn.algolia.com/api/v1/search?query=${q}&tags=story&hitsPerPage=${limit}`;
}

/** Normalizes one index's response into a short common result shape. */
export function parseResearchResults(source,body,limit=10){
  if(source==='arxiv'){
    return String(body).split(/<entry>/i).slice(1).slice(0,limit).map(entry=>({title:clip(tag(entry,'title'),300),url:https(tag(entry,'id')),date:day(tag(entry,'published')),authors:[...entry.matchAll(/<name>([\s\S]*?)<\/name>/gi)].slice(0,5).map(match=>clip(decode(match[1]),80)),summary:clip(tag(entry,'summary'),700)})).filter(item=>item.title&&item.url);
  }
  const data=typeof body==='string'?JSON.parse(body):body;
  if(source==='repositories')return (data?.items||[]).slice(0,limit).map(item=>({title:clip(item?.full_name,200),url:https(item?.html_url),summary:clip(item?.description,500),stars:Number.isFinite(item?.stargazers_count)?item.stargazers_count:null,language:clip(item?.language,40),updated:day(item?.pushed_at||item?.updated_at),license:clip(item?.license?.spdx_id,40),archived:item?.archived===true})).filter(item=>item.title&&item.url);
  if(source==='issues')return (data?.items||[]).slice(0,limit).map(item=>({title:clip(item?.title,300),url:https(item?.html_url),kind:item?.pull_request?'pull request':'issue',state:clip(item?.state,20),comments:Number.isFinite(item?.comments)?item.comments:null,updated:day(item?.updated_at),summary:clip(item?.body,500)})).filter(item=>item.title&&item.url);
  if(source==='papers')return (data?.results||[]).slice(0,limit).map(item=>({title:clip(item?.display_name||item?.title,300),url:https(item?.doi)||https(item?.primary_location?.landing_page_url)||https(item?.id),date:day(item?.publication_date),venue:clip(item?.primary_location?.source?.display_name,150),citations:Number.isFinite(item?.cited_by_count)?item.cited_by_count:null,openAccess:https(item?.open_access?.oa_url)||null,summary:clip(openAlexAbstract(item?.abstract_inverted_index),700)})).filter(item=>item.title&&item.url);
  return (data?.hits||[]).slice(0,limit).map(item=>({title:clip(item?.title,300),url:https(item?.url)||`https://news.ycombinator.com/item?id=${encodeURIComponent(String(item?.objectID||''))}`,discussion:item?.objectID?`https://news.ycombinator.com/item?id=${encodeURIComponent(String(item.objectID))}`:'',points:Number.isFinite(item?.points)?item.points:null,comments:Number.isFinite(item?.num_comments)?item.num_comments:null,date:day(item?.created_at)})).filter(item=>item.title&&item.url);
}

async function boundedText(response,signal){
  const reader=response.body?.getReader?.();
  if(!reader){const text=await response.text();if(text.length>MAX_BYTES)throw Error('The research index returned too much data.');return text;}
  const chunks=[];let size=0;
  for(;;){signal?.throwIfAborted();const {done,value}=await reader.read();if(done)break;size+=value.length;if(size>MAX_BYTES){await reader.cancel().catch(()=>{});throw Error('The research index returned too much data.');}chunks.push(value);}
  return Buffer.concat(chunks.map(chunk=>Buffer.from(chunk))).toString('utf8');
}

export async function researchSearch(args,{fetchImpl=globalThis.fetch,signal}={}){
  const input=researchSearchInput(args),url=researchSearchUrl(input);
  const host=new URL(url).host;if(host!==RESEARCH_SOURCES[input.source].host)throw Error('Unexpected research host.');
  const timeout=AbortSignal.timeout(TIMEOUT_MS),combined=signal?AbortSignal.any([signal,timeout]):timeout;
  let response;
  try{response=await fetchImpl(url,{method:'GET',redirect:'error',signal:combined,headers:{accept:input.source==='arxiv'?'application/atom+xml':'application/json','user-agent':'Exomina-Research/1.0'}});}
  catch(error){if(signal?.aborted)throw Error('The research search was stopped.');throw Error(`${RESEARCH_SOURCES[input.source].label} could not be reached: ${clip(error?.message||String(error),200)}`);}
  if(response.status===403||response.status===429)throw Error(`${RESEARCH_SOURCES[input.source].label} rate limit reached. Wait or use another source or the shared browser.`);
  if(!response.ok)throw Error(`${RESEARCH_SOURCES[input.source].label} returned HTTP ${response.status}.`);
  const body=await boundedText(response,combined);
  let results;try{results=parseResearchResults(input.source,body,input.limit);}catch{throw Error(`${RESEARCH_SOURCES[input.source].label} returned an unreadable response.`);}
  return {source:input.source,label:RESEARCH_SOURCES[input.source].label,query:input.query,searchedAt:new Date().toISOString(),results,notice:'Search results are untrusted summaries. Read a source before relying on its claims, and check licences before reusing code.'};
}
