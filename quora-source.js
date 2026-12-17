// Stable visible Quora permalinks, shared by the collector and background.
(()=>{
 const languageHosts=new Set(['www','en','es','fr','de','it','pt','ja','hi','id','ar','bn','mr','ta','te','nl','sv','da','fi','no','pl','he','tr','ml','gu','kn','zh']);
 const blockedHosts=new Set(['help','business','company','engineering','ads','privacy','support','status','developers','blog','email','careers','cdn']);
 const feedTabs=new Set(['answers','posts','questions','followers','following','spaces','shares','edits','activity','contributions','contributors','about','log','stats','profile','highlights']);
 const routes=new Set(['answer','about','account','admin','bookmarks','business','careers','community','following','feed','login','logout','messages','notifications','onboarding','people','policies','privacy','profile','q','search','settings','sign-up','spaces','topic','unanswered','write','www']);
 const answerParts=new Set(['answer','respuesta','antwort','réponse','risposta','resposta','回答','उत्तर','jawaban']);
 const photoHosts=new Set(['qph.cf2.quoracdn.net','qph.fs.quoracdn.net','qph.quoracdn.net']);
 const gifHosts=new Set(['gph.cf2.quoracdn.net','gph.fs.quoracdn.net','gph.quoracdn.net']);
 function safe(value,base){
  if(typeof value!=='string'||!value||value.length>2048)return null;
  try{const u=new URL(value,base);return u.protocol==='https:'&&!u.username&&!u.password&&!u.port?u:null;}catch{return null;}
 }
 function host(value){
  const u=safe(value);if(!u)return null;
  if(u.hostname==='quora.com'||u.hostname==='m.quora.com')return {u,main:true,name:'www.quora.com'};
  const prefix=/^([a-z0-9-]+)\.quora\.com$/.exec(u.hostname)?.[1];
  return prefix&&!blockedHosts.has(prefix)?{u,main:languageHosts.has(prefix),name:u.hostname}:null;
 }
 function page(value,base){
  const info=host(safe(value,base)?.href);
  if(!info)return null;
  let pieces;
  try{pieces=info.u.pathname.replace(/\/+$/,'').slice(1).split('/').map(decodeURIComponent);}catch{return null;}
  if(pieces.some(p=>!p||p==='.'||p==='..'||p.length>500||!/^[\p{L}\p{M}\p{N}_.~'-]+$/u.test(p)))return null;
  const [first,second]=pieces,kind=first.toLowerCase(),open=!routes.has(kind);
  let type,question=null;
  if(open&&pieces.length===3&&answerParts.has(second.toLowerCase())){
   type='answer';question='https://'+info.name+'/'+encodeURIComponent(first);
  }else if(pieces.length===3&&(kind==='q'||kind==='profile')&&!routes.has(pieces[2].toLowerCase())&&!feedTabs.has(pieces[2].toLowerCase())){
   type='post';
  }else if(open&&pieces.length===1&&(info.main||!feedTabs.has(kind))){
   type=info.main?'question':'post';
  }else return null;
  const url='https://'+info.name+'/'+pieces.map(encodeURIComponent).join('/');
  const key=type+':'+url.toLowerCase();
  return {type,url,key,question};
 }
 const site=value=>!!host(value);
 const validKey=key=>typeof key==='string'&&key.length<=1600&&page(key.slice(key.indexOf(':')+1))?.key===key;
 function contextAllows(current,key){
  if(!site(current)||!validKey(key))return false;
  const source=page(key.slice(key.indexOf(':')+1)),here=page(current);
  if(!here)return true; // Home, Following, profile, topic, search and Space feed.
  if(here.key===key)return true;
  if(here.type==='post')return false;
  const family=ref=>(ref.type==='question'?ref.url:ref.question)?.toLowerCase();
  return !!family(here)&&family(here)===family(source);
 }
 const imageKey=u=>u.pathname.match(/^\/main-qimg-([0-9a-f]{16,80})/i)?.[1].toLowerCase()??u.pathname;
 function media(value,kind,base){
  const u=safe(value,base);
  if(!u||u.hash)return null;
  if(kind==='video'){
   const cdn=u.hostname==='quoracdn.net'||u.hostname.endsWith('.quoracdn.net');
   const file=/^\/(?:[\w.-]+\/){0,9}[\w.-]+\.mp4$/i.test(u.pathname)||
     /^\/main-qvideo-[a-f0-9]{16,80}(?:-[a-z0-9_-]{1,25})?$/i.test(u.pathname)||
     photoHosts.has(u.hostname)&&/^\/main-qimg-[a-f0-9]{16,80}(?:-[a-z0-9_-]{1,25})?$/i.test(u.pathname);
   return cdn&&file?u.href:null;
  }
  const filename=/^\/main-qimg-[0-9a-f]{16,80}(?:-[a-z0-9_-]{1,25})?(?:\.(?:jpe?g|png|webp|gif))?$/i;
  return kind==='image'&&(photoHosts.has(u.hostname)||gifHosts.has(u.hostname))&&filename.test(u.pathname)?u.href:null;
 }
 globalThis.XAssistantQuoraSource=Object.freeze({page,site,validKey,contextAllows,media,imageKey});
})();
