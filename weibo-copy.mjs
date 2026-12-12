import './weibo-source.js';
import {appendCollection,validateCollection} from './toutiao-copy.mjs';
import {fetchCollectionMedia} from './toutiao-media.mjs';
const {site,page,media,imageKey}=globalThis.XAssistantWeiboSource;
export const validWeiboKey=id=>typeof id==='string'&&/^post:[1-9]\d{13,19}$/.test(id);
export const weiboRowId=post=>'weibo_ai_post_'+post.id;
export function weiboRowKey(row){
 const id=/^weibo_ai_post_([1-9]\d{13,19})$/.exec(row?.id||'')?.[1];
 return id?'post:'+id:row?.sourceUrls?.map(url=>page(url)?.key).find(Boolean)||null;
}
export function validateWeiboSource(raw){
 const post=page(raw?.url);
 if(!post||post.id!==raw.id||post.type!==raw.type||post.url!==raw.url||
    raw.title!==''||typeof raw.text!=='string'||raw.text.length>16000)
  throw Error('微博正文或帖子地址无效');
 return validateCollection(raw,post,media,'微博',{imageKey});
}
export function weiboSenderAllows(sender,key){
 return !!(Number.isInteger(sender?.tab?.id)&&(!Number.isInteger(sender.frameId)||sender.frameId===0)&&
  (!sender.documentLifecycle||sender.documentLifecycle==='active')&&site(sender.url)&&
  validWeiboKey(key)&&(!page(sender.url)||page(sender.url).key===key));
}
export const fetchWeiboMedia=(attachments,fetcher=fetch,decode=globalThis.createImageBitmap)=>
 fetchCollectionMedia(attachments,{media,platform:'微博',fetcher,decode});
export function appendWeiboRewrite(raw,post,rewritten,files,language,createdAt=new Date().toISOString()){
 return appendCollection(raw,post,rewritten,files,language,createdAt,{rowId:weiboRowId,rowKey:weiboRowKey,platform:'微博'});
}
