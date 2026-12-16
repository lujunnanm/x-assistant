// Business tiers are separate from sender, document, ownership and API checks.
// Only explicit read/settings and stop/receipt commands are free. New commands
// require membership until classified, even when called outside the visible UI.
const free=new Set([
 'GET','TIME_GET','TIME_SAVE','OPEN_PANEL','POST_COPIES_GET','POST_COPIES_OP','POST_COPIES_STATUS',
 'WORKSPACE_HELLO','SERVICE_GET','STOP_ALL','ACTION_SETTLE','REPLY_SETTLE','FOLLOWBACK_SETTLE',
]);
// fresh marks a sensitive operation: recheck the current local lease before
// committing. It is NOT an instruction to synchronously query the network.
const sensitive=new Set([
 'SERVICE_SET','SERVICE_REPAIR','SERVICE_REPLACE_WORKER','SERVICE_TRIAL_ONCE',
 'ACTION_ACQUIRE','FOLLOW_NOW','REPLY_CLAIM','FOLLOWBACK_RESERVE','AI_REPLY','AI_NOTIFICATION_REPLY',
]);
const collections=/^(?:(?:TIMELINE|ZHIHU|TOUTIAO|SOHU|NETEASE|TENCENT|WEIBO|QUORA)_REWRITE|TENCENT_LIST)_(STATUS|ADD)$/;
export function operationPolicy(kind,msg={},panel=false){
 const collection=typeof kind==='string'&&collections.exec(kind)?.[1];
 if(free.has(kind)||collection==='STATUS'||kind==='AI_CHECK'&&panel||
   kind==='SERVICE_SET'&&msg.on===false&&!('enabled' in msg)&&!('selected' in msg)||
   kind==='WORKER_REPORT'&&msg.status==='stopped')return {check:false};
 if(kind==='RUNTIME'){
  if(['get','stop','resolve','abandon'].includes(msg.action))return {check:false};
  // A previously submitted post still needs its bound receipt recorded. The
  // runtime handler verifies owner, document, run and the original submission.
  if(msg.action==='patch'&&msg.module==='posting'&&
     ['confirmed','not_sent','unknown','rejected'].includes(msg.patch?.phase))return {check:false};
 }
 return {check:true,fresh:sensitive.has(kind)||collection==='ADD'||kind==='RUNTIME'&&msg.action==='begin'};
}

export function needsKey(msg){
 if(msg.kind==='SERVICE_TRIAL_ONCE'||msg.kind==='AI_REPLY'||msg.kind==='AI_NOTIFICATION_REPLY')return true;
 if(msg.kind==='SERVICE_SET'&&msg.on===true||msg.kind==='RUNTIME'&&['prepare','begin'].includes(msg.action))
  return ['interaction','notifications'].includes(msg.module);
 if(typeof msg.kind!=='string'||collections.exec(msg.kind)?.[1]!=='ADD')return false;
 // Media-only collection still needs membership, but does not call DeepSeek.
 return ['TENCENT_LIST_ADD','NETEASE_REWRITE_ADD','ZHIHU_REWRITE_ADD'].includes(msg.kind)||
  !!(msg.post?.text?.trim?.()||msg.post?.title?.trim?.());
}

// Only top-frame content scripts on supported collection sites can request
// the short status or open the fixed membership / AI settings pages.
const sites=new Set(['www.zhihu.com','zhuanlan.zhihu.com','www.toutiao.com','www.sohu.com','tv.sohu.com',
 'www.163.com','news.163.com','www.qq.com','news.qq.com','new.qq.com','weibo.com','www.weibo.com']);
export function collectionSite(sender){
 if(!Number.isInteger(sender.tab?.id))return false;
 try{
  const {protocol,hostname,username,password,port}=new URL(sender.url);
  if(protocol!=='https:'||username||password||port)return false;
  return sites.has(hostname)||/^(?!(?:help|business|company|ads|developers)\.)(?:[a-z0-9-]+\.)*quora\.com$/.test(hostname);
 }catch{return false;}
}
