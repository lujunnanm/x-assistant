// Shared by the isolated content script and the service worker.
(()=>{
 const page=value=>{
  let url;try{url=new URL(value);}catch{return null;}
  const match=url.origin==='https://www.toutiao.com'&&!url.username&&!url.password&&url.pathname.match(/^\/(article|w|video)\/([1-9]\d{0,29})\/?$/);
  if(!match)return null;
  const [,type,id]=match;
  return {type,id,key:type+':'+id,url:url.origin+'/'+type+'/'+id+'/'};
 };
 const same=(a,b)=>!!a&&!!b&&a.key===b.key;
 const media=(value,kind,base)=>{
  if(typeof value!=='string'||!value||value.length>4096)return null;
  let url;try{url=new URL(value,base);}catch{return null;}
  if(url.protocol!=='https:'||url.port||url.username||url.password||url.hash||url.href.length>4096)return null;
  if(kind==='image'&&/^[a-z0-9-]+\.toutiaoimg\.com$/.test(url.hostname)&&(/^\/tos-/.test(url.pathname)||/\.(?:jpe?g|png|webp|gif)$/i.test(url.pathname))&&!/^\/(?:user-avatar|img\/user-avatar)\//.test(url.pathname))return url.href;
  if(kind==='video'&&/^[a-z0-9-]+\.toutiaovod\.com$/.test(url.hostname)&&(/\/video\/tos\//.test(url.pathname)||/\.mp4$/i.test(url.pathname))){
   const hint=url.searchParams.get('mime_type');if(hint&&hint!=='video_mp4'&&hint!=='video/mp4')return null;
   return url.href;
  }
  return null;
 };
 globalThis.XAssistantToutiaoSource=Object.freeze({page,same,media});
})();
