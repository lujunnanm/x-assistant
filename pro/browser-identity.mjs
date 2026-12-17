// Browser-only identity; no hardware data or native messaging.
export const toBase64url=bytes=>btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'');
const failure=()=>Object.assign(new Error('BROWSER_IDENTITY'),{code:'BROWSER_IDENTITY'});
const cryptoOptions={name:'ECDSA',namedCurve:'P-256'};
let identityPromise;
function open(){
 return new Promise((resolve,reject)=>{
  const req=indexedDB.open('dengshen-browser-release-identity',1);
  req.onupgradeneeded=()=>req.result.createObjectStore('identity');
  req.onblocked=req.onerror=()=>reject(failure());
  req.onsuccess=()=>resolve(req.result);
 });
}
function record(db,candidate){
 return new Promise((resolve,reject)=>{
  const tx=db.transaction('identity',candidate?'readwrite':'readonly');
  const store=tx.objectStore('identity'), get=store.get('p256-install-v1');
  let result;
  get.onsuccess=()=>{
   result=get.result;
   if(result===undefined&&candidate){result=candidate;store.add(candidate,'p256-install-v1');}
  };
  tx.oncomplete=()=>resolve(result);
  tx.onabort=tx.onerror=()=>reject(failure());
 });
}
function validate(r){
 if(typeof r?.installId!=='string'||!(/^[a-f0-9-]{36}$/i).test(r.installId)||
    typeof r.publicKey!=='string'||!(/^[A-Za-z0-9_-]{122}$/).test(r.publicKey)||
    r.privateKey?.type!=='private'||r.privateKey.extractable!==false||
    r.privateKey.algorithm?.name!=='ECDSA'||r.privateKey.algorithm.namedCurve!=='P-256'||!r.privateKey.usages.includes('sign'))throw failure();
 return r;
}
async function readOrCreate(){
 const db=await open();
 try{
  const current=await record(db);
  if(current!==undefined)return validate(current);
  const pair=await crypto.subtle.generateKey(cryptoOptions,false,['sign','verify']);
  const publicKey=toBase64url(await crypto.subtle.exportKey('spki',pair.publicKey));
  return validate(await record(db,{publicKey,privateKey:pair.privateKey,installId:crypto.randomUUID()}));
 }finally{db.close();}
}
export function browserIdentity(){
 return identityPromise??=readOrCreate().catch(()=>{identityPromise=undefined;throw failure();});
}
// Customer support looks up the existing installation, never a newly generated
// identifier. Do not return the key pair or any proof of membership to the UI.
export async function supportInstallId(){
 const db=await open();
 try{
  const current=await record(db);
  return current?validate(current).installId:null;
 }finally{db.close();}
}
export async function signChallenge(privateKey,challenge){
 try{
  const sig=await crypto.subtle.sign({name:'ECDSA',hash:'SHA-256'},privateKey,new TextEncoder().encode(challenge));
  if(sig.byteLength!==64)throw failure();
  return toBase64url(sig);
 }catch{throw failure();}
}
