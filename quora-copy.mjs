import './quora-source.js';
import {appendCollection,validateCollection} from './toutiao-copy.mjs';
import {fetchCollectionMedia} from './toutiao-media.mjs';

const {page,media,imageKey,contextAllows}=globalThis.XAssistantQuoraSource;
export const validQuoraKey=globalThis.XAssistantQuoraSource.validKey;
export const quoraRowId=post=>'quora_ai_'+post.id;
export const quoraRowKey=row=>row?.sourceUrls?.map(url=>page(url)?.key).find(Boolean)||null;

export async function validateQuoraSource(raw){
 const post=page(raw?.url);
 if(!post||post.type!==raw.type||post.url!==raw.url||raw.key!==post.key||!Array.isArray(raw.attachments))throw Error('Quora 内容或链接不一致，未入库');
 if(typeof raw.title!=='string'||typeof raw.text!=='string'||raw.text.length>55000||
   (post.type==='answer'&&(!raw.title.trim()||!raw.text.trim()&&!raw.attachments.length))||
   (post.type==='question'&&!raw.title.trim()))throw Error('未读到完整的 Quora 问题或回答');
 const id=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(post.key))).slice(0,18),
  b=>b.toString(16).padStart(2,'0')).join('');
 return validateCollection(raw,{...post,id},media,'Quora',{imageKey,mixed:true});
}
export function quoraSenderAllows(sender,key){
 return !!(Number.isInteger(sender?.tab?.id)&&(!Number.isInteger(sender.frameId)||sender.frameId===0)&&
  (!sender.documentLifecycle||sender.documentLifecycle==='active')&&contextAllows(sender.url,key));
}
export const fetchQuoraMedia=(attachments,fetcher=fetch,decode=globalThis.createImageBitmap)=>
 fetchCollectionMedia(attachments,{media,platform:'Quora',fetcher,decode,decodeGif:true,strictLength:true,
  checkImage:(bytes,type,url)=>(!/\.gif$/i.test(new URL(url).pathname)||type==='image/gif')&&
   (type!=='image/gif'||bytes.length>=14&&bytes.at(-1)===0x3b)});
export function appendQuoraRewrite(raw,post,rewritten,files,language,createdAt=new Date().toISOString()){
 return appendCollection(raw,post,rewritten,files,language,createdAt,{rowId:quoraRowId,rowKey:quoraRowKey,platform:'Quora',mixed:true});
}
