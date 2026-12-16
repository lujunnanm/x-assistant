// 「+」收集：各平台页面上的内容 → 发帖文案库草稿。
// 每个来源同时只生成一次；写库串行且幂等。平台之间的差异都集中在下面的 PLATFORMS 表里。
import {translationLanguage,COPY_LANGUAGE_KEY} from '../copy-translation.mjs';
import {validateZhihuSource,zhihuSourceKey,normalizeZhihuSourceKey,zhihuRewriteRowId,zhihuRewriteSourceKey,appendZhihuRewrite} from '../zhihu-copy.mjs';
import {fetchZhihuImages} from '../zhihu-images.mjs';
import {validateToutiaoSource,validToutiaoKey,toutiaoRowId,toutiaoRowKey,appendToutiaoRewrite,toutiaoRewriteText} from '../toutiao-copy.mjs';
import {fetchToutiaoMedia} from '../toutiao-media.mjs';
import {sohuPage,validateSohuSource,validSohuKey,sohuRowId,sohuRowKey,appendSohuRewrite,fetchSohuMedia} from '../sohu-copy.mjs';
import {neteasePage,validateNeteaseSource,validNeteaseKey,neteaseRowId,neteaseRowKey,appendNeteaseRewrite,fetchNeteaseMedia} from '../netease-copy.mjs';
import {tencentPage,validateTencentSource,validTencentKey,tencentRowId,tencentRowKey,appendTencentRewrite,fetchTencentMedia} from '../tencent-copy.mjs';
import {readTencentArticle} from './tencent-list.mjs';
import {validateWeiboSource,weiboSenderAllows,weiboRowId,weiboRowKey,appendWeiboRewrite,fetchWeiboMedia} from '../weibo-copy.mjs';
import {validateQuoraSource,quoraSenderAllows,quoraRowId,quoraRowKey,appendQuoraRewrite,fetchQuoraMedia} from '../quora-copy.mjs';
import {generateTimelineRewrite,generateZhihuRewrite,generateArticleRewrite} from '../ai-client.mjs';
import {appendTimelineRewrite,validateTimelinePostingSource,timelinePostingAttachmentUrls,timelineRewriteRowId,timelineRewriteSourceId,postingImages,postingMediaIssue} from '../posting-copy.mjs';
import {fetchTimelineImages} from '../timeline-images.mjs';
import {read,serial,fail,isPage,isZhihuPage,isToutiaoPage,activeDocument} from './context.mjs';
import {commitPostCopies,getPostCopies} from './copies.mjs';

// 来自某个网站当前标签页顶层框架的请求；返回页面信息。
const topFrame=(sender,pageOf)=>Number.isInteger(sender.tab?.id)&&(!Number.isInteger(sender.frameId)||sender.frameId===0)&&activeDocument(sender)&&pageOf(sender.url);
const need=(value,message)=>{if(!value)throw fail(message);return value;};
// 内容必须仍是当前页面上的那一条。
const samePage=(matches,post,message)=>{if(!matches)throw fail(message);return post;};

function xSender(sender){
 need(isPage(sender),'无效改写请求来源');
 let page;try{page=new URL(sender.url);}catch{throw fail('当前页面无效');}
 need(page.origin==='https://x.com'&&activeDocument(sender),'仅可从 X 页面改写帖子或评论');
}
// 附件下载和改写同时进行；needsRewrite 为假时（只有附件）不调用 AI。
const articleGenerate=(source,fetchMedia,needsRewrite=post=>!!toutiaoRewriteText(post))=>async(post,language)=>{
 const [files,rewritten]=await Promise.all([
  fetchMedia(post.attachments),
  needsRewrite(post)?generateArticleRewrite(source,post,undefined,language):{text:''},
 ]);
 return {files,rewritten};
};
const appendFiles=append=>(library,post,{rewritten,files},language)=>append(library,post,rewritten,files,language);

// 每个平台：
//   statusCheck(msg,sender) 核对来源，返回 {valid(id), key?(id), error, nonEmpty?}
//   source(msg,sender)      核对来源并返回校验过的内容
//   其余字段交给 createCollector
const PLATFORMS={
 TIMELINE:{
  statusCheck(msg,sender){need(isPage(sender)&&activeDocument(sender),'无效改写状态请求');return {valid:id=>/^\d+$/.test(id||''),error:'帖子 ID 列表无效'};},
  source(msg,sender){xSender(sender);return validateTimelinePostingSource(msg.post);},
  rowId:post=>timelineRewriteRowId(post.id),sourceId:timelineRewriteSourceId,sourceOf:post=>post.id,
  changed:'帖子正文或翻译选项已变化，请等待当前入库完成',
  generate:(post,language)=>{
   const urls=timelinePostingAttachmentUrls(post);
   return Promise.all([post.text.trim()?generateTimelineRewrite(post,undefined,language):{text:''},urls.length?fetchTimelineImages(urls):[]]);
  },
  append:(library,post,[rewritten,images],language)=>appendTimelineRewrite(library,post,rewritten.text,undefined,images,rewritten.style,language),
 },
 ZHIHU:{
  // 旧版内容脚本只发回答 ID，现在发 "answer:ID" 或 "article:ID"。
  statusCheck(msg,sender){need(isZhihuPage(sender),'无效知乎改写请求来源');return {valid:normalizeZhihuSourceKey,key:normalizeZhihuSourceKey,error:'知乎内容 ID 列表无效'};},
  source(msg,sender){need(isZhihuPage(sender),'无效知乎改写请求来源');return validateZhihuSource(msg.post);},
  rowId:zhihuRewriteRowId,sourceId:zhihuRewriteSourceKey,sourceOf:zhihuSourceKey,
  changed:'回答、文章或翻译选项已变化，请等待当前入库完成',
  generate:async(post,language)=>{
   const rewritten=await generateZhihuRewrite(post,undefined,language);
   return {rewritten,images:await fetchZhihuImages(rewritten.imageIndexes.map(index=>post.imageUrls[index-1]))};
  },
  append:(library,post,{rewritten,images},language)=>appendZhihuRewrite(library,post,rewritten,undefined,images,language),
 },
 TOUTIAO:{
  statusCheck(msg,sender){need(isToutiaoPage(sender),'无效头条改写请求来源');return {valid:validToutiaoKey,error:'头条内容 ID 列表无效'};},
  source(msg,sender){
   need(isToutiaoPage(sender),'无效头条改写请求来源');
   const post=validateToutiaoSource(msg.post),current=globalThis.XAssistantToutiaoSource.page(sender.url);
   return samePage(post.key===current?.key,post,'头条内容和当前页面不一致，请重试');
  },
  omitted:true,rowId:toutiaoRowId,sourceId:toutiaoRowKey,
  changed:'头条内容或翻译选项已变化，请等待当前入库完成',
  generate:articleGenerate('toutiao',fetchToutiaoMedia),append:appendFiles(appendToutiaoRewrite),
 },
 SOHU:{
  statusCheck(msg,sender){need(topFrame(sender,sohuPage),'无效搜狐改写请求来源');return {valid:validSohuKey,error:'搜狐内容 ID 列表无效'};},
  source(msg,sender){
   const current=need(topFrame(sender,sohuPage),'无效搜狐改写请求来源'),post=validateSohuSource(msg.post);
   return samePage(post.key===current.key,post,'搜狐内容和当前页面不一致，请重试');
  },
  omitted:true,rowId:sohuRowId,sourceId:sohuRowKey,
  changed:'搜狐内容或翻译选项已变化，请等待当前入库完成',
  generate:articleGenerate('sohu',fetchSohuMedia),append:appendFiles(appendSohuRewrite),
 },
 NETEASE:{
  statusCheck(msg,sender){
   const current=need(topFrame(sender,neteasePage),'无效网易改写请求来源');
   return {valid:id=>validNeteaseKey(id)&&id===current.key,error:'网易文章 ID 与当前页面不一致'};
  },
  source(msg,sender){
   const current=need(topFrame(sender,neteasePage),'无效网易改写请求来源'),post=validateNeteaseSource(msg.post);
   return samePage(post.key===current.key&&post.url===current.url,post,'网易文章和当前页面不一致，请重试');
  },
  omitted:true,rowId:neteaseRowId,sourceId:neteaseRowKey,
  changed:'网易文章或翻译选项已变化，请等待当前入库完成',
  generate:articleGenerate('netease',fetchNeteaseMedia,()=>true),append:appendFiles(appendNeteaseRewrite),
 },
 TENCENT:{
  statusCheck(msg,sender){
   const current=need(topFrame(sender,tencentPage),'无效腾讯新闻改写请求来源');
   return {valid:id=>validTencentKey(id)&&id===current.key,error:'腾讯新闻文章 ID 与当前页面不一致',nonEmpty:true};
  },
  source(msg,sender){
   const current=need(topFrame(sender,tencentPage),'无效腾讯新闻改写请求来源'),post=validateTencentSource(msg.post);
   return samePage(post.key===current.key&&post.url===current.url,post,'腾讯新闻文章和当前页面不一致，请重试');
  },
  omitted:true,rowId:tencentRowId,sourceId:tencentRowKey,
  changed:'腾讯新闻文章或翻译选项已变化，请等待当前入库完成',
  generate:articleGenerate('tencent',fetchTencentMedia),append:appendFiles(appendTencentRewrite),
 },
 WEIBO:{
  statusCheck(msg,sender){return {valid:id=>weiboSenderAllows(sender,id),error:'无效微博状态请求',nonEmpty:true};},
  source(msg,sender){
   const post=validateWeiboSource(msg.post);
   need(weiboSenderAllows(sender,post.key),'无效微博改写请求来源');return post;
  },
  omitted:true,rowId:weiboRowId,sourceId:weiboRowKey,
  changed:'微博内容或翻译选项已变化，请等待当前入库完成',
  generate:async(post,language)=>{
   const [files,rewritten]=await Promise.all([fetchWeiboMedia(post.attachments),post.text?generateTimelineRewrite(post,undefined,language):{text:''}]);
   return {files,rewritten};
  },
  append:appendFiles(appendWeiboRewrite),
 },
 QUORA:{
  statusCheck(msg,sender){return {valid:id=>quoraSenderAllows(sender,id),error:'无效 Quora 状态请求',nonEmpty:true};},
  source(msg,sender){need(quoraSenderAllows(sender,msg.post?.key),'无效 Quora 改写来源');return validateQuoraSource(msg.post);},
  omitted:true,rowId:quoraRowId,sourceId:quoraRowKey,
  changed:'Quora 内容或语言选项已改变，请等待当前入库完成',
  details:row=>({mediaCount:postingImages(row).length,mixedMedia:postingMediaIssue(row)?.code==='POST_MEDIA_COMBINATION'}),
  generate:articleGenerate('quora',fetchQuoraMedia,post=>!!(post.title||post.text)),
  append:appendFiles(appendQuoraRewrite),
 },
};

const summary=(added,row,library)=>({added,id:row.id,revision:library.revision,total:library.rows.length});

// 页面询问哪些内容已经入库。
function status(platform,msg,sender){
 const {valid,key=id=>id,error,nonEmpty}=platform.statusCheck(msg,sender),ids=msg.ids;
 need(Array.isArray(ids)&&ids.length<=500&&ids.every(valid)&&(!nonEmpty||ids.length),error);
 return (async()=>{
  const copies=await getPostCopies(),saved=new Set(copies.rows.map(platform.sourceId).filter(Boolean));
  return {existing:[...new Set(ids)].filter(id=>saved.has(key(id))),revision:copies.revision};
 })();
}

// 合并连点；生成期间来源内容变了就拒绝。sourceOf 给出 sourceId 里存的来源名。
function createCollector({rowId,sourceId,sourceOf=post=>post.key,changed,generate,append,details=()=>({})}){
 const flights=new Map();
 return async (post,reauthorize)=>{
  const targetLanguage=translationLanguage(await read(COPY_LANGUAGE_KEY)),id=rowId(post),key=sourceOf(post);
  const current=await serial(getPostCopies);
  const existing=current.rows.find(row=>row.id===id||sourceId(row)===key);
  if(existing)return {...summary(false,existing,current),...details(existing)};
  const fingerprint=JSON.stringify([post,targetLanguage]);let entry=flights.get(id);
  if(entry&&entry.fingerprint!==fingerprint)throw fail(changed);
  if(!entry){entry={fingerprint,task:generate(post,targetLanguage)};flights.set(id,entry);}
  try{
   const generated=await entry.task;
   // The worker provides the capability, never the content-script message.
   // Don't hold the storage queue while checking after a long generation.
   const check=await reauthorize?.();
   return await serial(async()=>{
    const result=append(await getPostCopies(),post,generated,targetLanguage);
    check?.();
    if(result.added)await commitPostCopies(result.library);
    return {...summary(result.added,result.row,result.library),...details(result.row)};
   });
  }finally{if(flights.get(id)===entry)flights.delete(id);}
 };
}

// A list can supply an article link, never the body, sender identity or images.
// Only the reader's matching detail page can supply those to the same collector.
function tencentListHandlers(platform,collect){
 const list={...platform,statusCheck(msg,sender){
  need(topFrame(sender,globalThis.XAssistantTencentSource.listPage),'无效腾讯新闻列表来源');
  return {valid:validTencentKey,error:'腾讯新闻列表 ID 无效',nonEmpty:true};
 }};
 const lookup=(msg,sender)=>serial(()=>status(list,msg,sender));
 return [
  ['TENCENT_LIST_STATUS',lookup],
  ['TENCENT_LIST_ADD',async(msg,sender,reauthorize)=>{
   const target=need(tencentPage(msg.url),'无效腾讯新闻文章地址');
   need(target.url===msg.url&&sender.tab?.active===true&&!sender.tab.incognito,'请在当前腾讯新闻列表中点击');
   const {existing}=await lookup({ids:[target.key]},sender);
   if(existing.length)return {added:false,omittedImages:0};
   const post=validateTencentSource(await readTencentArticle(target,sender));
   need(post.key===target.key,'腾讯新闻原文已变化，未加入文案库');
   return {...await collect(post,reauthorize),omittedImages:post.omittedImages};
  }],
 ];
}
// 消息名 → 处理函数，供 background.js 直接分发。
export const REWRITE=Object.fromEntries(Object.entries(PLATFORMS).flatMap(([name,platform])=>{
 const collect=createCollector(platform);
 return [
  ...(name==='TENCENT'?tencentListHandlers(platform,collect):[]),
  [name+'_REWRITE_STATUS',(msg,sender)=>serial(()=>status(platform,msg,sender))],
  [name+'_REWRITE_ADD',async(msg,sender,reauthorize)=>{
   const post=await platform.source(msg,sender);
   const result=await collect(post,reauthorize);
   return platform.omitted?{...result,omittedImages:post.omittedImages}:result;
  }],
 ];
}));
