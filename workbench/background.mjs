// 工作台后台：独立的消息通道（WB_*）、独立的写队列和独立的定时器。
// 唯一碰灯神原有数据的地方，是用灯神自己的写队列向发帖文案库追加条目。
import {read,write,writeAll,serial,log} from '../bg/context.mjs';
import {commitPostCopies,getPostCopies} from '../bg/copies.mjs';
import {WB,LIMITS,METRIC_KEYS,normalizeSettings,qualifies,upsertPosts,parseStatusUrl,parseMetricsLabel,clip,snowflakeTime,makeId,hashText,mergeReplies,httpsUrl} from './store.mjs';
import {collectNews,applyNews} from './news.mjs';
import {parseIntel,mergeIntel,intelCounts,triggerWebhook,webhookBody} from './grok.mjs';
import {appendWorkbenchCopy} from './library.mjs';
import {grokConnection} from './grok-connection.mjs';
import {createDeveloperAccess} from './developer-access.mjs';
import {DEVELOPER_VERIFIER} from './developer-verifier.mjs';
import {membership} from '../pro/runtime.mjs';

export const NEWS_ALARM='dsWorkbenchNews';
const access=createDeveloperAccess({storage:chrome.storage.session,verifier:DEVELOPER_VERIFIER,authorize:()=>membership.requireActive()});
let queue=Promise.resolve();
const own=fn=>{const result=queue.then(fn);queue=result.catch(()=>{});return result;};
const getSettings=async()=>normalizeSettings(await read(WB.SETTINGS));
const getList=async key=>{const value=await read(key);return Array.isArray(value)?value:[];};

function capturedPost(raw,at){
 const link=parseStatusUrl(raw?.url);
 if(!link)return null;
 const born=snowflakeTime(link.id);
 return {id:link.id,url:link.url,author:link.author,name:clip(raw.name,80),text:clip(raw.text,4000),quote:clip(raw.quote,1000),truncated:raw.truncated===true,
  postedAt:Number.isFinite(Date.parse(raw.postedAt))?new Date(raw.postedAt).toISOString():born?new Date(born).toISOString():'',
  metrics:parseMetricsLabel(raw.metricsLabel),replies:[],source:'x',verified:true,capturedAt:at,updatedAt:at};
}
function capturedReply(raw){
 const link=parseStatusUrl(raw?.url),text=clip(raw?.text,600);
 if(!link||text.replace(/(?:@\w+\s*)+/g,'').length<2)return null;
 return {id:link.id,author:link.author,text,likes:parseMetricsLabel(raw.metricsLabel).likes,source:'x'};
}
// 滚动时浏览量一直在跳。只有明显变化才写盘，免得频繁改写存储、打扰灯神的其他页面。
const grew=(before,after)=>after!=null&&(before==null||Math.abs(after-before)>Math.max(5,before*0.1));
const significant=(old,next)=>!old||old.text!==next.text||old.truncated!==next.truncated||old.verified!==next.verified||
 (old.replies?.length||0)!==(next.replies?.length||0)||METRIC_KEYS.some(key=>grew(old.metrics?.[key],next.metrics?.[key]));

function capture(message){
 return own(async()=>{
  const settings=await getSettings();
  if(!settings.captureEnabled)return {enabled:false,stored:0};
  const at=new Date().toISOString(),posts=await getList(WB.POSTS),byId=new Map(posts.map(p=>[p.id,p]));
  const incoming=new Map();
  for(const raw of (Array.isArray(message.posts)?message.posts:[]).slice(0,80)){
   const post=capturedPost(raw,at);
   if(post&&(byId.has(post.id)||qualifies(post,settings)))incoming.set(post.id,post);
  }
  const detail=message.detail;
  if(detail&&/^\d{5,20}$/.test(detail.id||'')){
   const base=incoming.get(detail.id)||byId.get(detail.id);
   const replies=(Array.isArray(detail.replies)?detail.replies:[]).slice(0,60).map(capturedReply).filter(r=>r&&r.id!==detail.id);
   // 只给已经收进库的帖子挂回复。
   if(base&&replies.length)incoming.set(base.id,{...base,replies:mergeReplies(base.replies,replies),updatedAt:at});
  }
  const result=upsertPosts(posts,[...incoming.values()]);
  const changed=result.posts.some(p=>incoming.has(p.id)&&significant(byId.get(p.id),p));
  if(changed)await write(WB.POSTS,result.posts);
  return {enabled:true,stored:changed?incoming.size:0,added:result.added};
 });
}

async function refreshNews(){
 const settings=await getSettings(),collected=await collectNews(settings);
 return own(async()=>{
  if(!await access.any())throw Error('工作台已锁定，没有写入资讯');
  const result=applyNews(await read(WB.NEWS),collected);
  await write(WB.NEWS,result.value);
  return {added:result.added,status:collected.status};
 });
}

function grokImport(message){
 const intel=parseIntel(String(message.text||'').slice(0,600000));
 return own(async()=>{
  const state={posts:await getList(WB.POSTS),news:await read(WB.NEWS),topics:await getList(WB.TOPICS),drafts:await getList(WB.DRAFTS)};
  const merged=mergeIntel(state,intel);
  await writeAll({[WB.POSTS]:merged.posts,[WB.NEWS]:merged.news,[WB.TOPICS]:merged.topics,[WB.DRAFTS]:merged.drafts});
  return {...merged.summary,warnings:intel.warnings};
 });
}

async function schedule(){
 if(!await access.any()){await chrome.alarms.clear(NEWS_ALARM);return;}
 const settings=await getSettings(),current=await chrome.alarms.get(NEWS_ALARM);
 if(!settings.autoNews){if(current)await chrome.alarms.clear(NEWS_ALARM);return;}
 const period=settings.newsIntervalHours*60;
 if(current?.periodInMinutes!==period)await chrome.alarms.create(NEWS_ALARM,{delayInMinutes:1,periodInMinutes:period});
}

const editList=(key,change)=>own(async()=>{const next=change(await getList(key));await write(key,next);return next.length;});

function importToLibrary(message){
 return own(async()=>{
  const drafts=await getList(WB.DRAFTS),draft=drafts.find(d=>d.id===message.draftId);
  if(!draft)throw Error('这条草稿已经不存在');
  const text=typeof message.text==='string'?message.text:draft.text;
  // 读取和写回都在灯神的写队列里，和发帖模块、「+」不会互相覆盖。
  const row=await serial(async()=>{
   const current=await getPostCopies();
   if(draft.imported&&current.rows.some(r=>r.id===draft.imported.rowId))throw Error('这条草稿已经在文案库里（ID '+draft.imported.rowId+'）');
   const result=appendWorkbenchCopy(current,{...draft,text},{enabled:message.enabled===true});
   await commitPostCopies(result.library);
   await log('工作台稿件导入发帖文案库：'+result.row.id+(result.row.enabled?'（启用）':'（停用）'));
   return result.row;
  });
  const at=new Date().toISOString();
  await write(WB.DRAFTS,drafts.map(d=>d.id===draft.id?{...d,text:row.text,updatedAt:at,imported:{rowId:row.id,at,text:row.text,enabled:row.enabled}}:d));
  return {rowId:row.id,enabled:row.enabled};
 });
}

const top=sender=>sender.id===chrome.runtime.id&&(!Number.isInteger(sender.frameId)||sender.frameId===0)&&
  (!sender.documentLifecycle||sender.documentLifecycle==='active');
const workbenchPage=sender=>top(sender)&&sender.url?.split(/[?#]/)[0]===chrome.runtime.getURL('workbench/workbench.html');
const xTab=sender=>top(sender)&&!!sender.tab&&/^https:\/\/x\.com\//.test(sender.url||'');
const grokTab=sender=>top(sender)&&!!sender.tab&&/^https:\/\/(?:grok\.com|x\.com)\//.test(sender.url||'');
const page=run=>({from:workbenchPage,run});

const HANDLERS={
 WB_CAPTURE_READY:{from:xTab,run:async()=>({enabled:(await getSettings()).captureEnabled})},
 WB_CAPTURE:{from:xTab,run:capture},
 WB_GROK_PEEK:{from:grokTab,run:message=>intelCounts(parseIntel(String(message.text||'').slice(0,600000)))},
 WB_GROK_IMPORT:{from:sender=>workbenchPage(sender)||grokTab(sender),run:grokImport},
 WB_NEWS_REFRESH:page(refreshNews),
 WB_SETTINGS_SAVE:page(async message=>{
  const saved=await own(async()=>{
   const next=normalizeSettings({...await getSettings(),...message.patch});
   await write(WB.SETTINGS,next);
   return next;
  });
  await schedule();
  return saved;
 }),
 WB_GROK_GET:page(async()=>{
  const connection=await grokConnection.read();
  return {url:connection?.url||'',configured:!!connection};
 }),
 WB_GROK_SAVE:page(message=>grokConnection.save(message.url,message.key)),
 WB_GROK_CLEAR:page(()=>grokConnection.clear()),
 WB_GROK_TRIGGER:page(async message=>{
  const connection=await grokConnection.read();
  if(!connection)throw Error('请先配置你自己的 Grok Webhook。');
  const settings=await getSettings();
  const context={topic:clip(message.topic,300),accounts:settings.benchmarks,sinceHours:settings.sinceHours,minLikes:settings.minLikes,minViews:settings.minViews,timezone:clip(message.timezone,60)};
  const kind=['radar','accounts','questions'].includes(message.task)?message.task:'radar';
  await triggerWebhook({...connection,body:webhookBody(kind,context)});
  return {accepted:true};
 }),
 WB_POST_ADD:page(message=>{
  const link=parseStatusUrl(message.url),text=clip(message.text,4000);
  if(!link)throw Error('请填写帖子链接，形如 https://x.com/用户名/status/数字');
  if(!text)throw Error('请粘贴帖子正文');
  const at=new Date().toISOString(),born=snowflakeTime(link.id);
  const post={id:link.id,url:link.url,author:link.author,name:'',text,quote:'',truncated:false,postedAt:born?new Date(born).toISOString():'',metrics:parseMetricsLabel(''),replies:[],source:'manual',verified:false,starred:true,capturedAt:at,updatedAt:at};
  return editList(WB.POSTS,posts=>upsertPosts(posts,[post]).posts);
 }),
 WB_POST_STAR:page(message=>editList(WB.POSTS,posts=>posts.map(p=>p.id===message.id?{...p,starred:message.starred===true}:p))),
 WB_POST_REMOVE:page(message=>editList(WB.POSTS,posts=>posts.filter(p=>p.id!==message.id))),
 WB_NEWS_REMOVE:page(message=>own(async()=>{const news=await read(WB.NEWS)||{items:[]};await write(WB.NEWS,{...news,items:news.items.filter(n=>n.id!==message.id)});return true;})),
 WB_TOPICS_ADD:page(message=>editList(WB.TOPICS,topics=>{
  const incoming=(Array.isArray(message.topics)?message.topics:[]).filter(t=>t?.id&&t.question);
  const questions=new Set(incoming.map(t=>t.question));
  return [...incoming,...topics.filter(t=>!questions.has(t.question))].slice(0,LIMITS.topics);
 })),
 WB_TOPIC_REMOVE:page(message=>editList(WB.TOPICS,topics=>topics.filter(t=>t.id!==message.id))),
 WB_DRAFTS_ADD:page(message=>editList(WB.DRAFTS,drafts=>{
  const incoming=(Array.isArray(message.drafts)?message.drafts:[]).filter(d=>d?.id&&typeof d.text==='string');
  return [...incoming,...drafts.filter(d=>!incoming.some(n=>n.id===d.id))].slice(0,LIMITS.drafts);
 })),
 WB_DRAFT_SAVE:page(message=>editList(WB.DRAFTS,drafts=>drafts.map(d=>d.id===message.id?{...d,text:clip(message.text,10000),updatedAt:new Date().toISOString()}:d))),
 WB_DRAFT_REMOVE:page(message=>editList(WB.DRAFTS,drafts=>drafts.filter(d=>d.id!==message.id))),
 WB_IMPORT:page(importToLibrary),
 WB_PROFILE_SAVE:page(message=>editList(WB.PROFILES,profiles=>{
  const p=message.profile,id=/^[a-z0-9_]{1,40}$/i.test(p?.id||'')?p.id:makeId('custom');
  const next={id,name:clip(p?.name,40),handle:clip(p?.handle,15),summary:clip(p?.summary,200),basis:clip(p?.basis,100),rules:clip(p?.rules,4000),updatedAt:new Date().toISOString()};
  if(!next.name||!next.rules)throw Error('风格卡需要名称和写作规则');
  return [...profiles.filter(old=>old.id!==id),next];
 })),
 WB_PROFILE_REMOVE:page(message=>editList(WB.PROFILES,profiles=>profiles.filter(p=>p.id!==message.id))),
 WB_CLEAR:page(message=>{
  const key={posts:WB.POSTS,news:WB.NEWS,topics:WB.TOPICS}[message.what];
  if(!key)throw Error('不支持清空这一项');
  return own(async()=>{await chrome.storage.local.remove(key);return true;});
 })
};

const developerCommands={
 WB_DEV_STATUS:(_message,sender)=>access.status(sender),
 WB_DEV_UNLOCK:async(message,sender)=>{
  const result=await access.unlock(sender,message.password);
  await schedule().catch(()=>{});
  return result;
 },
 WB_DEV_LOCK:async(_message,sender)=>{
  const result=await access.lock(sender);await schedule().catch(()=>{});return result;
 }
};
chrome.runtime.onMessage.addListener((message,sender,respond)=>{
 const kind=message?.kind;
 if(typeof kind!=='string'||!kind.startsWith('WB_'))return false;
 const finish=task=>{
  task.then(state=>respond({ok:true,state}),error=>respond({ok:false,code:error.code||'WORKBENCH_ERROR',error:error.message||'工作台操作失败'}));
  return true;
 };
 if(Object.hasOwn(developerCommands,kind)&&workbenchPage(sender))return finish(developerCommands[kind](message,sender));
 const handler=Object.hasOwn(HANDLERS,kind)?HANDLERS[kind]:null;
 if(!handler||!handler.from(sender)){respond({ok:false,error:'未知或未授权的工作台命令'});return false;}
 return finish((async()=>{
  const guard=async()=>{
   const unlocked=workbenchPage(sender)?(await access.status(sender)).unlocked:await access.any();
   if(!unlocked)throw Object.assign(Error('AI 工作台已锁定，请先在开发者工作台输入密码'),{code:'WORKBENCH_LOCKED'});
  };
  await guard();
  await membership.requireActive();
  await guard();
  return handler.run(message,sender);
 })());
});
chrome.alarms.onAlarm.addListener(alarm=>{if(alarm.name===NEWS_ALARM)(async()=>{
 if(!await access.any()){await chrome.alarms.clear(NEWS_ALARM);return;}
 await membership.requireActive();
 await refreshNews();
})().catch(()=>{});});
const leave=id=>access.removeTab(id).then(removed=>{if(removed)return schedule();}).catch(()=>{});
chrome.tabs.onRemoved?.addListener(leave);
chrome.tabs.onUpdated?.addListener((id,change)=>{if(change.status==='loading')leave(id);});
schedule().catch(()=>{});
