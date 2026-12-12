// Workbench-only lock. No standard extension action depends on this access state.
const KEY='dsWbLocalDevAccessV2',SESSION_MS=30*60000,LIMIT=5,BLOCK_MS=60000;
const bytes=value=>Uint8Array.from(atob(value),c=>c.charCodeAt(0));
const equal=(a,b)=>{let diff=a.length^b.length;for(let i=0;i<a.length;i++)diff|=a[i]^(b[i]??0);return diff===0;};
const fail=(code,message)=>Object.assign(Error(message),{code});

export async function passwordMatches(value,verifier,subtle=crypto.subtle){
 if(typeof value!=='string'||value.length<15||value.length>256||!verifier||
   !Number.isInteger(verifier.iterations)||verifier.iterations<100000||verifier.iterations>2000000)return false;
 const salt=bytes(verifier.salt),expected=bytes(verifier.digest);
 if(salt.length<16||expected.length!==32)return false;
 const key=await subtle.importKey('raw',new TextEncoder().encode(value),'PBKDF2',false,['deriveBits']);
 const actual=new Uint8Array(await subtle.deriveBits({name:'PBKDF2',hash:'SHA-256',salt,iterations:verifier.iterations},key,256));
 return equal(expected,actual);
}

export function createDeveloperAccess({storage,verifier,now=Date.now,checkPassword=passwordMatches,authorize=async()=>{}}){
 let queue=Promise.resolve();
 const serialized=fn=>{const run=queue.then(fn);queue=run.catch(()=>{});return run;};
 const key=s=>Number.isInteger(s?.tab?.id)&&typeof s.documentId==='string'&&s.documentId?String(s.tab.id)+'/'+s.documentId:null;
 const get=async()=>{
  const value=(await storage.get(KEY))[KEY]||{},time=now();
  const sessions=Object.fromEntries(Object.entries(value.sessions||{}).filter(([,expires])=>Number.isFinite(expires)&&expires>time));
  return {sessions,failed:Number(value.failed)||0,blockedUntil:Number(value.blockedUntil)||0};
 };
 const set=state=>storage.set({[KEY]:state});
 const status=sender=>serialized(async()=>{
  const k=key(sender),s=await get(),expiresAt=k?s.sessions[k]||0:0;
  return {unlocked:!!expiresAt,expiresAt,retryAt:s.blockedUntil>now()?s.blockedUntil:0};
 });
 const unlock=(sender,password)=>serialized(async()=>{
  const k=key(sender);if(!k)throw fail('WORKBENCH_ORIGIN','仅可从开发者工作台页面解锁');
  const state=await get(),time=now();
  if(state.blockedUntil>time)throw fail('WORKBENCH_THROTTLED','尝试次数过多，请等一分钟再试');
  if(state.blockedUntil){state.blockedUntil=0;state.failed=0;}
  if(!await checkPassword(password,verifier)){
   state.failed++;if(state.failed>=LIMIT)state.blockedUntil=now()+BLOCK_MS;
   await set(state);
   throw fail('WORKBENCH_PASSWORD','工作台密码不正确');
  }
  await authorize();
  const expiresAt=now()+SESSION_MS;
  state.failed=0;state.blockedUntil=0;state.sessions[k]=expiresAt;
  await set(state);
  return {unlocked:true,expiresAt,retryAt:0};
 });
 const lock=sender=>serialized(async()=>{
  const k=key(sender),state=await get();if(k)delete state.sessions[k];await set(state);
  return {unlocked:false,expiresAt:0};
 });
 const removeTab=id=>serialized(async()=>{
  const state=await get(),rows=Object.keys(state.sessions).filter(k=>k.startsWith(String(id)+'/'));
  if(!rows.length)return false;
  rows.forEach(k=>delete state.sessions[k]);await set(state);return true;
 });
 const any=()=>serialized(async()=>Object.keys((await get()).sessions).length>0);
 return {status,unlock,lock,removeTab,any};
}
