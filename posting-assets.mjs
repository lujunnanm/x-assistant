// Local binary attachments live in IndexedDB. The existing library key remains
// a small, atomic index, so no panel message or storage change carries all media.
import {mapPostingMedia,postingAssetInfo,postingImages,postingMediaType,validatePostingImage} from './posting-copy.mjs';

const STORE='media';
let opening;
function database(){
 if(!opening)opening=new Promise((resolve,reject)=>{
  const req=indexedDB.open('dengshen-posting-assets',1);
  req.onupgradeneeded=()=>req.result.createObjectStore(STORE);
  req.onerror=()=>reject(req.error);
  req.onsuccess=()=>{
   const db=req.result;
   db.onversionchange=()=>{db.close();opening=null;};
   resolve(db);
  };
 }).catch(error=>{opening=null;throw error;});
 return opening;
}
async function transaction(mode,run){
 const tx=(await database()).transaction(STORE,mode);
 return new Promise((resolve,reject)=>{
  let req;
  tx.oncomplete=()=>resolve(req?.result);
  tx.onabort=()=>reject(tx.error||Error('文案附件存储失败'));
  try{req=run(tx.objectStore(STORE));}catch(error){tx.abort();reject(error);}
 });
}
async function makeRecord(value){
 validatePostingImage(value);
 const type=postingMediaType(value),base64=value.slice(value.indexOf(',')+1);
 let bytes;
 if(typeof Uint8Array.fromBase64==='function')bytes=Uint8Array.fromBase64(base64);
 else{
  const data=atob(base64);bytes=new Uint8Array(data.length);
  for(let i=0;i<data.length;i++)bytes[i]=data.charCodeAt(i);
 }
 const hash=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),x=>x.toString(16).padStart(2,'0')).join('');
 return {ref:'posting-assets/'+type.split('/')[1]+'/'+bytes.length+'/'+hash,blob:new Blob([bytes],{type})};
}
export async function preparePostingAssets(rows,prepared=new Map()){
 for(const row of rows)for(const value of postingImages(row)){
  if(value.startsWith('data:')&&!prepared.has(value))prepared.set(value,await makeRecord(value));
 }
 return prepared;
}
export const postingAssetKeys=rows=>new Set(rows.flatMap(postingImages).filter(postingAssetInfo));
export const storedPostingRow=(row,prepared)=>mapPostingMedia(row,value=>prepared.get(value)?.ref||value);
export async function storePostingAssets(records){
 if(records.length)await transaction('readwrite',store=>{for(const {ref,blob} of records)store.put(blob,ref);});
}
export async function removePostingAssets(keys){
 if(keys.length)await transaction('readwrite',store=>{for(const key of keys)store.delete(key);});
}
export async function prunePostingAssets(rows){
 const keys=postingAssetKeys(rows),known=await transaction('readonly',store=>store.getAllKeys());
 await removePostingAssets(known.filter(key=>!keys.has(key)));
}
export async function readPostingAsset(value){
 const info=postingAssetInfo(value);
 if(!info)throw Error('文案附件索引无效');
 const blob=await transaction('readonly',store=>store.get(value));
 if(!(blob instanceof Blob)||blob.size!==info.size||blob.type!==info.type)throw Error('文案附件缺失或无法读取，请重新采集');
 return blob;
}
export async function postingAssetDataUrl(value){
 const blob=await readPostingAsset(value),bytes=new Uint8Array(await blob.arrayBuffer());
 if(typeof bytes.toBase64==='function')return 'data:'+blob.type+';base64,'+bytes.toBase64();
 let data='';
 for(let i=0;i<bytes.length;i+=32768)data+=String.fromCharCode(...bytes.subarray(i,i+32768));
 return 'data:'+blob.type+';base64,'+btoa(data);
}
export async function hydratePostingRow(row){
 const values=[];
 for(const value of postingImages(row))values.push(postingAssetInfo(value)?await postingAssetDataUrl(value):value);
 return mapPostingMedia(row,(_,i)=>values[i??0]);
}
