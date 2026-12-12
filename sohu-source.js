(()=>{
 const numeric='[1-9]\\d{0,24}';
 const date=new RegExp('^/\\d{8}/n('+numeric+')\\.shtml$');
 const playlist=new RegExp('^/(?:pl|us)/'+numeric+'/('+numeric+')\\.shtml$');
 const videoId=path=>date.exec(path)?.[1]||playlist.exec(path)?.[1];
 const page=value=>{
  let url;try{url=new URL(value);}catch{return null;}
  if(url.username||url.password||url.port||url.protocol!=='https:')return null;
  const type=url.hostname==='www.sohu.com'?'article':url.hostname==='tv.sohu.com'?'video':null;
  const path=url.pathname.replace(/\/$/,'');
  let id;
  if(type==='article')id=path.match(new RegExp('^/a/('+numeric+'_'+numeric+')$'))?.[1];
  if(type==='video'){
   id=videoId(path);
   const encoded=path.match(/^\/v\/([A-Za-z0-9+/_-]{12,100}(?:={0,2}|(?:%3D){1,2}))\.html$/i)?.[1];
   if(encoded)try{id=videoId('/'+atob(decodeURIComponent(encoded)));}catch{return null;}
  }
  return id?{id,type,key:type+':'+id,url:url.origin+path}:null;
 };
 const canonicalKey=(value,type)=>{
  if(typeof value!=='string'||!value)return null;
  let url;try{url=new URL(/^https?:\/\//i.test(value)?value:'https://'+value);}catch{return null;}
  if(url.protocol==='http:')url.protocol='https:';
  if(type==='video'&&url.origin==='https://my.tv.sohu.com'){
   const id=playlist.exec(url.pathname)?.[1];
   return id?'video:'+id:null;
  }
  return page(url.href)?.key||null;
 };
 const media=(value,kind,base)=>{
  if(typeof value!=='string'||!value||value.length>4096)return null;
  let u;try{u=new URL(value,base);}catch{return null;}
  if(u.protocol!=='https:'||u.port||u.username||u.password||u.hash||u.href.length>4096)return null;
  if(kind==='image'&&/^[qp][0-9]\.itc\.cn$/.test(u.hostname)&&/\.(?:jpe?g|png|webp|gif)(?:$|!)/i.test(u.pathname))return u.href;
  if(kind==='video'&&/^[a-z0-9-]+\.vod\.tv\.itc\.cn$/.test(u.hostname)&&/^\/sohu\/v2\/[A-Za-z0-9_-]{10,250}\.mp4$/.test(u.pathname))return u.href;
  return null;
 };
 globalThis.XAssistantSohuSource=Object.freeze({page,canonicalKey,media});
})();
