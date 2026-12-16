// 灯神 7.0 · 数据分析核心。
// 纯逻辑：不碰网络、不写存储。既能当普通 <script> 在扩展页面/内容脚本里用（全局 DengshenAnalytics），
// 也能 require 进 Node 做单元测试。所有估算都只依据用户本人浏览器里读到的数据和用户自己填的数字。
(function(root,factory){
 const api=factory();
 if(typeof module==='object'&&module.exports)module.exports=api;
 else root.DengshenAnalytics=api;
})(typeof globalThis!=='undefined'?globalThis:this,function(){
 'use strict';
 const MIN=60000,HOUR=3600000,DAY=86400000;

 // ---------- 存储键与默认设置 ----------
 const KEYS=Object.freeze({
  posts:'dsAnalyticsPostsV1',       // 本人原创帖：id -> 记录
  watch:'dsAnalyticsWatchV1',       // 他人帖子快照（流速、雷达、圈层热点，不计入本人统计）
  ledger:'dsAnalyticsLedgerV1',     // 创作者数据：认证曝光快照、收益记录、周期记录
  settings:'dsAnalyticsSettingsV1',
  diag:'dsAnalyticsDiagV1',
  me:'dsAnalyticsMeV1',
  ui:'dsAnalyticsUiV1',             // 悬浮框状态：收起/展开、当前分页             // 本机登录的 X 账号（小写，不含 @）
 });
 const DEFAULT_SETTINGS=Object.freeze({
  // X 官方 Original Content Rewards 门槛（help.x.com/using-x/original-content-rewards）：
  // 近 90 天来自认证用户的主页时间线曝光 ≥ 500,000（回复不算），认证粉丝 ≥ 500。
  targetImpressions:500000,
  targetFollowers:500,
  // 以下两个比例是估算假设，不是 X 公布的数字；有收益记录后会被「个人千次单价」校准吸收。
  verifiedShare:0.10,   // 帖子曝光里来自认证用户（且计入收益）的比例
  replyShare:0.15,      // 曝光里发生在回复上的比例（回复不计收益）
  manualRpm:null,       // 仅保留旧设置兼容；账号收益预估不读取手填单价
  // 只保留旧配置兼容；账号发放日期不再使用全局锚点。
  cycleAnchorEnd:Date.UTC(2026,8,23),
  rewardsStart:null,     // 开通日（UTC）；首期采用整天估算，X 未提供精确计费时刻
  velocity:{sprout:500,rocket:3000,fire:10000,windowHours:24,minViews:100},
  scanMaxScreens:40,
 });
 const clamp01=n=>Number.isFinite(n)?Math.min(1,Math.max(0,n)):0;
 const num=(v,d)=>Number.isFinite(v)?v:d;
 function mergeSettings(saved){
  const s=saved&&typeof saved==='object'?saved:{},d=DEFAULT_SETTINGS;
  const v=s.velocity&&typeof s.velocity==='object'?s.velocity:{};
  return {
   targetImpressions:Number.isFinite(s.targetImpressions)&&s.targetImpressions>0?s.targetImpressions:d.targetImpressions,
   targetFollowers:Number.isFinite(s.targetFollowers)&&s.targetFollowers>0?s.targetFollowers:d.targetFollowers,
   verifiedShare:clamp01(num(s.verifiedShare,d.verifiedShare)),
   replyShare:clamp01(num(s.replyShare,d.replyShare)),
   manualRpm:Number.isFinite(s.manualRpm)&&s.manualRpm>0?s.manualRpm:null,
   cycleAnchorEnd:Number.isSafeInteger(s.cycleAnchorEnd)?s.cycleAnchorEnd:d.cycleAnchorEnd,
   rewardsStart:Number.isSafeInteger(s.rewardsStart)?s.rewardsStart:null,
   velocity:{
    sprout:num(v.sprout,d.velocity.sprout),rocket:num(v.rocket,d.velocity.rocket),fire:num(v.fire,d.velocity.fire),
    windowHours:num(v.windowHours,d.velocity.windowHours),minViews:num(v.minViews,d.velocity.minViews),
   },
   scanMaxScreens:Math.min(200,Math.max(5,Math.round(num(s.scanMaxScreens,d.scanMaxScreens)))),
  };
 }

 // ---------- 数字解析 ----------
 const UNIT={k:1e3,m:1e6,b:1e9,w:1e4,'万':1e4,'萬':1e4,'亿':1e8,'億':1e8};
 // 整段文字就是一个计数：1,234 / 1.2K / 3.4万 / 12M
 function parseCount(text){
  const s=String(text??'').normalize('NFKC').replace(/[\s ]/g,'').replace(/\+$/,'');
  const m=s.match(/^(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d+))?([kKmMbBwW万萬亿億])?$/);
  if(!m)return null;
  const base=Number(m[1].replace(/,/g,'')+(m[2]?'.'+m[2]:''));
  const n=Math.round(base*(UNIT[(m[3]||'').toLowerCase()]||UNIT[m[3]]||1));
  return Number.isSafeInteger(n)?n:null;
 }
 // aria-label 里的第一个数字："1,234 Likes. Like" / "3.4万 次查看"。没有数字返回 null。
 function countInLabel(label){
  const s=String(label??'').normalize('NFKC');
  const m=s.match(/(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d+))?\s*([kKmMbBwW万萬亿億])?/);
  if(!m)return null;
  return parseCount(m[0]);
 }
 // 帖子 ID 内含发布时间（雪花 ID）。
 function postTime(id){
  if(!/^\d{10,20}$/.test(String(id)))return null;
  try{return Number((BigInt(id)>>22n)+1288834974657n);}catch{return null;}
 }

 // ---------- 读取一张帖子卡 ----------
 // 选择器沿用灯神已有模块（删帖管理、互动）在真实 X 页面上验证过的那一套。
 const own=(article,selector)=>[...article.querySelectorAll(selector)].filter(n=>{
  if(n.closest('article')!==article||n.closest('[data-testid="quoteTweet"],[hidden],[inert],[aria-hidden="true"]'))return false;
  // X also renders an embedded quote as a non-anchor link with its own
  // author and time. It must not compete with the outer post's timestamp.
  const quote=n.closest('div[role="link"]');
  return !quote||!article.contains(quote)||!quote.querySelector('[data-testid="User-Name"] time');
 });
 function metricOf(article,selectors){
  const nodes=own(article,selectors);
  if(nodes.length!==1)return nodes.length===0?null:undefined; // undefined = 不唯一，放弃
  const label=nodes[0].getAttribute('aria-label')||nodes[0].textContent||'';
  const n=countInLabel(label);
  return n===null?0:n;   // X 在 0 的时候不显示数字
 }
 function viewsOf(article,id){
  const links=own(article,'a[href*="/analytics"]').filter(n=>{
   const path=n.getAttribute('href').split(/[?#]/)[0];
   return path.match(/^\/\w{1,15}\/status\/(\d+)\/analytics\/?$/)?.[1]===id;
  });
  if(links.length!==1)return {};
  const a=links[0],label=a.getAttribute('aria-label'),text=a.textContent;
  const reading=(views,s)=>({views,viewSource:/\d\s*(?:[kmbw](?![a-z])|[万萬亿億+]|\.\d+\s*[kmbw万萬亿億])/i.test(s.normalize('NFKC'))?'rounded':'page'});
  const byLabel=countInLabel(label),byText=parseCount(text);
  const first=byLabel===null?null:reading(byLabel,label);
  const second=byText===null?null:reading(byText,text);
  return first?.viewSource==='page'?first:second??first??{};
 }
 // On the semantic layout, read only the outer post's explicitly labelled
 // counts. Missing counters are unknown; a quote must never supply a metric.
 function postCounts(card){
  const group=globalThis.DengshenXRead?.postGroup(card);
  const label=group?.getAttribute('aria-label')?.normalize('NFKC');
  if(!label)return {};
  const counts={};
  for(const item of label.matchAll(/(\d[\d,.]*\s*(?:[KMB]|万|萬|亿|億)?)\s*(?:个|條|条|個|次)?\s*(点赞|喜欢|喜歡|likes?\b|回复|回覆|repl(?:y|ies)\b|转帖|转发|轉發|reposts?\b|书签|書籤|收藏|bookmarks?\b|浏览|瀏覽|查看|观看|views?\b)/gi)){
   const n=parseCount(item[1]);if(n===null)continue;
   const key=/^(点赞|喜欢|喜歡|like)/i.test(item[2])?'likes':/^(回复|回覆|repl)/i.test(item[2])?'replies':
    /^(转帖|转发|轉發|repost)/i.test(item[2])?'reposts':/^(书签|書籤|收藏|bookmark)/i.test(item[2])?'bookmarks':'views';
   counts[key]=key in counts?null:n;
   if(key==='views')counts.viewSource=/[KMB万萬亿億]/i.test(item[1])?'rounded':'page';
  }
  return counts;
 }
 const REPOST_WORDS=/(reposted|转帖|轉發|轉推|转推|リポスト)/i;
 // 返回 {id,author,text,createdAt,views,likes,replies,reposts,bookmarks,kind,isRepost} 或 null
 function readCard(article){
  if(!article||article.nodeType!==1)return null;
  if(article.querySelector('article'))return null;   // 嵌套卡（引用）不当主卡读
  // 新版 X 没有 time 和 tweetText，必须由同一层帖子提供作者、链接和正文。
  // 共享识别器判断不明确时不要再从引用卡或正文内的链接猜测。
  const read=globalThis.DengshenXRead;
  let link;
  if(read)link=read.permalink(article);
  else{
   const times=own(article,'time');
   if(times.length!==1)return null;
   link=times[0].closest('a[href]');
  }
  const href=link?.getAttribute('href')?.split(/[?#]/)[0]||'';
  const route=href.match(/^\/([A-Za-z0-9_]{1,15})\/status\/(\d+)\/?$/);
  if(!route)return null;
  const social=article.querySelector('[data-testid="socialContext"]')?.textContent||'';
  const body=read?read.text(article):own(article,'[data-testid="tweetText"]')[0];
  const fullText=String(body?.innerText||body?.textContent||'').replace(/\s+/g,' ').trim();
  const media=[...article.querySelectorAll('[data-testid="tweetPhoto"],[data-testid="videoPlayer"],video,a[href*="/photo/"] img')].some(n=>
   n.closest('article')===article&&!n.closest('[role="link"]:not(a),[data-testid="quoteTweet"],[hidden],[aria-hidden="true"]'));
  const isArticle=!!article.querySelector('a[href*="/i/article/"],[data-testid="article-cover-image"]');
  const likes=metricOf(article,'[data-testid="like"],[data-testid="unlike"]');
  const replies=metricOf(article,'[data-testid="reply"]');
  const reposts=metricOf(article,'[data-testid="retweet"],[data-testid="unretweet"]');
  const bookmarks=metricOf(article,'[data-testid="bookmark"],[data-testid="removeBookmark"]');
  const summary=read&&!article.matches('[data-testid="tweet"]')?postCounts(article):{};
  const reading=viewsOf(article,route[2]);
  return {
   id:route[2],author:route[1].toLowerCase(),
   text:fullText.slice(0,200),len:Array.from(fullText).length,media,
   createdAt:read?read.createdAt(article):postTime(route[2]),
   views:reading.views??summary.views??null,viewSource:reading.viewSource??summary.viewSource,
   likes:likes??summary.likes??null,replies:replies??summary.replies??null,reposts:reposts??summary.reposts??null,bookmarks:bookmarks??summary.bookmarks??null,
   kind:isArticle?'article':'post',
   isRepost:REPOST_WORDS.test(social),
  };
 }

 // ---------- 本人帖子记录 ----------
 const SNAP_GAP=5*MIN,SNAP_MAX=36,FRESH=40*MIN;
 const validSample=s=>Array.isArray(s)&&Number.isSafeInteger(s[0])&&s[0]>0&&Number.isSafeInteger(s[1])&&s[1]>=0;
 const sourceRank={rounded:1,page:2,organic:3,public:4};
 const group=s=>s[2]==='page'?'public':s[2];
 // Keep actual observation times. Rounded text is a last resort, never
 // a baseline for a delta. Old untyped snapshots stay readable on upgrade.
 function appendSnap(list,s){
  if(!validSample(s))return;
  const [t,n,src]=s,last=list.at(-1);
  if(last){
   if(t<last[0]||t===last[0]&&(sourceRank[src]||0)<=(sourceRank[last[2]]||0))return;
   if(src==='rounded'&&(last[2]!=='rounded'||n<=last[1]))return;
   if(src==='page'&&((last[2]==='organic'||last[2]==='public')&&t-last[0]<SNAP_GAP||
      last[2]!=='rounded'&&n===last[1]))return;
   if(t===last[0])list.pop();
   const i=list.findLastIndex(p=>group(p)===group(s));
   if(i>=0&&n<list[i][1]){
    if(t===last[0])list.push(last);
    return;
   }
   // Compact bursts independently per counter, even when two tabs
   // alternate between the public timeline and analytics.
   if(i>0&&t-list[i][0]<SNAP_GAP){
    const j=list.findLastIndex((p,k)=>k<i&&group(p)===group(s));
    if(j>=0&&list[i][0]-list[j][0]<SNAP_GAP)list.splice(i,1);
   }
  }
  list.push(src?[t,n,src]:[t,n]);
 }
 function addSnap(snaps,t,views,source='page'){
  const list=Array.isArray(snaps)?snaps.filter(validSample):[];
  appendSnap(list,[t,views,source]);
  return list.slice(-SNAP_MAX);
 }
 function mergeSnaps(a,b){
  const list=[],rows=[a,b].flatMap(s=>Array.isArray(s)?s.filter(validSample):[]);
  rows.sort((x,y)=>x[0]-y[0]||(sourceRank[y[2]]||0)-(sourceRank[x[2]]||0)||y[1]-x[1]);
  for(const [t,n,src] of rows)appendSnap(list,[t,n,Object.hasOwn(sourceRank,src)?src:undefined]);
  return list.slice(-SNAP_MAX);
 }
 function mergePost(old,row,now){
  const prev=old&&typeof old==='object'?old:{};
  const keep=(a,b)=>Number.isFinite(a)?a:Number.isFinite(b)?b:null;
  const src=row.src==='net'?(row.viewSource==='organic'?'organic':'public'):row.viewSource==='rounded'?'rounded':'page';
  const snaps=Array.isArray(row.snaps)?mergeSnaps(prev.snaps,row.snaps):addSnap(prev.snaps,now,row.views,src);
  const views=snaps.at(-1)?.[1]??keep(row.views,prev.views);
  return {
   id:row.id,account:row.author,text:row.text||prev.text||'',createdAt:row.createdAt??prev.createdAt??null,
   kind:row.kind==='article'||prev.kind==='article'?'article':'post',
   views,likes:keep(row.likes,prev.likes),replies:keep(row.replies,prev.replies),
   reposts:keep(row.reposts,prev.reposts),bookmarks:keep(row.bookmarks,prev.bookmarks),
   len:Number.isFinite(row.len)?row.len:prev.len??null,media:typeof row.media==='boolean'?row.media:prev.media??null,
   src:row.src==='net'||prev.src==='net'?'net':'page',
   firstSeen:Math.min(prev.firstSeen??now,now),lastSeen:Math.max(prev.lastSeen??now,now),snaps,
  };
 }
 function prunePosts(map,now,{maxPosts=2500,maxAgeDays=Infinity}={}){
  const entries=Object.values(map||{}).filter(p=>p&&p.id&&(p.createdAt===null||now-p.createdAt<=maxAgeDays*DAY));
  // Limit storage by count. A newly sampled old post must survive the next save.
  const seen=p=>p.snaps?.at?.(-1)?.[0]??p.lastSeen??p.createdAt??0;
  entries.sort((a,b)=>seen(b)-seen(a));
  return Object.fromEntries(entries.slice(0,maxPosts).map(p=>[p.id,p]));
 }
 function pruneWatch(map,now,{maxEntries=400,ttl=36*HOUR}={}){
  const entries=Object.entries(map||{}).filter(([,w])=>w&&now-w.s[w.s.length-1]?.[0]<=ttl);
  entries.sort((a,b)=>b[1].s[b[1].s.length-1][0]-a[1].s[a[1].s.length-1][0]);
  return Object.fromEntries(entries.slice(0,maxEntries));
 }

 // ---------- 曝光流速 ----------
 // Never subtract organic impressions from public views, or a rounded
 // abbreviation from either. Unlabelled 6.8 readings form a separate series.
 function postSeries(post){
  const samples=post.snaps;
  if(!Array.isArray(samples))return [];
  let i=samples.length-1;
  // Earlier builds appended identical DOM counts on idle sweeps. There is
  // no evidence of a new measurement until an independent source confirms it.
  while(i>0&&validSample(samples[i])&&!samples[i][2]&&!samples[i-1]?.[2]&&samples[i][1]===samples[i-1]?.[1])i--;
  const last=samples[i];
  if(!validSample(last)||last[0]<post.createdAt)return [];
  const series=[last];
  if(last[2]!=='rounded')for(i--;i>=0;i--){
   const s=samples[i];
   if(!validSample(s)||s[0]<post.createdAt||s[0]>=series[0][0])break;
   if(group(s)!==group(last))continue;
   if(s[1]>series[0][1])break;
   series.unshift(s);
  }
  return series;
 }
 function velocity(post,now,{windowHours=24,minViews=0,maxSampleAge=FRESH}={}){
  if(!post||!Number.isFinite(post.createdAt))return null;
  const ageHours=(now-post.createdAt)/HOUR;
  if(!(ageHours>0)||ageHours>windowHours)return null;
  const samples=postSeries(post),last=samples.at(-1);
  if(post.snaps?.length&&!last)return null;
  const [end,views,source]=last??[post.lastSeen??now,post.views];
  if(!validSample([end,views])||end>now||end<post.createdAt||now-end>maxSampleAge||views<minViews)return null;
  const info={ageHours,views,end,source,historical:now-end>FRESH};
  const full=hourDelta(samples,false);
  if(full)return {...info,...full,basis:'recent',minutes:60};
  const start=samples.find(([t])=>end-t<HOUR);
  if(start&&end-start[0]>=10*MIN){
   const elapsed=end-start[0];
   return {...info,perHour:(views-start[1])*HOUR/elapsed,basis:'recent',minutes:Math.floor(elapsed/MIN),approx:true};
  }
  const age=end-post.createdAt;
  return {...info,perHour:views*HOUR/Math.max(age,15*MIN),basis:'average',floor:age<15*MIN,approx:true};
 }
 // The feed and dashboard share the same measurement, not a display filter.
 // Only the independent timeline radar uses windowHours and minViews.
 const EXPOSURE_LIMIT=30,EXPOSURE_WINDOW=30*MIN,LIVE_MAX_AGE=15*MIN,EXPOSURE_POST_HOURS=72;
 const POST_MIN_SPAN=5*MIN,POST_TARGET_SPAN=10*MIN,EARLY_SPAN=2*MIN;
 function exposureVelocity(post,now=Date.now()){
  if(!Number.isSafeInteger(now)||!Number.isSafeInteger(post?.createdAt)||post.createdAt>=now||
     !Array.isArray(post.snaps))return null;
  // This is a wall-clock window, not a window ending at an old lastSeen.
  // Don't interpolate from outside it or infer growth from lifetime views.
  const cutoff=Math.max(post.createdAt,now-EXPOSURE_WINDOW),sources=new Map();
  for(const s of post.snaps){
   if(!validSample(s)||s[0]<cutoff||s[0]>now||s[2]==='rounded')continue;
   const key=group(s);
   if(!sources.has(key))sources.set(key,[]);
   sources.get(key).push(s);
  }
  // Keep the freshest complete source. Within it pick a real baseline
  // closest to ten minutes before the end (prefer shorter spans on ties).
  let pair=null,distance=Infinity;
  for(const snaps of sources.values()){
   if(snaps.length<2)continue;
   const series=postSeries({createdAt:post.createdAt,snaps});
   const last=series.at(-1);
   if(!last||pair&&last[0]<pair.end)continue;
   for(const [t,views] of series){
    const span=last[0]-t;
    if(span<POST_MIN_SPAN)break;
    const diff=Math.abs(span-POST_TARGET_SPAN);
    if(pair&&last[0]===pair.end&&(diff>distance||diff===distance&&t<=pair.start))continue;
    distance=diff;
    pair={start:t,end:last[0],delta:last[1]-views,views:last[1],source:last[2]};
   }
  }
  if(!pair)return null;
  const elapsed=pair.end-pair.start,perHour=pair.delta*HOUR/elapsed;
  if(!Number.isFinite(perHour)||perHour<0)return null;
  return {...pair,perHour,minutes:Number((elapsed/MIN).toFixed(1)),basis:'exposure',approx:true,
   ageHours:(now-post.createdAt)/HOUR};
 }
 // Display-only fallback for the on-post badge. Never use it to create
 // a new observation, feed the dashboard, or replace a measured zero.
 function timelineVelocity(post,now=Date.now()){
  const measured=exposureVelocity(post,now);
  if(measured)return measured;
  if(!Number.isSafeInteger(post?.createdAt)||post.createdAt>=now)return null;
  const sampled=postSeries(post).at(-1);
  if(post.snaps?.length&&!sampled)return null;
  const [end,views,source]=sampled??[post.lastSeen??now,post.views,post.viewSource];
  if(!validSample([end,views])||end>now||end<=post.createdAt)return null;
  const age=end-post.createdAt;
  return {basis:'average',end,views,source,perHour:views*HOUR/age,
   approx:true,ageHours:(now-post.createdAt)/HOUR,historical:now-end>FRESH};
 }
 // Home feed and hotspots: XGuru's public radar model (mileson/xguru, src/core/radar.js).
 // Never mix the score or the lifetime denominator into measured exposure.
 function homeHeat(post,now=Date.now()){
  if(!validSample([post?.createdAt,post?.views])||!Number.isSafeInteger(now)||post.createdAt>now)return null;
  const elapsed=now-post.createdAt,views=post.views;
  const perHour=views*HOUR/Math.max(6*MIN,elapsed);
  const fields=['likes','reposts','replies','bookmarks'];
  const counts=fields.map(key=>Number.isSafeInteger(post[key])&&post[key]>=0?post[key]:null);
  const [likes,shares,replies,saves]=counts.map(n=>n??0);
  const ratio=(n,d)=>d>0?n/d:0;
  const engagement=ratio(likes+shares+replies,views);
  const score=Math.round(40*clamp01(perHour/50000)+25*clamp01(engagement/.1)+
   20*clamp01(ratio(shares,likes)/.5)+15*clamp01(ratio(saves,likes)/.3));
  const level=perHour<1000?1:perHour<10000?2:3;
  return {basis:'home',perHour,level,score,partial:counts.includes(null),floor:elapsed<6*MIN};
 }
 function homeSpeedText(n){
  if(n<1000)return n>0&&n<1?'<1':String(Math.round(n));
  const large=n>=1e6,scaled=n/(large?1e6:1e3);
  return Number(scaled.toFixed(scaled<100?1:0))+(large?'M':'k');
 }
 // Explain the same score as the feed, without treating hidden counters as
 // measured zeroes. Saves affect the score but not the engagement rate.
 function speedInsight(post,now=Date.now()){
  const heat=homeHeat(post,now);
  if(!heat)return null;
  const {views,createdAt}=post;
  const [likes,reposts,replies,bookmarks]=['likes','reposts','replies','bookmarks'].map(k=>
   Number.isSafeInteger(post[k])&&post[k]>=0?post[k]:null);
  const rate=views>0&&![likes,reposts,replies].includes(null)?(likes+reposts+replies)/views:null;
  const pct=n=>Math.round(n/likes*100)+'%';
  let signal;
  if(likes>=5&&bookmarks/likes>=.35)signal='干货收藏型 · 藏赞比 '+pct(bookmarks);
  else if(likes>=5&&reposts/likes>=.28)signal='转发传播型 · 转赞比 '+pct(reposts);
  else if(likes>=5&&replies/likes>=.35)signal='讨论活跃型 · 评赞比 '+pct(replies);
  else if(views>=200&&rate>=.05)signal='高互动型 · 互动率 '+(rate*100).toFixed(1)+'%';
  else if(heat.perHour>=2000)signal='曝光增长快';
  else if(now-createdAt<2*HOUR)signal='发布初期';
  else signal='平稳扩散';
  return {...heat,views,likes,reposts,replies,bookmarks,rate,signal,hours:Math.max(.1,(now-createdAt)/HOUR)};
 }
 const isOriginal=(p,owner)=>!!p?.id&&!p.isReply&&!p.isRepost&&!p.isRetweet&&(!owner||String(p.account).toLowerCase()===owner);
 // Post age limits the two rankings only. Do not trim history, change the
 // 30-minute measurement window, or hide timeline badges on older posts.
 const inExposureBoard=(p,owner,now)=>isOriginal(p,owner)&&(!owner||/^\d{1,20}$/.test(String(p.id)))&&
  Number.isSafeInteger(p.createdAt)&&p.createdAt>0&&p.createdAt<=now&&now-p.createdAt<=EXPOSURE_POST_HOURS*HOUR;
 // Native search is a last resort for *known* originals missed by the
 // hidden profile. Only the account and time bounds enter the search URL.
 const SEARCH_SLICE=18;
 function searchGapPath(me,ids,now){
  if(typeof me!=='string'||!/^[a-z0-9_]{1,15}$/.test(me)||!Number.isSafeInteger(now)||
     !Array.isArray(ids)||!ids.length||ids.length>SEARCH_SLICE||new Set(ids).size!==ids.length)return '';
  const times=ids.map(id=>typeof id==='string'?postTime(id):null);
  if(times.some(t=>!Number.isSafeInteger(t)||t>now||now-t>EXPOSURE_POST_HOURS*HOUR))return '';
  const lo=Math.floor(Math.min(...times)/1000),hi=Math.floor(Math.max(...times)/1000)+1;
  const q='from:'+me+' -filter:replies -filter:retweets since_time:'+lo+' until_time:'+hi;
  return '/search?q='+encodeURIComponent(q)+'&src=typed_query&f=live';
 }
 function matchesGap(href,path){
  try{
   if(!path.startsWith('/search?'))return false;
   const u=new URL(href),expected=new URL(path,'https://x.com');
   return u.origin==='https://x.com'&&u.pathname==='/search'&&!u.hash&&!u.username&&!u.password&&
    [...u.searchParams].length===3&&['q','f','src'].every(k=>u.searchParams.get(k)===expected.searchParams.get(k));
  }catch{return false;}
 }
 function gapPost(p,me,now){
  return inExposureBoard(p,me,now)&&typeof p.id==='string'&&postTime(p.id)===p.createdAt&&
   !p.protected&&!p.private&&!p.isProtected&&!p.subscribersOnly;
 }
 // A single organic reading may not match the previous public baseline.
 // Revisit the profile until every known post has a fresh, usable pair.
 function needsPostRefresh(posts,me,now=Date.now()){
  return Object.values(posts||{}).some(p=>{
   if(!inExposureBoard(p,me,now))return false;
   const v=exposureVelocity(p,now);
   return !v||now-v.end>=POST_MIN_SPAN;
  });
 }
 // Both live boards are scoped to the signed-in account, never all cached posts.
 function exposureBoard(posts,now,owner){
  const rows=[],seen=new Set();
  let sampled=0;
  for(const p of Object.values(posts||{})){
   if(!inExposureBoard(p,owner,now)||seen.has(String(p.id)))continue;
   seen.add(String(p.id));
   if(Array.isArray(p.snaps)&&p.snaps.some(s=>validSample(s)&&s[0]>=Math.max(now-EXPOSURE_WINDOW,p.createdAt)&&s[0]<=now&&s[2]!=='rounded'))sampled++;
   const vel=exposureVelocity(p,now);
   if(vel&&now-vel.end<=LIVE_MAX_AGE)rows.push({p,vel});
  }
  const total=seen.size,measured=rows.length;
  rows.sort((a,b)=>b.vel.perHour-a.vel.perHour||b.vel.end-a.vel.end);
  return {rows:rows.slice(0,EXPOSURE_LIMIT),sampled,coverage:{total,measured,percent:total?Math.round(100*measured/total):null}};
 }
 function hotPostRows(state,now=Date.now()){
  return exposureList(state,now).rows;
 }
 function exposureRows(posts,now=Date.now(),{me=''}={}){
  return exposureBoard(posts,now,me.toLowerCase()).rows;
 }
 // Shared measured list for the dashboard and the dock. Account readings cannot
 // stand in for unavailable post samples, even during a content backoff.
 function exposureList(state,now=Date.now()){
  const me=typeof state?.me==='string'&&/^\w{1,15}$/.test(state.me)?state.me.toLowerCase():'';
  const {rows,coverage,sampled}=exposureBoard(me?state.posts:null,now,me);
  const {total,measured,percent}=coverage;
  const label=EXPOSURE_POST_HOURS+' 小时流速榜 · '+(total?'已测 '+measured+'/'+total+' · '+percent+'%':'暂无记录');
  if(rows.length)return {rows,label,coverage,empty:''};
  if(!me)return {rows,label,coverage,empty:'等待读取当前 X 账号。'};
  const sync=state.sync||{};
  const retry=sync.contentRetryAt??(sync.nextAt-sync.at>EXPOSURE_WINDOW?sync.nextAt:0);
  let empty=sampled?'已采样 '+sampled+' 条，等待间隔至少 5 分钟的同口径读数。':'等待单帖采样，需在 30 分钟内取得两次间隔至少 5 分钟的读数。';
  if(state.auto===false)empty='自动同步已关闭，暂无完整单帖流速。';
  else if(retry>now)empty=(sampled?empty:'')+'自动采样暂停，约 '+Math.ceil((retry-now)/MIN)+' 分钟后可重试。';
  else if(!sampled&&sync.contentPending&&sync.status==='running'&&now-sync.at<3*MIN)empty='正在同步单帖曝光…';
  return {rows,label,coverage,empty};
 }
 function speedCount(n){
  if(n>0&&n<1)return '<1';
  if(n>100&&Math.round(n)===100){
   const rounded=Number(n.toFixed(2));
   return rounded>100?String(rounded):'>100';
  }
  return Math.round(n).toLocaleString('en-US');
 }
 function velocityLabel(v){
  if(v.basis==='exposure')return v.minutes+' 分钟折算';
  if(v.basis==='average')return v.floor?'新帖估算':'发布均速';
  if(v.minutes<60)return '近 '+v.minutes+' 分钟折算';
  return v.approx?'近 1 小时插值':'近 1 小时';
 }
 function velocityTitle(v){
  if(v.basis==='exposure'){
   const clock=ms=>new Date(ms).toLocaleTimeString('zh-CN',{hour:'2-digit',minute:'2-digit',hour12:false});
   return '近 30 分钟 · '+clock(v.start)+'–'+clock(v.end)+' · 新增 '+v.delta.toLocaleString('en-US')+
    (v.source==='organic'?' 次自然曝光':' 次曝光')+' · '+(v.perHour?'≈':'')+speedCount(v.perHour)+'/h';
  }
  const time=new Date(v.end).toLocaleString('zh-CN',{...(v.historical?{year:'numeric',month:'2-digit',day:'2-digit'}:{}),hour:'2-digit',minute:'2-digit',hour12:false});
  const kind=v.source==='organic'?'自然曝光':v.source==='rounded'?'页面缩写':'曝光';
  return '截至 '+time+' · '+velocityLabel(v)+(v.floor?'（按至少 15 分钟）':'')+
   ' · '+kind+' '+(v.approx?'≈':'')+speedCount(v.perHour)+'/h';
 }
 // 0 无 / 1 嫩芽 / 2 火箭 / 3 火焰
 function heatLevel(perHour,t=DEFAULT_SETTINGS.velocity){
  if(!Number.isFinite(perHour))return 0;
  return perHour>=t.fire?3:perHour>=t.rocket?2:perHour>=t.sprout?1:0;
 }
 // 雷达只读取时间线快照，不把他人帖子并入个人统计。ID 始终按字符串处理。
 function radarPosts(state,now=Date.now()){
  const {velocity:v}=mergeSettings(state.settings),rows=[];
  const handle=a=>typeof a==='string'?a.trim().replace(/^@/,''):'';
  const me=handle(state.me).toLowerCase();
  for(const [id,w] of Object.entries(state.watch||{})){
   const author=handle(w?.a);
   if(!/^\d{5,20}$/.test(id)||!/^\w{1,15}$/.test(author)||
      author.toLowerCase()===me||Object.hasOwn(state.posts||{},id))continue;
   const last=Array.isArray(w.s)&&w.s.at(-1);
   if(!validSample(last)||last[0]<w.c||last[0]>now)continue;
   const views=last[1],vel=velocity({createdAt:w.c,views,snaps:w.s},now,v);
   if(!vel)continue;
   const level=heatLevel(vel.perHour,v);
   if(level)rows.push({id,author,text:typeof w.x==='string'?w.x:'',createdAt:w.c,views,vel,level});
  }
  return rows.sort((a,b)=>b.vel.perHour-a.vel.perHour||b.createdAt-a.createdAt).slice(0,30);
 }

 // 24 小时圈层热点。只读有归属的独立快照，不混用旧雷达的曝光记录。
 const topicNoise=new Set((
  '一个 一些 一种 不是 什么 以后 他们 但是 你们 你的 其实 只是 可以 因为 如果 就是 已经 怎么 我们 我的 所以 这个 这里 还是 那个 这样 现在 自己 没有 觉得 真的 可能 一下 今天 时候 '+
  'about all also and are as at be been but by can could do for from get had has have here his how if in into is it its just me more my new not of on one or our out so than that the their them then there these they this to up us was we were what when which who why will with would you your '+
  'http https www com'
 ).split(' '));
 const topicBody=text=>typeof text==='string'?text.replace(/https?:\/\/\S+|@[a-z0-9_]+/gi,' ').trim():'';
 function topicWords(body){
  const words=new Set();
  const add=word=>{if(!topicNoise.has(word))words.add(word);};
  for(const word of body.toLowerCase().match(/[a-z][\w+-]{1,20}/g)||[])add(word);
  for(const run of body.match(/[\u4e00-\u9fff]{2,}/g)||[]){
   if(run.length===4)add(run);
   for(let i=0;i+1<run.length;i++){
    add(run.slice(i,i+2));
    if(i+2<run.length)add(run.slice(i,i+3));
   }
  }
  return words;
 }
 function mostlyChinese(body){
  const han=body.match(/[\u4e00-\u9fff]/g)?.length||0;
  return han>=6||han*3>=(body.match(/[A-Za-z]/g)?.length||0);
 }
 function creatorTopics(posts,me){
  const samples=Object.values(posts||{}).filter(p=>
   typeof p?.account==='string'&&isOriginal(p,me)&&!p.isRetweet&&(!p.kind||p.kind==='post'||p.kind==='article')&&
   Number.isSafeInteger(p.views)&&p.views>=0&&typeof p.text==='string'&&p.text.trim().length>=8
  ).sort((a,b)=>b.views-a.views).slice(0,15);
  const counts=new Map();
  let chinese=0;
  samples.forEach((p,rank)=>{
   const body=topicBody(p.text);
   if(mostlyChinese(body))chinese++;
   for(const word of topicWords(body))counts.set(word,(counts.get(word)||0)+15-rank);
  });
  const weights=new Map([...counts].sort((a,b)=>b[1]-a[1]).slice(0,48));
  return {weights,chinese:2*chinese>=samples.length,sampleCount:samples.length};
 }
 function topicMatch(hot,profile){
  if(!profile.weights.size)return {matchScore:0,isHighMatch:false,matchedTerms:[]};
  const original=topicBody(hot.text),translation=topicBody(hot.translatedText);
  const matchedTerms=[];
  let weight=0;
  for(const word of topicWords(original+' '+translation)){
   if(!profile.weights.has(word))continue;
   weight+=profile.weights.get(word);
   // 同一短语的子串不作为多条命中理由，重复关键词只计一次。
   if(matchedTerms.length<4&&matchedTerms.every(t=>!t.includes(word)&&!word.includes(t)))matchedTerms.push(word);
  }
  const bonus=weight&&mostlyChinese(translation||original)===profile.chinese?12:0;
  const matchScore=Math.min(100,Math.round(7*weight/5)+bonus);
  return {matchScore,isHighMatch:matchScore>=24||matchedTerms.length>=2,matchedTerms};
 }
 function hotspots(state,now=Date.now()){
  const handle=s=>typeof s==='string'?s.trim().match(/^@?(\w{1,15})$/)?.[1]||'':'';
  const me=handle(state?.me).toLowerCase();
  if(!me||!Number.isSafeInteger(now))return {items:[],sampleCount:0};
  const profile=creatorTopics(state.posts,me),items=[];
  for(const [id,w] of Object.entries(state.watch||{})){
   const hot=w?.hot,createdAt=w?.c,author=handle(w?.a);
   if(!hot||handle(hot.owner).toLowerCase()!==me||!author||author.toLowerCase()===me||
      !/^\d{5,20}$/.test(id)||Object.hasOwn(state.posts||{},id))continue;
   if(!Number.isSafeInteger(createdAt)||createdAt<now-DAY||!validSample([hot.at,hot.views])||
      hot.views<500||createdAt>hot.at||hot.at>now||
      typeof hot.text!=='string'||!hot.text.trim())continue;
   const heat=homeHeat({...hot,createdAt},now);
   if(!heat)continue;
   const {perHour,score,partial}=heat;
   items.push({id,author,createdAt,text:hot.text.trim(),views:hot.views,perHour,score,partial,...topicMatch(hot,profile)});
  }
  // 高匹配仅给排序加权，不能抬高展示的流速或热度分。
  const priority=row=>row.perHour*(row.isHighMatch?115:100);
  items.sort((a,b)=>priority(b)-priority(a)||b.score-a.score||b.createdAt-a.createdAt);
  return {items:items.slice(0,40),sampleCount:profile.sampleCount};
 }
 const LEVEL_ICON=['','🌱','🚀','🔥'];
 const LEVEL_NAME=['平稳','嫩芽','火箭','火焰'];
 // 流速：同一枚图标用于时间线、浮窗和分析表格。级别越高，线段越陡、
 // 尾柱越长；即使不辨颜色也能看到变化。只有实际渲染时才需要 DOM。
 const SPEED_MARKS=[
  ['M2.3 13.8 8.1 10.1 12.4 12.4 21 7.1 M15.4 5.8 21 7.1 19.7 12.7',16.6,'#68798b','#273c52','#a4b6c8','#ffffff'],
  ['M2.3 14.9 8.1 9.9 12.4 12.5 21 6 M15.2 5.2 21 6 20.2 11.8',15.6,'#109470','#00624f','#43d7ac','#affece'],
  ['M2.3 16 8.1 9.6 12.4 12.6 21 4.5 M15 4.4 21 4.5 20.9 10.5',14.6,'#008aba','#1551b0','#51aeff','#acf7ff'],
  ['M2.3 17 8.4 9.5 12.8 12.7 20.2 3.2 M14.3 4 20.2 3.2 21 9.1',13.6,'#e46019','#ba2520','#ffcb79','#ff6054']
 ];
 let speedSerial=0;
 function velocityIcon(level,size=18){
  const [line,tip,paperA,paperB,glassA,glassB]=SPEED_MARKS[level]||SPEED_MARKS[0];
  const svg=(tag,attrs)=>{
   const n=document.createElementNS('http://www.w3.org/2000/svg',tag);
   for(const [key,value] of Object.entries(attrs))n.setAttribute(key,String(value));
   return n;
  };
  // SVG paint servers must be unique when multiple rows share a document.
  const id='ds-trend-'+level+'-'+(++speedSerial);
  const icon=svg('svg',{class:'ds-speed-trend',width:size,height:size,viewBox:'0 0 24 24',
   fill:'none','stroke-linecap':'round','stroke-linejoin':'round','aria-hidden':'true',focusable:'false'});
  const defs=svg('defs',{}),paint=svg('linearGradient',{id,gradientUnits:'userSpaceOnUse',x1:3,y1:19,x2:21,y2:4});
  for(const [offset,paper,glass] of [[0,paperA,glassA],[1,paperB,glassB]]){
   const stop=svg('stop',{offset,'stop-color':'currentColor'});
   stop.style.stopColor='light-dark('+paper+','+glass+')';
   paint.append(stop);
  }
  defs.append(paint);
  const stroke='url(#'+id+') currentColor';
  icon.append(defs,
   svg('path',{d:'M7.2 20v-1.5 M12.8 20v-3 M18.4 20V'+tip,stroke,'stroke-width':2.3,'stroke-opacity':.68}),
   svg('path',{d:line,stroke,'stroke-width':2.45}));
  return icon;
 }


 // ---------- Top N ----------
 const engagements=p=>(p.likes||0)+(p.replies||0)+(p.reposts||0)+(p.bookmarks||0);
 // sortBy: 'views' | 'rate'（互动率 = 互动数 / 曝光，曝光少于 minViewsForRate 的不参与）
 function topPosts(posts,{now,days=7,sortBy='views',kind='all',limit=10,minViewsForRate=100}={}){
  const since=now-days*DAY;
  const rows=Object.values(posts||{}).filter(p=>p&&Number.isFinite(p.createdAt)&&p.createdAt>=since&&p.createdAt<=now+HOUR&&
   (kind==='all'||p.kind===kind)&&Number.isFinite(p.views));
  const withRate=rows.map(p=>({...p,rate:p.views>0?engagements(p)/p.views:0}));
  const pool=sortBy==='rate'?withRate.filter(p=>p.views>=minViewsForRate):withRate;
  pool.sort((a,b)=>sortBy==='rate'?b.rate-a.rate||b.views-a.views:b.views-a.views||b.rate-a.rate);
  return {rows:pool.slice(0,limit),considered:rows.length};
 }

 // ---------- 周期与收益 ----------
 const CYCLE_DAYS=14;
 function cycleFor(now,anchorEnd){
  const len=CYCLE_DAYS*DAY,k=Math.floor((now-anchorEnd)/len)+1,end=anchorEnd+k*len,start=end-len;
  return {start,end,elapsedDays:(now-start)/DAY,daysLeft:(end-now)/DAY,index:k};
 }
 function previousCycles(now,anchorEnd,count){
  const cur=cycleFor(now,anchorEnd),len=CYCLE_DAYS*DAY,out=[];
  for(let i=1;i<=count;i++)out.push({start:cur.start-i*len,end:cur.end-i*len});
  return out;
 }
 function monetizable(totalViews,{verifiedShare,replyShare}){
  return Math.max(0,totalViews||0)*clamp01(verifiedShare)*(1-clamp01(replyShare));
 }
 // 周期内发布的本人帖子的累计曝光（近似：不含老帖在本周期内的新增曝光）。
 function viewsInWindow(posts,start,end){
  let total=0,count=0;
  for(const p of Object.values(posts||{})){
   if(p&&Number.isFinite(p.createdAt)&&p.createdAt>=start&&p.createdAt<end&&Number.isFinite(p.views)){total+=p.views;count++;}
  }
  return {total,count};
 }
 // 旧版离线估算工具，保留接口兼容。账号预估只用 previousPricing 的认证日线。
 // payout: {endMs, amount(USD), impr?(该周期X分析页里的总曝光，可选)}；cycles: {endMs:{views}} 为周期结束时记下的帖子曝光。
 function calibrateRpm(payouts,cycles,settings,{limit=3}={}){
  const s=mergeSettings(settings),rows=[];
  const sorted=[...(payouts||[])].filter(p=>p&&Number.isFinite(p.endMs)&&Number.isFinite(p.amount)&&p.amount>=0).sort((a,b)=>b.endMs-a.endMs);
  for(const p of sorted){
   const base=Number.isFinite(p.impr)&&p.impr>0?p.impr:cycles?.[p.endMs]?.views;
   const m=monetizable(base,s);
   if(!(m>0))continue;
   rows.push({endMs:p.endMs,amount:p.amount,monetizable:m,rpm:p.amount/(m/1000),source:Number.isFinite(p.impr)&&p.impr>0?'manual':'posts'});
   if(rows.length>=limit)break;
  }
  if(!rows.length)return {rpm:null,used:0,rows:[]};
  const amount=rows.reduce((n,r)=>n+r.amount,0),m=rows.reduce((n,r)=>n+r.monetizable,0);
  return {rpm:amount/(m/1000),used:rows.length,rows};
 }
 // 本周期已赚水位与整期预估。accruedViews：本周期内发布的帖子累计曝光；overrideTotal：用户填的本周期总曝光。
 function estimateCycle({accruedViews,overrideTotal=null,cycle,now,settings,rpm}){
  const s=mergeSettings(settings);
  const days=(cycle.end-cycle.start)/DAY;
  const elapsed=Math.min(days,Math.max(0,(now-cycle.start)/DAY));
  const sourceViews=Number.isFinite(overrideTotal)&&overrideTotal>=0?overrideTotal:accruedViews;
  const projectedViews=elapsed>=1?sourceViews/elapsed*days:null;
  const earnedM=monetizable(sourceViews,s);
  const projM=projectedViews===null?null:monetizable(projectedViews,s);
  const hasRate=Number.isFinite(rpm)&&rpm>=0;
  const rate=hasRate?rpm:s.manualRpm;
  const money=m=>m===null||rate===null?null:m/1000*rate;
  return {
   rpm:rate,rpmSource:hasRate?'calibrated':s.manualRpm?'manual':null,
   elapsedDays:elapsed,daysLeft:Math.max(0,days-elapsed),
   accruedViews:sourceViews,monetizableSoFar:earnedM,earnedSoFar:money(earnedM),
   projectedViews,projectedMonetizable:projM,projectedEarnings:money(projM),
   perDayMonetizable:elapsed>=1?earnedM/elapsed:null,
  };
 }

 // ---------- 达标倒计时 ----------
 // history: [{t,impr90}] 认证曝光(90天)快照，按时间升序或乱序都可。
 function qualification({impr90,followers,settings,history=[],fallbackDaily=null,now}){
  const s=mergeSettings(settings);
  const pct=Number.isFinite(impr90)?Math.min(1,impr90/s.targetImpressions):null;
  const remaining=Number.isFinite(impr90)?Math.max(0,s.targetImpressions-impr90):null;
  const snaps=[...history].filter(h=>h&&Number.isFinite(h.t)&&Number.isFinite(h.impr90)).sort((a,b)=>a.t-b.t);
  let rate=null,basis=null;
  if(snaps.length>=2){
   const last=snaps[snaps.length-1];
   const base=snaps.find(h=>h.t>=last.t-30*DAY&&last.t-h.t>=3*DAY);
   if(base){rate=(last.impr90-base.impr90)/((last.t-base.t)/DAY);basis='snapshots';}
  }
  if((rate===null||rate<=0)&&Number.isFinite(fallbackDaily)&&fallbackDaily>0){rate=fallbackDaily;basis='posts';}
  let etaDays=null,etaAt=null;
  if(remaining===0){etaDays=0;etaAt=now;}
  else if(remaining!==null&&rate>0){etaDays=remaining/rate;etaAt=now+etaDays*DAY;}
  const followersPct=Number.isFinite(followers)?Math.min(1,followers/s.targetFollowers):null;
  const followersLeft=Number.isFinite(followers)?Math.max(0,s.targetFollowers-followers):null;
  return {
   target:s.targetImpressions,impr90:Number.isFinite(impr90)?impr90:null,pct,remaining,
   dailyRate:rate,rateBasis:basis,etaDays,etaAt,
   followersTarget:s.targetFollowers,followers:Number.isFinite(followers)?followers:null,followersPct,followersLeft,
   met:remaining===0&&(followersLeft===0||followersLeft===null),
   impressionsMet:remaining===0,
  };
 }

 // ---------- 从 X 创作者相关页面的文字里找数字 ----------
 // 版面我们看不到，所以按文字标签找：标签所在行或随后两行里的第一个数字。找不到就什么都不返回。
 const LABELS={
  impr90:[/home\s*timeline.*impressions.*verified|verified.*impressions|verified\s*home\s*timeline|认证(?:用户)?.*(?:曝光|展示|浏览|查看)|認證.*(?:曝光|展示|瀏覽|查看)/i],
  followers:[/verified\s*followers|认证(?:关注者|粉丝|用户关注)|認證.*(?:追蹤者|粉絲|關注者)/i],
 };
 function extractCreatorStats(text){
  const lines=String(text||'').split(/\r?\n/).map(l=>l.trim()).filter(Boolean);
  const out={};
  const firstNumber=(chunk,skip)=>{
   for(const m of chunk.matchAll(/(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d+))?\s*([kKmMbBwW万萬亿億])?/g)){
    const n=parseCount(m[0]);
    if(n!==null&&!skip.has(n))return n;
   }
   return null;
  };
  for(const [field,patterns] of Object.entries(LABELS)){
   const skip=new Set(field==='impr90'?[90,500000,500]:field==='followers'?[500]:[]);
   for(let i=0;i<lines.length&&out[field]===undefined;i++){
    if(!patterns.some(re=>re.test(lines[i])))continue;
    for(const chunk of [lines[i],lines[i+1]||'',lines[i+2]||'']){
     const n=firstNumber(chunk,skip);
     if(n!==null){out[field]=n;break;}
    }
   }
  }
  return out;
 }


 // ---------- 每日曝光（按已观测到的累计曲线插值） ----------
 // 每条帖子的累计曝光看成一条曲线：发布时为 0，经过每次读数，最后一次读数后保持不变。
 // 发布到第一次读数之间没有数据：帖子的曝光大多集中在头一天，这段按「先快后慢」的曲线分摊（时间常数 18 小时），
 // 读数与读数之间按直线。某天的曝光 = 所有帖子在当天结束与开始时累计值之差。只算本人原创帖；读数越勤越准。
 const EARLY_TAU=18*HOUR;
 const early=(dt)=>1-Math.exp(-dt/EARLY_TAU);
 function curveAt(post,t){
  if(!Number.isFinite(post.createdAt)||t<=post.createdAt)return 0;
  const pts=[[post.createdAt,0],...(post.snaps||[]).filter(s=>s[0]>post.createdAt)];
  if(!post.snaps?.length&&Number.isFinite(post.views)&&Number.isFinite(post.lastSeen))pts.push([post.lastSeen,post.views]);
  let prev=pts[0];
  for(let i=1;i<pts.length;i++){
   const p=pts[i],v=Math.max(prev[1],p[1]);
   if(t<=p[0]){
    if(i===1){const c=post.createdAt;return v*early(t-c)/(early(p[0]-c)||1);}
    const f=(t-prev[0])/(p[0]-prev[0]||1);return prev[1]+(v-prev[1])*f;
   }
   prev=[p[0],v];
  }
  return prev[1];
 }
 // dayStarts: 升序的每天 0 点（本地时区由调用方决定）；返回每天的曝光数组
 function dailyImpressions(posts,dayStarts,now){
  const list=Object.values(posts||{}).filter(p=>p&&Number.isFinite(p.createdAt));
  return dayStarts.map((start,i)=>{
   const end=Math.min(dayStarts[i+1]??start+DAY,now);
   if(end<=start)return 0;
   let sum=0;for(const p of list)if(p.createdAt<end)sum+=curveAt(p,end)-curveAt(p,start);
   return Math.max(0,Math.round(sum));
  });
 }
 function localDayStarts(now,count){
  const d=new Date(now);d.setHours(0,0,0,0);
  const out=[];for(let i=count-1;i>=0;i--){const x=new Date(d);x.setDate(d.getDate()-i);out.push(x.getTime());}
  return out;
 }

 // ---------- Top 帖子的共同点 ----------
 function insights(top,all){
  const ids=new Set(top.map(p=>p.id)),rest=all.filter(p=>!ids.has(p.id)&&Number.isFinite(p.views));
  if(top.length<3)return [];
  const avg=(arr,f)=>{const v=arr.map(f).filter(Number.isFinite);return v.length?v.reduce((a,b)=>a+b,0)/v.length:null;};
  const out=[];
  const lt=avg(top,p=>p.len),lr=avg(rest,p=>p.len);
  if(lt!==null)out.push(`平均 ${Math.round(lt)} 字`+(lr!==null&&rest.length>=3?`（其他帖子 ${Math.round(lr)} 字）`:''));
  const known=top.filter(p=>typeof p.media==='boolean');
  if(known.length>=3){
   const mt=known.filter(p=>p.media).length;
   const withM=rest.filter(p=>p.media===true),without=rest.filter(p=>p.media===false);
   const vm=avg(withM,p=>p.views),vn=avg(without,p=>p.views);
   let s=`${mt}/${known.length} 条带图或视频`;
   if(vm&&vn&&withM.length>=3&&without.length>=3)s+=vm>=vn?`；整体看带图帖平均曝光是纯文字的 ${(vm/vn).toFixed(1)} 倍`:`；整体看纯文字帖平均曝光是带图帖的 ${(vn/vm).toFixed(1)} 倍`;
   out.push(s);
  }
  const hours=top.filter(p=>Number.isFinite(p.createdAt)).map(p=>new Date(p.createdAt).getHours());
  if(hours.length>=3){
   const buckets=[[6,11,'上午'],[11,14,'中午'],[14,18,'下午'],[18,23,'晚上'],[23,30,'深夜']];
   const name=h=>{const x=h<6?h+24:h;return (buckets.find(([a,b])=>x>=a&&x<b)||[0,0,'深夜'])[2];};
   const count={};for(const h of hours)count[name(h)]=(count[name(h)]||0)+1;
   const [best,n]=Object.entries(count).sort((a,b)=>b[1]-a[1])[0];
   if(n>=2)out.push(`${n} 条发在${best}`);
  }
  return out;
 }

 // ---------- 从 X 创作者/收益接口的数字里挑认证曝光、认证粉丝、总曝光 ----------
 // leaves: [[路径, 值]]。X 没有公开这些接口的格式，这里按字段名找；挑不出来就不返回，绝不猜数字。
 // 只看路径最后一段：门槛、目标、比例、日期之类的数字不是我们要的
 const SKIP_PATH=/threshold|target|goal|required|requirement|minimum|maximum|limit|percent|ratio|progress|remaining|timestamp|version|(?:^|_)(?:min|max|rate|pct|date|days?|time|ms|secs?)$/i;
 function pickCreatorMetrics(leaves){
  const rows=(leaves||[]).filter(l=>Array.isArray(l)&&typeof l[0]==='string'&&Number.isFinite(l[1])&&l[1]>=0&&!SKIP_PATH.test(l[0].split('.').pop()));
  const best=(re,not)=>{
   const c=rows.filter(([p])=>re.test(p)&&!(not&&not.test(p))&&!p.includes('[]'));
   if(!c.length)return null;
   const pref=c.find(([p])=>/90|ninety|rolling|eligib|qualif/.test(p))||c[0];
   const same=c.filter(([p])=>p===pref[0]);
   return same.length===1||same.every(x=>x[1]===same[0][1])?{path:pref[0],value:Math.round(pref[1])}:null;
  };
  const out={};
  const v=best(/verified.*impression|impression.*verified|verified.*views?\b|premium.*impression/,/follower/);
  const f=best(/verified.*follower|follower.*verified|premium.*follower/,/impression/);
  const t=best(/impression/,/verified|premium|follower/);
  if(v)out.impr90=v;if(f)out.followers=f;if(t)out.total=t;
  return out;
 }

 // A sample is [observedAt, cumulative Displayed for that UTC day]. It lives
 // inside the existing account-isolated ledger. Keep at most one per minute.
 function addAccountSnap(previous,at,views){
  const list=Array.isArray(previous)?previous.filter(validSample):[];
  const last=list.at(-1);
  if(!validSample([at,views])||last&&at<=last[0])return list;
  if(last&&Math.floor(at/MIN)===Math.floor(last[0]/MIN)){
   if(views<last[1])return list;
   list.pop();
  }
  list.push([at,views]);
  return list.filter(([t])=>t>=at-3*HOUR).slice(-181);
 }
 // Interpolate only between real readings bracketing the start. No
 // extrapolation, negative rate or scaling a partial hour to a full hour.
 function hourDelta(points,round=true){
  if(points.length<2)return null;
  const [end,latest]=points.at(-1),start=end-HOUR;
  let i=points.length-2;
  while(i>=0&&points[i][0]>start)i--;
  if(i<0)return null;
  for(let j=i+1;j<points.length;j++){
   if(points[j][0]<=points[j-1][0]||points[j][1]<points[j-1][1])return null;
  }
  const [t,a]=points[i],[u,b]=points[i+1];
  if(t<start&&u-t>45*MIN)return null;
  const base=a+(b-a)*(start-t)/(u-t);
  return {end,perHour:round?Math.round(latest-base):latest-base,approx:t!==start};
 }
 function accountHour(ledger={},now=Date.now()){
  const points=ledger?.accountSnaps;
  if(!Array.isArray(points)||!Number.isSafeInteger(now)||
     points.some((s,i)=>!validSample(s)||i&&s[0]<=points[i-1][0]))return null;
  const end=points.at(-1)?.[0];
  if(!end||end>now||now-end>FRESH)return null;
  const day=Math.floor(end/DAY)*DAY,start=end-HOUR;
  let series=points.filter(([t])=>t>=day);
  if(start<day){
   // Bridge the daily reset only with a closed previous day from X.
   const final=ledger.daily?.[day-DAY]?.[1];
   if(!Number.isSafeInteger(final)||final<0)return null;
   const observed=ledger.dailyAt?.[day-DAY];
   if(ledger.dailyAt&&(!Number.isSafeInteger(observed)||observed<day||observed>now))return null;
   const before=points.filter(([t])=>t>=day-DAY&&t<day).map(([t,n])=>[t,n-final]);
   if(before.some(([,n])=>n>0))return null;
   // Yesterday's remaining views end at midnight. Never distribute today's
   // views backwards over the previous day, even after a gap in sampling.
   series=[...before,...(end===day?series:[[day,0],...series.filter(([t])=>t>day)])];
  }else if(start-day<45*MIN&&series[0][0]>start&&series[0][0]-day<=45*MIN){
   // A UTC-day counter starts at zero. Bracket early-morning cutoffs
   // with the reset only when the first reading was close enough.
   series.unshift([day,0]);
  }
  // A temporary dip is not a new baseline. A subsequent reading at or
  // above the previous peak can still confirm the net change for the hour.
  const stable=[];
  for(const s of series)if(!stable.length||s[1]>=stable.at(-1)[1])stable.push(s);
  return stable.at(-1)?.[0]===end?hourDelta(stable):null;
 }
 // Live UI: the latest real observation and its nearest usable baseline.
 // Historical hourDelta/accountHour are never a source for a live label.
 function accountRate(ledger={},now=Date.now()){
  const points=ledger?.accountSnaps;
  if(!Number.isSafeInteger(now)||!Array.isArray(points)||points.length<2||!validSample(points.at(-1)))return null;
  const [end,latest]=points.at(-1);
  const day=Math.floor(now/DAY)*DAY;
  if(end>now||end<day||now-end>LIVE_MAX_AGE)return null;
  const cutoff=Math.max(day,now-EXPOSURE_WINDOW);
  let start=0,base,peak=-1,previous=0,early=0,earlyBase;
  for(const s of points){
   if(!validSample(s)||s[0]<=previous)return null;
   const [at,count]=s;
   previous=at;
   if(at<day)continue;
   // A counter correction invalidates the pair. Never use the dip as a
   // baseline; first wait for an independent reading back at the peak.
   if(count<peak){start=0;early=0;continue;}
   peak=count;
   if(at>=cutoff&&end-at>=5*MIN){start=at;base=count;}
   // First measurement right after start: a pair at least 2 minutes apart is
   // accepted only when X's counter actually rose. A flat short pair waits.
   else if(at>=cutoff&&end-at>=EARLY_SPAN&&count<latest){early=at;earlyBase=count;}
  }
  if(!start&&early){start=early;base=earlyBase;}
  if(!start)return null;
  const elapsed=end-start,delta=latest-base;
  const perHour=Math.round(delta*HOUR/elapsed);
  if(!Number.isSafeInteger(perHour)||perHour<0)return null;
  return {start,end,delta,perHour,minutes:Number((elapsed/MIN).toFixed(1)),approx:delta>0};
 }
 function recentHour(state,now=Date.now()){
  const rate=accountRate(state.ledger,now);
  return rate?{...rate,basis:'account'}:null;
 }
 function hourDisplay(state,now=Date.now()){
  const rate=recentHour(state,now);
  if(!rate){
   const last=state.ledger?.accountSnaps?.at?.(-1)?.[0];
   const fresh=Number.isSafeInteger(last)&&last<=now&&now-last<=LIVE_MAX_AGE;
   return {basis:'pending',label:'账号流速',value:'—',stamp:state.auto===false?'同步已关':fresh?'等待采样':'待同步',
    title:'需最近 30 分钟内两次同日账号曝光读数，通常间隔 5 分钟；开启后首测时若 2 分钟内曝光已增长即先显示。最后一次超过 15 分钟时不显示流速。'};
  }
  const time=new Date(rate.end).toLocaleTimeString('zh-CN',{hour:'2-digit',minute:'2-digit',hour12:false});
  const value=(rate.approx?'≈':'')+rate.perHour.toLocaleString('en-US')+'/h';
  // Classify the measured rate before any surface rounds it for display.
  const pace=rate.perHour>=60000?'fast':rate.perHour>=30000?'medium':'slow';
  const label={slow:'慢速',medium:'较快',fast:'快速'}[pace];
  return {basis:'account',label:'账号流速',stamp:rate.minutes+' 分钟 · '+time,value,rate,pace,
   title:'截至 '+time+'，'+rate.minutes+' 分钟内账号新增 '+rate.delta.toLocaleString('en-US')+' 次曝光，按实测间隔折算 '+value+'。 '+label+' · 蓝 <30k/h，黄 ≥30k/h，橙红 ≥60k/h'};
 }

 // ---------- 汇总：分析页和悬浮框用同一套 ----------
 // state: {posts,ledger,settings}
 // ---------- X「原创内容奖励」页的文字 ----------
 // 版面（2026-12 实测）：标题 / 累计金额 / 累计收益发放 / 付款 / 下次发放日期 / 日期 / 每笔：金额 + 日期。英文版标签不同但结构相同。
 const MONTHS='january february march april may june july august september october november december'.split(' ');
 function checkedDate(y,m,d){
  const t=Date.UTC(y,m-1,d),date=new Date(t);
  return date.getUTCFullYear()===y&&date.getUTCMonth()===m-1&&date.getUTCDate()===d?t:null;
 }
 function parseDateText(t){
  const s=String(t||'').normalize('NFKC').trim().toLowerCase();
  const m=s.match(/^(\d{4})\s*年\s*(\d{1,2})\s*月\s*(\d{1,2})\s*日$/)||s.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if(m)return checkedDate(+m[1],+m[2],+m[3]);
  const us=s.match(/^([a-z]{3,9})\.?\s+(\d{1,2}),?\s+(\d{4})$/);
  const gb=s.match(/^(\d{1,2})\s+([a-z]{3,9})\.?,?\s+(\d{4})$/);
  if(us||gb){
   const name=us?us[1]:gb[2],month=MONTHS.findIndex(x=>x===name||x.slice(0,3)===name||x==='september'&&name==='sept');
   if(month>=0)return checkedDate(+(us||gb)[3],month+1,+(us?us[2]:gb[1]));
  }
  return null;
 }
 const parseMoney=t=>{const m=String(t||'').trim().match(/^\$\s?(\d{1,3}(?:,\d{3})*|\d+)(\.\d{1,2})?$/);return m?Number(m[1].replace(/,/g,'')+(m[2]||'')):null;};
 function parseRewardsText(text){
  const lines=String(text||'').normalize('NFKC').split(/\n+/).map(x=>x.trim()).filter(Boolean);
  const out={total:null,next:null,payouts:[]};
  const nextLabel=/^(?:下(?:一)?次(?:收益)?(?:发放|發放|付款|支付)(?:日期|日)?|next (?:payout|payment)(?: date)?)\s*:?\s*(.*)$/i;
  const totalLabel=/^(?:累计收益发放|累計收益發放|total payouts?)\s*:?\s*(.*)$/i;
  const dates=new Set();
  for(let i=0;i<lines.length;i++){
   const label=lines[i].match(nextLabel),total=lines[i].match(totalLabel);
   if(label){
    const d=parseDateText(label[1]||lines[i+1]);
    if(d!==null)dates.add(d);
    continue;
   }
   if(total){
    const n=parseMoney(total[1]||lines[i-1])??parseMoney(lines[i+1]);
    if(Number.isFinite(n))out.total=n;
    continue;
   }
   const row=lines[i].match(/^(\$\s?[\d,.]+)\s+(.+)$/);
   const money=parseMoney(row?row[1]:lines[i]);
   if(!Number.isFinite(money))continue;
   const date=parseDateText(row?row[2]:lines[i+1]);
   if(date!==null){out.payouts.push({date,amount:money});if(!row)i++;}
  }
  if(dates.size===1)out.next=[...dates][0];
  if(out.total===null&&!out.payouts.length&&out.next===null)return null;
  return out;
 }

 // 只从 X 奖励页取发放日。曝光统计另按 X Analytics 的 Pay period 分组；
 // 没有本账号完整分组时，沿用已核对的 2026-11-18 至 12-01 UTC 双周节奏。
 const validDate=t=>Number.isSafeInteger(t)&&t>0&&t%DAY===0&&t<=8640000000000000;
 const PAY_SPAN=CYCLE_DAYS*DAY,REFERENCE_END=Date.UTC(2026,11,2);
 function payEnd(paidAt,anchor){
  // 统计区间右端不含当天。允许发放延迟，不把延迟日当作曝光。
  return anchor+Math.floor((paidAt-anchor)/PAY_SPAN)*PAY_SPAN;
 }
 function payoutSchedule(ledger,now,rewardsStart=null){
  const today=Math.floor(now/DAY)*DAY,history=new Map();
  const observed=validDate(ledger.payPeriodEnd)&&ledger.payPeriodEnd<=today;
  const anchor=observed?ledger.payPeriodEnd:REFERENCE_END;
  for(const p of Array.isArray(ledger.payouts)?ledger.payouts:[]){
   if(p?.src==='x'&&validDate(p.paidAt)&&p.paidAt<=today&&Number.isFinite(p.amount)&&p.amount>=0)
    history.set(p.paidAt,{...p,endMs:payEnd(p.paidAt,anchor)});
  }
  const paid=[...history.values()].sort((a,b)=>b.paidAt-a.paidAt);
  const last=paid[0]?.paidAt??null,r=ledger.rewards;
  const next=validDate(r?.next)&&r.next>=today&&(last===null||r.next>last)?r.next:null;
  const complete=next!==null&&last!==null&&(!Object.hasOwn(r,'lastPaidAt')||r.lastPaidAt===last);
  // Enrollment is not a payment. No previous payout is required only if
  // the same rewards page explicitly reported zero paid and a next date.
  const fromX=validDate(r?.enrolledAt)&&r.enrolledAt<=today&&r.enrolledAt<=(paid.at(-1)?.paidAt??today);
  const opened=fromX?r.enrolledAt:validDate(rewardsStart)&&rewardsStart<=today?rewardsStart:null;
  const first=last===null&&next!==null&&opened!==null&&r.firstPending===true&&r.total===0&&r.lastPaidAt===null&&
   !(Array.isArray(ledger.payouts)&&ledger.payouts.some(p=>p?.src==='x'));
  const end=first||complete?payEnd(next,anchor):null;
  const start=end===null?null:Math.max(end-PAY_SPAN,opened??0);
  const current=start!==null&&start<end&&start<=today&&(!paid.length||end>paid[0].endMs)?
   {start,end,days:(end-start)/DAY,elapsedDays:(Math.min(now,end)-start)/DAY,
    daysLeft:(next-today)/DAY,first,paidAt:next,source:observed?'account':'reference'}:null;
  return {last,next,paid,current,opened,openingSource:fromX?'x':opened!==null?'manual':null};
 }

 // ---------- X 账号分析的每日曝光 ----------
 // ledger.daily: {"<UTC 日 0 点>":[认证曝光, 总曝光]}；ledger.dailyPartial: 当天（只有总数）
 function dailyRows(L){
  return Object.entries(L.daily||{}).map(([t,v])=>[Number(t),v?.[0],v?.[1]]).filter(r=>Number.isFinite(r[0])&&Number.isFinite(r[1])&&Number.isFinite(r[2])).sort((a,b)=>a[0]-b[0]);
 }
 function sumDaily(rows,start,end){
  let v=0,a=0,days=0;
  for(const [t,vv,aa] of rows)if(t>=start&&t<end){v+=vv;a+=aa;days++;}
  return {v,a,days};
 }
 // X daily is per-day, not a running counter. Only compare adjacent closed
 // UTC days. An hourly backfill has no verified split and is never a zero.
 const verifiedRate=value=>Number.isFinite(value)?(value*100).toFixed(2)+'%':'—';
 function verifiedHistory(ledger={},now=Date.now()){
  const today=Math.floor(now/DAY)*DAY;
  const records=[],byDate=new Map();
  for(const [date,verified,total] of dailyRows(ledger)){
   if(!validDate(date)||date>=today||!Number.isSafeInteger(verified)||verified<0||
      !Number.isSafeInteger(total)||verified>total)continue;
   const sampled=ledger.dailyAt?.[date];
   if(sampled!==undefined&&(!Number.isSafeInteger(sampled)||sampled<date+DAY||sampled>now))continue;
   const prev=byDate.get(date-DAY);
   const row={date,verified,total,change:prev?verified-prev.verified:null,rate:total>0?verified/total:null};
   records.push(row);byDate.set(date,row);
  }
  return {yesterday:byDate.get(today-DAY)??null,records:records.reverse().slice(0,400)};
 }

 // 上一期只取紧邻本期的那笔到账。首期按开通日整天估算，不假设开通前曝光可计费。
 // 仅使用完整的已收盘 UTC 日线。历史行可用于对照，不允许拿来补上期。
 function previousPricing(ledger,intervals,schedule,now){
  const rows=[],closed=verifiedHistory(ledger,now).records;
  for(const p of intervals.slice(0,4)){
   const days=(p.endMs-p.start)/DAY;
   const part=closed.filter(d=>d.date>=p.start&&d.date<p.endMs);
   if(part.length!==days||!days)continue;
   const verified=part.reduce((sum,d)=>sum+d.verified,0);
   rows.push({start:p.start,endMs:p.endMs,paidAt:p.paidAt,first:p.first,amount:p.amount,days,verified,
    rpm:verified>0?p.amount*1000/verified:null});
  }
  const previous=rows.find(r=>r.paidAt===schedule.last&&r.endMs===schedule.current?.start&&Number.isFinite(r.rpm))??null;
  return {rpm:previous?.rpm??null,used:previous?1:0,previous,rows};
 }

 // ---------- 汇总：分析页和悬浮窗共用上一期的单价 ----------
 // 账号日线不足时只能估算本期曝光，不反推上期单价。
 function summary(state,now){
  const s=mergeSettings(state.settings),posts=state.posts||{},L=state.ledger||{};
  const schedule=payoutSchedule(L,now,s.rewardsStart),cyc=schedule.current,payouts=schedule.paid;
  const hist=(Array.isArray(L.history)?L.history:[]).filter(x=>x&&Number.isFinite(x.t)).sort((a,b)=>a.t-b.t);
  const rows=dailyRows(L);
  // A partial history can start much later than enrollment. Never attribute
  // all that time to the oldest visible payment if the X total contradicts it.
  const historyFits=!Number.isFinite(L.rewards?.total)||
   Math.round(L.rewards.total*100)===payouts.reduce((n,p)=>n+Math.round(p.amount*100),0);
  const intervals=payouts.flatMap((p,i)=>{
   const first=i===payouts.length-1;
   if(first&&(!historyFits||schedule.opened===null))return [];
   // 两笔记录落在同一分组时，不能把同一份曝光分别定价。
   if(payouts[i-1]?.endMs===p.endMs||payouts[i+1]?.endMs===p.endMs)return [];
   const start=Math.max(p.endMs-PAY_SPAN,schedule.opened??0);
   return start<p.endMs?[{...p,first,start}]:[];
  });
  const cycStart=cyc?.start??null,cycDays=cyc?.days??0;
  const lastDay=rows.length?rows[rows.length-1][0]:null;
  const fresh=lastDay!==null&&now-lastDay<4*DAY;
  const rewards=L.rewards&&typeof L.rewards==='object'?L.rewards:null;
  const totalEarned=Number.isFinite(rewards?.total)?rewards.total:payouts.length?payouts.reduce((n,p)=>n+p.amount,0):null;
  const nextPayout=schedule.next;
  // 近 7 天每日总曝光（UTC 日），今天优先用当天回填
  const dayStart=Math.floor(now/DAY)*DAY;
  const latest=L.accountSnaps?.at?.(-1);
  const week=Array.from({length:7},(_,i)=>{
   const t=dayStart-(6-i)*DAY,r=rows.find(x=>x[0]===t);
   const part=(L.dailyPartial||{})[t];
   let all=r?r[2]:Number.isFinite(part)?part:null;
   if(t===dayStart&&validSample(latest)&&latest[0]>=t&&latest[0]<=now&&latest[0]>(L.dailyAt?.[t]||0))
    all=Math.max(all??0,latest[1]);
   return {t,all,verified:r?r[1]:null};
  });
  const cal=previousPricing(L,intervals,schedule,now),rpm=cal.rpm;
  let mode='estimate',est,share,acc,total=null;
  if(fresh&&rows.length){
   mode='x';
   const r28=sumDaily(rows,now-28*DAY,now+DAY);
   share={value:r28.a>0?r28.v/r28.a:s.verifiedShare,measured:r28.a>0};
   const so=cycDays?sumDaily(rows,cycStart,Math.min(now+1,cyc.end)):{v:0,a:0,days:0};
   const elapsed=cyc?.elapsedDays??0;
   // 日线只到昨天：外推用「已有天数」而不是经过的时间，避免低估
   const daysCovered=Math.max(so.days,0);
   const perDay=daysCovered?so.v/daysCovered:null;
   const projV=perDay!==null?perDay*cycDays:null;
   const money=v=>v===null||rpm===null?null:v/1000*rpm;
   est={rpm,rpmSource:cal.previous?'previous':null,elapsedDays:elapsed,daysLeft:cyc?.daysLeft??null,
    accruedViews:so.v,monetizableSoFar:so.v,earnedSoFar:money(so.v),projectedViews:projV,projectedMonetizable:projV,projectedEarnings:money(projV),
    perDayMonetizable:perDay,daysCovered};
   acc={total:so.a,count:cycDays?viewsInWindow(posts,cycStart,Math.min(now+1,cyc.end)).count:0};
   const avg14=sumDaily(rows,dayStart-14*DAY,dayStart);
   est.forecast90=avg14.days?money(avg14.v/avg14.days*90):null;
  }else{
   const measured=[...hist].reverse().find(x=>Number.isFinite(x.impr90)&&Number.isFinite(x.total)&&x.total>0&&now-x.t<30*DAY);
   const sh=measured?Math.min(1,measured.impr90/measured.total):null;
   share={value:sh??s.verifiedShare,measured:sh!==null};
   const eff={...s,verifiedShare:share.value,manualRpm:null};
   acc=cycDays?viewsInWindow(posts,cycStart,Math.min(now+1,cyc.end)):{count:0,total:0};
   total=cycDays?L.cycleTotals?.[cyc.end]:null;
   est=cycDays?estimateCycle({accruedViews:acc.total,overrideTotal:Number.isFinite(total)?total:null,cycle:cyc,now,settings:eff,rpm})
    :{rpm,daysLeft:null,elapsedDays:0};
   est.rpmSource=cal.previous?'previous':null;
   est.daysLeft=cyc?.daysLeft??null;
  }
  if(!cycDays||!(mode==='x'?est.daysCovered:acc.count||Number.isFinite(total))){
   Object.assign(est,{accruedViews:null,monetizableSoFar:null,earnedSoFar:null,projectedViews:null,projectedMonetizable:null,projectedEarnings:null});
  }
  // 达标：优先用 X 的日线算近 90 天认证曝光、用 X 给的认证粉丝数
  const r90=sumDaily(rows,dayStart-90*DAY,dayStart+DAY);
  const last=hist[hist.length-1]||null;
  const xFollowers=Number.isFinite(L.account?.verifiedFollowers)?L.account.verifiedFollowers:null;
  const impr90=fresh&&r90.days>=80?r90.v:last?.impr90??null;
  const recent=viewsInWindow(posts,now-14*DAY,now).total;
  const avgV=fresh?sumDaily(rows,dayStart-14*DAY,dayStart):null;
  const qual=qualification({impr90,followers:xFollowers??last?.followers??null,settings:s,history:hist,
   fallbackDaily:avgV?.days?avgV.v/avgV.days:recent>0?monetizable(recent,{...s,verifiedShare:share.value})/14:null,now});
  qual.coverageDays=fresh?r90.days:null;
  return {mode,settings:s,share,cal,cyc,acc,total:Number.isFinite(total)?total:null,est,qual,payouts,history:hist,
   totalEarned,nextPayout,lastPayout:schedule.last,opened:schedule.opened,openingSource:schedule.openingSource,intervals,week,dailyFresh:fresh,lastDay,
   setup:{account:rows.length>0,account90:r90.days>=80,content:Object.values(posts).filter(p=>p?.src==='net'&&Number.isFinite(p.views)).length>=5,rewards:!!rewards}};
 }

 // ---------- 格式化 ----------
 function fmtCount(n){
  if(!Number.isFinite(n))return '—';
  const a=Math.abs(n);
  if(a>=1e8)return (n/1e8).toFixed(2).replace(/\.?0+$/,'')+'亿';
  if(a>=1e4)return (n/1e4).toFixed(a>=1e6?0:1).replace(/\.0$/,'')+'万';
  return Math.round(n).toLocaleString('en-US');
 }
 function fmtShort(n){
  if(!Number.isFinite(n))return '—';
  const a=Math.abs(n);
  if(a>=1e6)return (n/1e6).toFixed(1).replace(/\.0$/,'')+'M';
  if(a>=1e3)return (n/1e3).toFixed(a>=1e4?0:1).replace(/\.0$/,'')+'K';
  return String(Math.round(n));
 }
 function fmtUsd(n){
  if(!Number.isFinite(n))return '—';
  return '$'+n.toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:2});
 }
 const fmtRpm=n=>Number.isFinite(n)?'$'+n.toFixed(4):'—';
 const fmtPct=(n,d=1)=>Number.isFinite(n)?(n*100).toFixed(d).replace(/\.0+$/,'')+'%':'—';

 return Object.freeze({
  KEYS,DEFAULT_SETTINGS,mergeSettings,parseCount,countInLabel,postTime,readCard,
  SEARCH_SLICE,searchGapPath,matchesGap,gapPost,
  addSnap,mergeSnaps,mergePost,prunePosts,pruneWatch,velocity,velocityLabel,velocityTitle,heatLevel,radarPosts,velocityIcon,LEVEL_ICON,LEVEL_NAME,engagements,topPosts,
  EXPOSURE_LIMIT,EXPOSURE_WINDOW,EXPOSURE_POST_HOURS,needsPostRefresh,timelineVelocity,homeHeat,homeSpeedText,speedInsight,hotPostRows,hotspots,exposureVelocity,exposureRows,exposureList,speedCount,
  addAccountSnap,accountHour,accountRate,recentHour,hourDisplay,
  CYCLE_DAYS,cycleFor,previousCycles,monetizable,viewsInWindow,calibrateRpm,estimateCycle,qualification,
  extractCreatorStats,parseRewardsText,parseDateText,payoutSchedule,dailyRows,sumDaily,verifiedHistory,verifiedRate,curveAt,dailyImpressions,localDayStarts,insights,pickCreatorMetrics,summary,fmtCount,fmtShort,fmtUsd,fmtRpm,fmtPct,DAY,HOUR,MIN,
 });
});
