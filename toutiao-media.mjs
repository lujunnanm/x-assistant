import './toutiao-source.js';
import {POSTING_IMAGE_MAX_BYTES,POSTING_VIDEO_MAX_BYTES,validatePostingImage} from './posting-copy.mjs';
import {completeMp4} from './timeline-images.mjs';

const {media}=globalThis.XAssistantToutiaoSource;
const imageTypes=['image/jpeg','image/png','image/webp','image/gif'];

export async function fetchToutiaoMedia(attachments,fetcher=fetch,decode=globalThis.createImageBitmap){
 return fetchCollectionMedia(attachments,{media,platform:'头条',fetcher,decode});
}

export async function fetchCollectionMedia(attachments,{media,platform,fetcher=fetch,decode=globalThis.createImageBitmap,checkVideo=()=>true,checkImage=()=>true,decodeGif=false,strictLength=false}){
 const result=[];
 for(const [i,{kind,url,urls,duration}] of attachments.entries()){
  const video=kind==='video',limit=video?POSTING_VIDEO_MAX_BYTES:POSTING_IMAGE_MAX_BYTES;
  const signal=AbortSignal.timeout(video?90000:15000);
  let accepted=false;
  for(const candidate of urls??[url])try{
   const validated=media(candidate,kind);if(!validated)throw Error('bad URL');
   const response=await fetcher(validated,{credentials:'omit',redirect:'error',referrerPolicy:'no-referrer',signal});
   let type=response.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase();
   if(video&&type==='application/octet-stream')type='video/mp4';
   if(response.status!==200||response.redirected||response.headers.has('content-range')||
       !(video?type==='video/mp4':imageTypes.includes(type))||Number(response.headers.get('content-length'))>limit||!response.body){
    await response.body?.cancel().catch(()=>{});throw Error('invalid response');
   }
   const reader=response.body.getReader(),parts=[];let length=0;
   try{
    for(;;){
     const {done,value}=await reader.read();if(done)break;
     length+=value.byteLength;if(length>limit)throw Error('size limit');parts.push(value);
    }
   }finally{await reader.cancel().catch(()=>{});}
   const blob=new Blob(parts,{type}),bytes=new Uint8Array(await blob.arrayBuffer());
   const declared=response.headers.get('content-length');
   if(strictLength&&declared&&(!response.headers.get('content-encoding')||response.headers.get('content-encoding')==='identity')&&Number(declared)!==bytes.length)
    throw Error('incomplete response');
   if(video&&(!completeMp4(bytes)||!checkVideo(bytes,duration)))throw Error('incomplete MP4');
   if(!video&&!checkImage(bytes,type,validated))throw Error('incomplete image');
   if(!video&&(type!=='image/gif'||decodeGif)){
    const bitmap=await decode(blob);
    try{if(!bitmap.width||!bitmap.height)throw Error('invalid image');}finally{bitmap.close();}
   }
   let binary='';
   for(let j=0;j<bytes.length;j+=32768)binary+=String.fromCharCode(...bytes.subarray(j,j+32768));
   result.push(validatePostingImage('data:'+type+';base64,'+btoa(binary)));
   accepted=true;break;
  }catch{if(signal.aborted)break;}
  if(!accepted)throw Error(video?platform+'视频读取失败：MP4 不可下载、不完整或超过 20 MB。可尝试切换较低清晰度后重试':'第 '+(i+1)+' 张'+platform+'图片读取失败（图片不可用或超过 5 MB），未加入文案库');
 }
 return result;
}
