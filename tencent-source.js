// Shared allowlist for Tencent News and the background collector.
(()=>{
 const validId=id=>typeof id==='string'&&/^\d{8}[A-Z0-9]{8}$/.test(id);
 function page(value){
  let u;try{u=new URL(value);}catch{return null;}
  if(u.protocol!=='https:'||u.port||u.username||u.password||!['news.qq.com','new.qq.com'].includes(u.hostname))return null;
  const path=/^\/rain\/a\/([a-z0-9]+)\/?$/i.exec(u.pathname);
  const legacy=/^\/omn\/(\d{8})\/([a-z0-9]+)\.html$/i.exec(u.pathname);
  const id=(path?.[1]||legacy?.[2]||'').toUpperCase();
  if(!validId(id)||legacy&&!id.startsWith(legacy[1]))return null;
  return {id,type:'article',key:'article:'+id,url:'https://news.qq.com/rain/a/'+id};
 }
 function listPage(value){
  let u;try{u=new URL(value);}catch{return false;}
  if(u.protocol!=='https:'||u.port||u.username||u.password)return false;
  return u.hostname==='www.qq.com'&&u.pathname==='/'||
   u.hostname==='news.qq.com'&&!/^\/(?:rain|omn)\//i.test(u.pathname);
 }
 function media(value,kind,base){
  if(kind!=='image'||typeof value!=='string'||!value||value.length>4096)return null;
  let u;try{u=new URL(value,base);}catch{return null;}
  if(u.hostname!=='inews.gtimg.com'||u.username||u.password||u.port||u.hash)return null;
  if(u.protocol==='http:'&&base)u.protocol='https:';
  if(u.protocol!=='https:'||!/^\/(?:news_bt|newsapp_bt)\/(?:[\w-]+\/){1,3}\d{1,6}$/.test(u.pathname))return null;
  for(const [k,v] of u.searchParams){
   if(!/^(?:t|tp|type|format|quality|width|height|w|h|s|imageView2|wx_fmt|from)$/i.test(k)||!/^[\w.-]{1,64}$/.test(v))return null;
  }
  return u.href;
 }
 const imageKey=u=>u.pathname.replace(/\/\d+$/,'');
 globalThis.XAssistantTencentSource=Object.freeze({page,validId,media,imageKey,listPage});
})();
