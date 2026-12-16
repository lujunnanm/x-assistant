import './tencent-source.js';
import {appendCollection,validateCollection} from './toutiao-copy.mjs';
import {fetchCollectionMedia} from './toutiao-media.mjs';

const {page,media,imageKey,validId}=globalThis.XAssistantTencentSource;
export const tencentPage=page;
export const validTencentKey=value=>typeof value==='string'&&value.startsWith('article:')&&validId(value.slice(8));
const rowPrefix='tencent_ai_article_';
export const tencentRowId=post=>rowPrefix+post.id;
export function tencentRowKey(row){
 const id=row?.id?.startsWith(rowPrefix)&&row.id.slice(rowPrefix.length);
 if(id&&validId(id))return 'article:'+id;
 return row?.sourceUrls?.map(url=>page(url)?.key).find(Boolean)||null;
}

export function validateTencentSource(raw){
 const post=page(raw?.url);
 if(!post||post.id!==raw.id||post.type!==raw.type||post.url!==raw.url||raw.key!==undefined&&raw.key!==post.key)
  throw Error('腾讯新闻内容地址或身份无效');
 if(typeof raw.text!=='string'||!raw.text.trim())throw Error('腾讯新闻正文为空，未加入文案库');
 return validateCollection(raw,post,media,'腾讯新闻',{imageKey});
}
export const fetchTencentMedia=(attachments,fetcher=fetch,decode=globalThis.createImageBitmap)=>
 fetchCollectionMedia(attachments,{media,platform:'腾讯新闻',fetcher,decode,decodeGif:true,strictLength:true});
export function appendTencentRewrite(raw,post,rewritten,files,language,createdAt=new Date().toISOString()){
 return appendCollection(raw,post,rewritten,files,language,createdAt,{rowId:tencentRowId,rowKey:tencentRowKey,platform:'腾讯新闻'});
}
