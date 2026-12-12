import './netease-source.js';
import {appendCollection,validateCollection} from './toutiao-copy.mjs';
import {fetchCollectionMedia} from './toutiao-media.mjs';
const {page,media}=globalThis.XAssistantNeteaseSource;
export const neteasePage=page;
export const validNeteaseKey=value=>typeof value==='string'&&/^article:[A-Z0-9]{16}$/.test(value);
export const neteaseRowId=post=>'netease_ai_article_'+post.id;
export function neteaseRowKey(row){
 const match=row?.id?.match(/^netease_ai_article_([A-Z0-9]{16})$/);
 return match?'article:'+match[1]:row?.sourceUrls?.map(url=>page(url)?.key).find(Boolean)||null;
}
export function validateNeteaseSource(raw){
 const post=page(raw?.url);
 if(!post||post.id!==raw.id||post.type!==raw.type||post.url!==raw.url)throw Error('网易内容地址或身份无效');
 return validateCollection(raw,post,media,'网易',{imageKey:u=>u.hostname==='nimg.ws.126.net'?new URL(u.searchParams.get('url')).pathname:u.pathname});
}
export const fetchNeteaseMedia=(attachments,fetcher=fetch,decode=globalThis.createImageBitmap)=>
 fetchCollectionMedia(attachments,{media,platform:'网易',fetcher,decode});
export function appendNeteaseRewrite(raw,post,rewritten,files,language,createdAt=new Date().toISOString()){
 return appendCollection(raw,post,rewritten,files,language,createdAt,{rowId:neteaseRowId,rowKey:neteaseRowKey,platform:'网易'});
}
