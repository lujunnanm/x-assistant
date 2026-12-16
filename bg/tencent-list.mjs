// 只有用户点击列表「+」时才打开一张临时阅读页；不查找、复用或修改已有标签。
import '../tencent-source.js';
const {page}=globalThis.XAssistantTencentSource;
const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const retry=reason=>Error((reason||'暂未读到完整正文')+'，请打开原文后再点「+」');
const taken=()=>Error('临时阅读页已切换或被接管，已停止采集，请在原文页点「+」');
let flight;

// 返回同一任务的 Promise；不同文章不排队，避免过时点击在之后突然开页。
export function readTencentArticle(identity,sender,{tabs=chrome.tabs,sleep=delay}={}){
 const target=page(identity?.url);
 if(!target||target.url!==identity.url||target.key!==identity.key||target.id!==identity.id)
  return Promise.reject(retry('腾讯新闻地址不匹配'));
 if(flight)return flight.key===target.key?flight.task:Promise.reject(Error('正在读取另一篇腾讯新闻，请稍后再点'));
 const task=readPage(target,sender,tabs,sleep).finally(()=>{flight=null;});
 flight={key:target.key,task};
 return task;
}

async function readPage(target,sender,tabs,sleep){
 const {url,key}=target,windowId=sender?.tab?.windowId;
 const opts={url,active:false,pinned:false,...(Number.isInteger(windowId)?{windowId}:{})};
 const created=await tabs.create(opts),id=created?.id;
 if(!Number.isInteger(id)||id===sender?.tab?.id)throw retry('未能创建临时阅读页');
 const limit=Date.now()+12000,off=[];
 let keep=!!(created.active||created.pinned),seen=false,prior,post,reason;
 // 接管是单向的：即使切入后又切回列表，也不能再自动关闭该页。
 const release=tabId=>{if(tabId===id)keep=true;};
 function listen(event,fn){
  if(!event?.addListener||!event.removeListener)return;
  event.addListener(fn);off.push(()=>event.removeListener(fn));
 }
 listen(tabs.onActivated,info=>release(info.tabId));
 for(const event of [tabs.onRemoved,tabs.onDetached,tabs.onMoved])listen(event,release);
 listen(tabs.onReplaced,(_,removed)=>release(removed));
 listen(tabs.onUpdated,(tabId,change)=>{
  if(change.pinned||change.discarded||change.audible||change.url&&change.url!==url)release(tabId);
 });
 async function owned(){
  if(keep)return false;
  const t=await tabs.get(id).catch(()=>null);
  if(!t||t.id!==id||t.active!==false||t.pinned!==false||t.discarded||t.audible||
     t.windowId!==(created.windowId??windowId)||t.pendingUrl&&t.pendingUrl!==url||
     t.url!==url&&(seen||t.url&&t.url!=='about:blank'))keep=true;
  if(t?.url===url)seen=true;
  return !keep&&seen;
 }
 try{
  for(let i=0;i<30&&Date.now()<limit&&!keep;i++){
   if(i)await sleep(400);
   if(!await owned())continue;
   let timer;
   const response=await Promise.race([
    tabs.sendMessage(id,{kind:'DS_TENCENT_READ',key},{frameId:0}).catch(()=>null),
    new Promise(resolve=>{timer=setTimeout(()=>resolve(null),Math.max(0,limit-Date.now()));})
   ]).finally(()=>clearTimeout(timer));
   if(keep||response?.status==='taken'){keep=true;break;}
   if(response?.status==='error')throw retry(response.error);
   if(response?.status!=='ok'){reason=response?.error||reason;prior=null;continue;}
   const p=response.post;
   if(p?.id!==target.id||p.url!==url||p.type!=='article'||p.key!==undefined&&p.key!==key)
    throw retry('腾讯新闻原文身份已变化');
   if(!p.title?.trim()||!p.text?.trim()){prior=null;continue;}
   const fingerprint=JSON.stringify([p.title,p.text,p.attachments]);
   if(prior===fingerprint){post=p;break;}
   prior=fingerprint;
  }
 }finally{
  // 最后一次回读覆盖 sendMessage 在途期间的切换。移除监听再调用 remove，
  // 避免自己的 onRemoved 被误判成用户接管。
  const safe=await owned();
  for(const detach of off)detach();
  if(safe&&!keep)await tabs.remove(id).catch(()=>{});
 }
 if(keep)throw taken();
 if(!post)throw retry(reason||'读取腾讯新闻正文超时');
 return post;
}
