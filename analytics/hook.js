// 灯神 7.0 · 读取 X 页面自己加载的数据（页面主环境，document_start）。
// 只读：不发请求、不改请求和响应。X 的网页本来就会请求这些数据，这里只是在响应到达时顺手抄一份要用的字段：
//  1) 帖子：id、作者、发布时间、曝光、点赞、回复、转发、收藏、是否回复/转帖、字数、是否带图；
//  2) 创作者/收益相关接口里的数字（只抄数字和字段路径，用来找认证曝光、认证粉丝）。
// 抄到的东西用 window.postMessage 交给灯神的内容脚本，由它验证后写进本机存储。
(function(root,factory){
 const api=factory();
 if(typeof module==='object'&&module.exports){module.exports=api;return;}
 api.install(root);
})(typeof globalThis!=='undefined'?globalThis:this,function(){
 'use strict';
 const TYPE='DS_ANALYTICS_NET_V1';
 const CREATOR_OP=/analytic|monetiz|creator|revenue|payout|earning|insight|rewards?|engagement|accountoverview/i;
 const ACCOUNT_OP=/^accountOverview/i;
 const CONTENT_OP=/^contentPageQuery$/i;
 const PROFILE_OP=/^(?:UserOriginalsTimeline|UserTweets)$/i;
 const MAX_TWEETS=400,MAX_LEAVES=500,MAX_DEPTH=40;

 // URL → 接口名（GraphQL 用操作名，REST 用路径最后一段）
 function opName(url){
  let u;try{u=new URL(String(url),'https://x.com');}catch{return '';}
  if(!/(^|\.)(x|twitter)\.com$/.test(u.hostname))return '';
  const g=u.pathname.match(/\/graphql\/[A-Za-z0-9_-]+\/([A-Za-z0-9_]+)/);
  if(g)return g[1];
  const r=u.pathname.match(/^\/i\/api\/(?:\d(?:\.\d)?\/)?(.+?)(?:\.json)?$/);
  return r?r[1].replace(/\//g,'.').slice(0,80):'';
 }
 const int=v=>{const n=typeof v==='number'?v:typeof v==='string'&&/^\d{1,15}$/.test(v)?Number(v):NaN;return Number.isSafeInteger(n)&&n>=0?n:null;};
 // Public post impression counts only. Never substitute media plays,
 // private/organic totals, engagement counts, or a speed estimate.
 const publicCount=t=>int(t.views?.count)??int(t.public_metrics?.impression_count)??int(t.publicMetrics?.impressionCount);
 function replyOf(t,l,d,id){
  const root=l.conversation_id_str??l.conversationIdStr;
  return !!(t.reply_to_results||t.replyToResults||t.in_reply_to_status_id||t.inReplyToStatusId||
   l.in_reply_to_status_id_str||l.inReplyToStatusIdStr||l.in_reply_to_status_id||l.inReplyToStatusId||
   d.in_reply_to_status_id||d.inReplyToStatusId||typeof root==='string'&&/^\d+$/.test(root)&&root!==id);
 }
 function repostOf(t,l,d){
  return !!(l.retweeted_status_result||l.retweetedStatusResult||l.retweeted_status_id_str||l.retweetedStatusIdStr||
   t.retweeted_status_result||t.retweetedStatusResult||t.retweeted_status_results||t.retweetedStatusResults||
   t.retweeted_status_id||t.retweetedStatusId||d.retweeted_status_id||d.retweetedStatusId);
 }

 // 一个 Tweet 节点 → 精简记录；不是帖子就返回 null。
 // 兼容两种格式：时间线（legacy.* + views.count）和账号分析「内容」页（details.* + organic_metrics_total + reply_to_results）。
 function tweetRecord(node,publicOnly=false){
  if(!node||typeof node!=='object')return null;
  if(node.__typename==='TweetWithVisibilityResults'&&node.tweet)node=node.tweet;
  if(node.__typename&&node.__typename!=='Tweet')return null;
  const L=node.legacy&&typeof node.legacy==='object'?node.legacy:null,D=node.details&&typeof node.details==='object'?node.details:null;
  if(!L&&!D)return null;
  const rawId=node.rest_id??node.restId??L?.id_str??L?.idStr;
  if(typeof rawId!=='string'&&!Number.isSafeInteger(rawId))return null;
  const id=String(rawId);
  if(!/^\d{5,20}$/.test(id))return null;
  const u=(node.core?.user_results??node.core?.userResults)?.result;
  const handle=contentHandle(u);
  if(typeof handle!=='string'||!/^[A-Za-z0-9_]{1,15}$/.test(handle))return null;
  const om=!publicOnly&&Array.isArray(node.organic_metrics_total)?Object.fromEntries(node.organic_metrics_total.filter(m=>m&&typeof m.metric_type==='string').map(m=>[m.metric_type,int(m.metric_value)])):null;
  const publicViews=publicCount(node);
  const pick=(a,k)=>a!==null&&a!==undefined?a:om?(om[k]??0):null;
  const createdMs=Date.parse(L?.created_at),created=Number.isFinite(createdMs)?createdMs:Number.isSafeInteger(D?.created_at_ms)?D.created_at_ms:null;
  const text=String(node.note_tweet?.note_tweet_results?.result?.text??L?.full_text??D?.full_text??'');
  const media=Array.isArray(L?.extended_entities?.media)?L.extended_entities.media:Array.isArray(L?.entities?.media)?L.entities.media:Array.isArray(node.media_entities2)?node.media_entities2:[];
  const clean=text.replace(/https:\/\/t\.co\/\w+/g,'').replace(/\s+/g,' ').trim();
  return {
   id,author:handle.toLowerCase(),createdAt:created,
   views:publicViews??om?.Impressions??null,viewSource:publicViews!==null?'public':'organic',
   likes:pick(int(L?.favorite_count),'Likes'),replies:pick(int(L?.reply_count),'Replies'),
   reposts:pick(int(L?.retweet_count),'Retweets'),quotes:int(L?.quote_count),bookmarks:pick(int(L?.bookmark_count),'Bookmark'),
   isReply:replyOf(node,L||{},D||{},id),isRepost:repostOf(node,L||{},D||{}),
   kind:node.article?.article_results?'article':'post',
   text:clean.slice(0,200),len:Array.from(clean).length,media:media.length>0,
  };
 }
 // 内容分析只看 viewer 的顶层帖子列表。不能递归捞 Tweet：被引用的帖子、
 // 回复对象和转帖原文也可能携带完整数据，不能把它们算作本人的原创。
 function contentHandle(user){
  const h=user?.core?.screen_name??user?.core?.screenName??user?.legacy?.screen_name??
   user?.legacy?.screenName??user?.screen_name??user?.screenName;
  if(h==null)return '';
  return typeof h==='string'&&/^@?[a-z0-9_]{1,15}$/i.test(h)?h.replace(/^@/,'').toLowerCase():null;
 }
 function contentTweets(json,msg){
  const data=json.data??json,viewer=data.viewer_v2??data.viewerV2??data.viewer;
  const users=viewer?.user_results??viewer?.userResults??viewer?.user??viewer??data.user;
  const user=users?.result??users;
  const list=user?.tweets_results??user?.tweetsResults??user?.tweets?.edges;
  if(!Array.isArray(list))return [];
  const owner=contentHandle(user),ownerId=user.rest_id??user.restId;
  if(owner===null)return [];
  if(owner)msg.contentOwner=owner;
  const rows=new Map(),reposted=new Set();
  for(const item of list){
   if(rows.size>=MAX_TWEETS)break;
   const edge=item?.node??item;
   const wrapper=edge?.tweet_results??edge?.tweetResults??edge;
   let t=wrapper?.result??wrapper;
   if(t?.__typename==='TweetWithVisibilityResults')t=t.tweet;
   if(!t||t.__typename&&t.__typename!=='Tweet')continue;
   const l=t.legacy??{},d=t.details??{},metrics=t.organic_metrics_total??t.organicMetricsTotal;
   if(!t.details&&!t.legacy&&!Array.isArray(metrics))continue;
   const rawId=t.rest_id??t.restId??l.id_str??l.idStr;
   if(typeof rawId!=='string'&&!Number.isSafeInteger(rawId))continue;
   const id=String(rawId);
   if(!/^\d{5,20}$/.test(id)||reposted.has(id))continue;
   const author=(t.core?.user_results??t.core?.userResults)?.result;
   const h=contentHandle(author),authorId=author?.rest_id??author?.restId??l.user_id_str??l.userIdStr;
   if(h===null||(!h&&!owner)||(owner&&h&&owner!==h))continue;
   if(ownerId!=null&&authorId!=null&&String(ownerId)!==String(authorId))continue;
   if(repostOf(t,l,d)){
    reposted.add(id);rows.delete(id);continue;
   }
   const isReply=replyOf(t,l,d,id);
   const om=new Map();
   if(Array.isArray(metrics))for(const m of metrics){
    const key=m?.metric_type??m?.metricType,n=int(m?.metric_value??m?.metricValue);
    if(typeof key==='string'&&n!==null)om.set(key.toLowerCase(),n);
   }
   // 未返回曝光不等于零。内容页优先有机曝光，只有公开计数才标 public。
   const organic=om.get('impressions'),views=organic??publicCount(t);
   const prev=rows.get(id);
   if(prev&&(prev.isReply||!isReply&&prev.views!==null&&(prev.viewSource==='organic'||organic===undefined)))continue;
   const ms=int(d.created_at_ms??d.createdAtMs??t.created_at_ms??t.createdAtMs)??Date.parse(l.created_at??l.createdAt??t.createdAt);
   const article=t.article?.article_results??t.article?.articleResults;
   const text=String(t.note_tweet?.note_tweet_results?.result?.text??d.full_text??d.fullText??l.full_text??l.fullText??
    t.fullText??article?.result?.title??'').replace(/https:\/\/t\.co\/\w+/g,'').replace(/\s+/g,' ').trim();
   const media=t.media_entities2??t.mediaEntities2??t.media_entities??t.mediaEntities??l.extended_entities?.media??l.entities?.media;
   rows.set(id,{
    id,author:h||owner,createdAt:Number.isSafeInteger(ms)&&ms>0?ms:null,
    views,viewSource:organic!==undefined||views===null?'organic':'public',
    likes:om.get('likes')??int(l.favorite_count??l.favoriteCount),replies:om.get('replies')??int(l.reply_count??l.replyCount),
    reposts:om.get('retweets')??int(l.retweet_count??l.retweetCount),quotes:om.get('quotes')??int(l.quote_count??l.quoteCount),
    bookmarks:om.get('bookmark')??om.get('bookmarks')??int(l.bookmark_count??l.bookmarkCount),
    isReply,isRepost:false,kind:article?'article':'post',text:text.slice(0,200),len:Array.from(text).length,media:Array.isArray(media)&&media.length>0,
   });
  }
  return [...rows.values()];
 }
 // 账号分析「概览」：每天的曝光，按认证 / 非认证拆开；外加认证粉丝数、粉丝数。
 function accountRecord(json){
  let r=null;const stack=[json];
  while(stack.length&&!r){const v=stack.pop();if(!v||typeof v!=='object')continue;if(Array.isArray(v.current_time_series)){r=v;break;}for(const k in v)if(v[k]&&typeof v[k]==='object')stack.push(v[k]);}
  if(!r)return null;
  const days=new Map(),seen=new Set();
  const distinct=x=>{
   const key=JSON.stringify(x);
   if(seen.has(key))return false;
   seen.add(key);return true;
  };
  for(const x of r.current_time_series){
   if(!x||x.engagement_type!=='Displayed'||!Number.isSafeInteger(x.timestamp)||!distinct(x))continue;
   const n=int(x.count);if(n===null)continue;
   const d=days.get(x.timestamp)||[0,0];
   if(String(x.is_engaging_user_verified)==='true')d[0]+=n;
   d[1]+=n;days.set(x.timestamp,d);
  }
  // 当天还没进日线，只有分小时的回填（不分认证与否）
  const today={};
  for(const x of Array.isArray(r.hourly_backfill)?r.hourly_backfill:[]){
   if(x?.engagement_type==='Displayed'&&Number.isSafeInteger(x.timestamp)&&!days.has(x.timestamp)&&distinct(x)){const n=int(x.count);if(n!==null)today[x.timestamp]=(today[x.timestamp]||0)+n;}
  }
  return {daily:[...days].map(([t,[v,a]])=>[t,v,a]).sort((a,b)=>a[0]-b[0]).slice(-400),
   partial:Object.entries(today).map(([t,a])=>[Number(t),a]).sort((a,b)=>a[0]-b[0]).slice(-3),
   verifiedFollowers:int(r.verified_follower_count),followers:int(r.relationship_counts?.followers)};
 }
 // 走一遍 JSON，收集所有帖子（含转帖里的原帖、引用帖）
 function collectTweets(json,topLevel=false){
  const out=new Map(),stack=[[json,0]];
  while(stack.length&&out.size<MAX_TWEETS){
   const [v,d]=stack.pop();
   if(!v||typeof v!=='object'||d>MAX_DEPTH)continue;
   if(!Array.isArray(v)&&(v.__typename==='Tweet'||v.__typename==='TweetWithVisibilityResults')){
    const r=tweetRecord(v);
    if(r&&!out.has(r.id))out.set(r.id,r);
    if(topLevel)continue; // profile pagination must not count embedded quotes or retweets
   }
   for(const k in v){const c=v[k];if(c&&typeof c==='object')stack.push([c,d+1]);}
  }
  return [...out.values()];
 }
 // 补采只取搜索时间线的直接结果。普通浏览仍由 collectTweets 处理，绝不
 // 用它递归发现的引用原文、转帖原文、广告模块或可见性包装作为搜索样本。
 function restrictedItem(obj){
  if(!obj||typeof obj!=='object')return false;
  return Object.keys(obj).some(key=>{
   const k=key.replace(/_/g,'').toLowerCase();
   if(!/^(?:is)?(?:promoted|advertis|admetadata|adslot|ad$|community|communities|trustedfriends|circle|superfollows?exclusive|exclusive|subscription|subscribers?only|followersonly|private|protected|audience|visibility|tweetvisibility|limitedaction|withheld|tombstone|inreplyto|retweetedstatus)/.test(k))return false;
   const v=obj[key];
   return v!=null&&v!==false&&!(k==='withheldincountries'&&Array.isArray(v)&&!v.length);
  });
 }
 function searchTweets(json){
  const search=json.data?.search_by_raw_query??json.data?.searchByRawQuery;
  const instructions=(search?.search_timeline??search?.searchTimeline)?.timeline?.instructions;
  if(!Array.isArray(instructions))return [];
  const rows=new Map();
  for(const ins of instructions){
   if(ins?.type!=='TimelineAddEntries'||!Array.isArray(ins.entries))continue;
   for(const entry of ins.entries){
    if(rows.size>=MAX_TWEETS)return [...rows.values()];
    const content=entry?.content,item=content?.itemContent??content?.item_content;
    const results=item?.tweet_results??item?.tweetResults,t=results?.result;
    if(t?.__typename!=='Tweet'||[content.entryType,content.__typename].some(v=>v!=null&&v!=='TimelineTimelineItem')||
       [item.itemType,item.__typename].some(v=>v!=null&&v!=='TimelineTweet'))continue;
    const u=(t.core?.user_results??t.core?.userResults)?.result;
    if(!u||u.__typename&&u.__typename!=='User')continue;
    const flags=[u.privacy?.protected,u.legacy?.protected,u.protected].filter(v=>v!==undefined);
    if(!flags.length||flags.some(v=>v!==false)||u.legacy?.withheld_in_countries?.length)continue;
    if([entry,content,item,results,t,t.legacy,t.details].some(restrictedItem))continue;
    if(t.views?.state!=null&&t.views.state!=='EnabledWithCount')continue;
    const row=tweetRecord(t,true);
    if(!row||row.isRepost||row.isReply||row.viewSource!=='public')continue;
    const entryId=entry.entryId??entry.entry_id;
    if(entryId!=null&&entryId!=='tweet-'+row.id)continue;
    if(!rows.has(row.id))rows.set(row.id,row);
   }
  }
  return [...rows.values()];
 }
 // 把数字叶子摊平成 [路径, 值]；路径里的键名转小写，数组下标记成 []
 function numericLeaves(json){
  const out=[],stack=[[json,'',0]];
  while(stack.length&&out.length<MAX_LEAVES){
   const [v,path,d]=stack.pop();
   if(d>MAX_DEPTH)continue;
   if(typeof v==='number'&&Number.isFinite(v))out.push([path,v]);
   else if(typeof v==='string'&&/^-?\d+(?:\.\d+)?$/.test(v)&&v.length<16)out.push([path,Number(v)]);
   else if(v&&typeof v==='object'){
    if(Array.isArray(v))v.slice(0,40).forEach(c=>stack.push([c,path+'[]',d+1]));
    else for(const k in v)if(k!=='rest_id'&&k!=='id'&&!/(^|_)id(_str)?$/i.test(k))stack.push([v[k],path+(path?'.':'')+k.toLowerCase(),d+1]);
   }
  }
  return out;
 }
 // 一个响应 → 要发给内容脚本的消息（没有有用内容时返回 null）
 function digest(url,json){
  const op=opName(url);
  if(!op||!json||typeof json!=='object')return null;
  const msg={type:TYPE,op,at:Date.now()};
  if(ACCOUNT_OP.test(op)){const a=accountRecord(json);if(a&&(a.daily.length||a.partial.length||a.verifiedFollowers!==null)){msg.account=a;return msg;}}
  const tweets=CONTENT_OP.test(op)?contentTweets(json,msg):collectTweets(json,PROFILE_OP.test(op));
  if(tweets.length)msg.tweets=tweets;
  if(op==='SearchTimeline'){
   if(Array.isArray(json.errors)&&json.errors.some(e=>e?.code===88||e?.code===429))msg.limited=true;
   msg.searchRows=msg.limited?[]:searchTweets(json);
   return msg;
  }
  if(CREATOR_OP.test(op)&&!tweets.length){const leaves=numericLeaves(json);if(leaves.length)msg.leaves=leaves;}
  return msg.tweets||msg.leaves||msg.account?msg:null;
 }

 function install(win){
  if(win.__dsAnalyticsHook)return;win.__dsAnalyticsHook=true;
  // 页面一打开 X 就会请求数据，这时灯神的接收脚本（document_idle）还没就绪：先存着，等它说「准备好了」再补发一次。
  const backlog=[];
  const send=msg=>{try{win.postMessage(msg,win.location.origin);}catch{}};
  const post=msg=>{backlog.push(msg);if(backlog.length>30)backlog.shift();send(msg);};
  win.addEventListener('message',e=>{
   if(e.source===win&&e.data&&e.data.type==='DS_ANALYTICS_READY_V1')for(const m of backlog)send(m);
  });
  const handle=(url,read)=>{
   if(!opName(url))return;
   const at=Date.now();
   Promise.resolve().then(read).then(json=>{const m=digest(url,json);if(m)post({...m,at});}).catch(()=>{});
  };
  const throttle=url=>{
   const op=opName(url);
   if(ACCOUNT_OP.test(op)||CONTENT_OP.test(op)||PROFILE_OP.test(op)||op==='SearchTimeline')post({type:TYPE,op,at:Date.now(),limited:true});
  };
  const original=win.fetch;
  if(typeof original==='function'){
   win.fetch=function(...args){
    const p=original.apply(this,args);
    p.then(res=>{
     try{
      if(res?.status===429)return throttle(res.url||args[0]?.url||args[0]);
      if(!res||!res.ok||!/json/i.test(res.headers.get('content-type')||''))return;
      handle(res.url||args[0]?.url||args[0],()=>res.clone().json());
     }catch{}
    },()=>{});
    return p;
   };
  }
  const X=win.XMLHttpRequest;
  if(X&&X.prototype){
   const open=X.prototype.open,send=X.prototype.send;
   X.prototype.open=function(method,url,...rest){try{this.__dsUrl=url;}catch{}return open.call(this,method,url,...rest);};
   X.prototype.send=function(...a){
    try{
     if(opName(this.__dsUrl))this.addEventListener('load',()=>{
      try{
       if(this.status===429)return throttle(this.responseURL||this.__dsUrl);
       if(this.status<200||this.status>=300)return;
       if(this.responseType==='json')handle(this.responseURL||this.__dsUrl,()=>this.response);
       else if(!this.responseType||this.responseType==='text'){
        if(!/json/i.test(this.getResponseHeader('content-type')||''))return;
        handle(this.responseURL||this.__dsUrl,()=>JSON.parse(this.responseText));
       }
      }catch{}
     },{once:true});
    }catch{}
    return send.apply(this,a);
   };
  }
 }
 return {TYPE,opName,tweetRecord,accountRecord,collectTweets,numericLeaves,digest,install};
});
