// Shared by the isolated collector and the service worker.
(()=>{
 const idPattern='[A-Z0-9]{16}';
 // 6.5: 除网易号 /dy/article/ 外，也认 www.163.com 各频道文章（/news/ /tech/ /ent/ /money/ /sports/ 等 + /article/）。
 const dy=new RegExp('^/(?:dy|[a-z]{2,12})/article/('+idPattern+')\\.html$','i');
 const news=new RegExp('^/(?:[0-9]{2}/[0-9]{4}/[0-9]{2}/|article/)('+idPattern+')\\.html$','i');
 const page=value=>{
  let u;try{u=new URL(value);}catch{return null;}
  if(u.protocol!=='https:'||u.username||u.password||u.port)return null;
  const hosts=['www.163.com','news.163.com'];
  if(!hosts.includes(u.hostname))return null;
  const parts=dy.exec(u.pathname)||(u.hostname==='news.163.com'?news.exec(u.pathname):null);
  if(!parts)return null;
  const id=parts[1].toUpperCase();
  return {id,type:'article',key:'article:'+id,url:u.origin+u.pathname};
 };
 const cdn=u=>['dingyue.ws.126.net','cms-bucket.ws.126.net','img1.126.net','img2.126.net','img3.126.net'].includes(u.hostname)&&
  /\.(?:jpe?g|png|webp|gif)(?:$|[!@])/i.test(u.pathname)&&!u.username&&!u.password&&!u.port&&!u.hash;
 const media=(value,kind,base)=>{
  if(kind!=='image'||typeof value!=='string'||!value||value.length>4096)return null;
  let u;try{u=new URL(value,base);}catch{return null;}
  if(u.protocol!=='https:'||u.port||u.username||u.password||u.hash)return null;
  if(cdn(u))return u.href;
  if(u.hostname==='nimg.ws.126.net'&&u.pathname==='/'&&u.searchParams.getAll('url').length===1){
   if([...u.searchParams.keys()].some(k=>!['url','thumbnail','quality','type'].includes(k)))return null;
   let original;try{original=new URL(u.searchParams.get('url'));}catch{return null;}
   if(['http:','https:'].includes(original.protocol)&&cdn(original))return u.href;
  }
  return null;
 };
 globalThis.XAssistantNeteaseSource=Object.freeze({page,media});
})();
