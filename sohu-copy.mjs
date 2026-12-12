import './sohu-source.js';
import {appendCollection,validateCollection} from './toutiao-copy.mjs';
import {fetchCollectionMedia} from './toutiao-media.mjs';

const {page,media}=globalThis.XAssistantSohuSource;
export const sohuPage=page;
export const validSohuKey=value=>typeof value==='string'&&/^(?:article:[1-9]\d{0,24}_[1-9]\d{0,24}|video:[1-9]\d{0,24})$/.test(value);
export const sohuRowId=post=>'sohu_ai_'+post.type+'_'+post.id;
export function sohuRowKey(row){
 const match=row?.id?.match(/^sohu_ai_(article|video)_(.+)$/);
 if(match&&validSohuKey(match[1]+':'+match[2]))return match[1]+':'+match[2];
 return row?.sourceUrls?.map(url=>page(url)?.key).find(Boolean)||null;
}
export function validateSohuSource(raw){
 const post=page(raw?.url);
 if(!post||post.id!==raw.id||post.type!==raw.type||post.url!==raw.url)throw Error('搜狐内容地址或身份无效');
 return validateCollection(raw,post,media,'搜狐',{videoCandidates:true});
}
export function appendSohuRewrite(raw,post,rewritten,files,language,createdAt=new Date().toISOString()){
 return appendCollection(raw,post,rewritten,files,language,createdAt,{rowId:sohuRowId,rowKey:sohuRowKey,platform:'搜狐'});
}

// Compare the public MP4 movie header's duration to the active player; never accept
// an init-only segment, an unrelated resource of different length, or an ad URL.
export function sohuMovieDuration(bytes){
 const view=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
 function find(type,start,end){
  for(let i=start;i+8<=end;){
   const size=view.getUint32(i),next=size===0?end:i+size;
   if(next<i+8||next>end)return null;
   if(String.fromCharCode(...bytes.subarray(i+4,i+8))===type)return [i+8,next];
   i=next;
  }
  return null;
 }
 const moov=find('moov',0,bytes.byteLength);
 const mvhd=moov&&find('mvhd',...moov);if(!mvhd||mvhd[1]<=mvhd[0])return null;
 const [offset,end]=mvhd,version=view.getUint8(offset);
 if(version===0&&end>=offset+20){
  const scale=view.getUint32(offset+12),ticks=view.getUint32(offset+16);
  return scale&&ticks!==0xffffffff?ticks/scale:null;
 }
 if(version===1&&end>=offset+32){
  const scale=view.getUint32(offset+20),ticks=view.getBigUint64(offset+24);
  return scale&&ticks<=BigInt(Number.MAX_SAFE_INTEGER)?Number(ticks)/scale:null;
 }
 return null;
}
export const fetchSohuMedia=(attachments,fetcher=fetch,decode=globalThis.createImageBitmap)=>fetchCollectionMedia(attachments,{
 media,platform:'搜狐',fetcher,decode,
 checkVideo:(bytes,duration)=>duration===undefined||Math.abs((sohuMovieDuration(bytes)??Infinity)-duration)<=0.5,
});
