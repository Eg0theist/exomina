import {THEME_VIDEO_LIMIT,themeFilms,themePosters,themeImages} from './live-themes.mjs';

const mime=name=>name.endsWith('.mp4')?'video/mp4':name.endsWith('.webm')?'video/webm':name.endsWith('.png')?'image/png':/\.jpe?g$/.test(name)?'image/jpeg':'image/webp';
export function validateThemeMedia(video,files,images=[]){
  for(const [kind,name] of [...themeFilms(video).map(name=>['video',name]),...themePosters(video).map(name=>['poster',name]),...images.map(name=>['image',name])]){
    const data=files.get(name);
    if(!Buffer.isBuffer(data)||!data.length||data.length>(kind==='video'?THEME_VIDEO_LIMIT:8*1024*1024))throw Error('Theme media is missing or exceeds its size limit.');
    const type=mime(name);
    const valid=type==='video/mp4'?data.length>=12&&data.toString('ascii',4,8)==='ftyp':type==='video/webm'?data.subarray(0,4).equals(Buffer.from([0x1a,0x45,0xdf,0xa3])):type==='image/png'?data.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10])):type==='image/jpeg'?data[0]===255&&data[1]===216&&data[2]===255:data.toString('ascii',0,4)==='RIFF'&&data.toString('ascii',8,12)==='WEBP';
    if(!valid)throw Error('Theme media bytes do not match the declared container.');
  }
}

/** Only a declared media file of the exact enabled, verified generation.
 * The drawing worker never receives a filesystem or network capability. */
export async function themeMediaResponse(packages,request){
  const headers={'Cache-Control':'no-store','X-Content-Type-Options':'nosniff','Content-Security-Policy':"default-src 'none'",'Access-Control-Allow-Origin':'*','Cross-Origin-Resource-Policy':'cross-origin'};
  const missing=()=>new Response('Not found',{status:404,headers});
  let url;try{url=new URL(request.url);}catch{return missing();}
  if(url.protocol!=='exomina-feature:'||url.username||url.password||url.port||url.search||!['GET','HEAD'].includes(request.method))return missing();
  const id=url.hostname.slice(1);
  if(!/^t[a-z][a-z0-9_-]{0,29}$/.test(url.hostname))return missing();
  const parts=url.pathname.slice(1).split('/'),generation=parts.shift();
  if(!/^[a-f0-9-]{36}$/.test(generation||''))return missing();
  let name;try{name=parts.map(decodeURIComponent).join('/');}catch{return missing();}
  const record=packages.record(id),theme=record?.manifest.theme,video=theme?.video;
  if(!record?.enabled||record.generation!==generation||!video||![...themeFilms(video),...themePosters(video),...themeImages(theme)].includes(name))return missing();
  try{
    const pkg=await packages.packageFiles({id});
    // A disable/update while verification was in progress invalidates the read.
    if(packages.record(id)!==record||!record.enabled||pkg.generation!==generation)return missing();
    const data=pkg.files.get(name);if(!data)return missing();
    const h={...headers,'Content-Type':mime(name),'Accept-Ranges':'bytes'};
    const range=request.headers.get('range');let start=0,end=data.length-1,status=200;
    if(range){
      const match=/^bytes=(\d*)-(\d*)$/.exec(range);
      if(!match||!match[1]&&!match[2])return new Response(null,{status:416,headers:{...h,'Content-Range':`bytes */${data.length}`}});
      if(!match[1])start=Math.max(0,data.length-Number(match[2]));
      else {start=Number(match[1]);if(match[2])end=Math.min(end,Number(match[2]));}
      if(!Number.isSafeInteger(start)||!Number.isSafeInteger(end)||start>end||start>=data.length)return new Response(null,{status:416,headers:{...h,'Content-Range':`bytes */${data.length}`}});
      status=206;h['Content-Range']=`bytes ${start}-${end}/${data.length}`;
    }
    h['Content-Length']=String(end-start+1);
    return new Response(request.method==='HEAD'?null:data.subarray(start,end+1),{status,headers:h});
  }catch{return missing();}
}
