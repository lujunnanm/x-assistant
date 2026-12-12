// Shared by the isolated Weibo collector and the service worker.
(()=>{
 const hosts=['weibo.com','www.weibo.com'], alphabet='0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ';
 const numeric=/^[1-9]\d{13,19}$/;
 function url(value,base){
  let u;try{u=new URL(value,base);}catch{return null;}
  return u.protocol==='https:'&&!u.username&&!u.password&&!u.port?u:null;
 }
 function mid(code){
  if(numeric.test(code))return code;
  if(!/^[1-9A-Za-z][0-9A-Za-z]{7,11}$/.test(code))return null;
  // Weibo short IDs encode seven decimal digits per block of up to four base62 characters.
  const chunks=[];
  for(let end=code.length;end>0;end-=4){
   const block=code.slice(Math.max(0,end-4),end);
   let n=0;for(const c of block)n=n*62+alphabet.indexOf(c);
   if(n>9_999_999)return null;
   chunks.unshift(String(n));
  }
  const id=chunks[0]+chunks.slice(1).map(n=>n.padStart(7,'0')).join('');
  return numeric.test(id)?id:null;
 }
 const site=value=>hosts.includes(url(value)?.hostname);
 function page(value){
  if(!site(value))return null;
  const u=url(value);
  const match=/^\/(?:[1-9]\d{5,19}\/|(?:[0-9]+\/)?detail\/|status\/)([A-Za-z0-9]{5,20})\/?$/.exec(u.pathname);
  const id=match&&mid(match[1]);if(!id)return null;
  return {id,key:'post:'+id,type:'post',url:'https://weibo.com'+u.pathname.replace(/\/$/,'')};
 }
 function media(value,kind,base){
  if(typeof value!=='string'||!value||value.length>4096)return null;
  const u=url(value,base);
  if(!u||u.hash)return null;
  // Native picture components may play animated images as a compact MP4.
  if(kind==='video')return u.hostname==='g.us.sinaimg.cn'&&/^\/o[0-9]\/[a-z0-9_-]{8,180}\.mp4$/i.test(u.pathname)?u.href:null;
  if(kind!=='image'||value.length>2048||!(/^(?:wx|ww|ws)[1-4]\.sinaimg\.cn$/).test(u.hostname)||
     !(/^\/[a-z0-9_-]+\/[a-z0-9_-]+\.(?:jpe?g|png|webp|gif)$/i).test(u.pathname))return null;
  return u.href;
 }
 const imageKey=u=>u.pathname.split('/').at(-1).toLowerCase();
 globalThis.XAssistantWeiboSource=Object.freeze({page,site,media,imageKey});
})();
