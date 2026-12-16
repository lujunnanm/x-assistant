// Page-local and read-only: no API calls, scrolling or automatic clicks.
(()=>{
 const MARK='data-sacred-page-hot';
 const excluded='[hidden],[inert],[aria-hidden="true"],[role="dialog"],#x-assistant-float';
 const countPattern='(?:\\d{1,3}(?:,\\d{3})+|\\d+)(?:\\.\\d+)?\\s*(?:万亿|万|亿|千|[kmbw])?\\s*\\+?';
 const unit={万亿:1e12,亿:1e8,万:1e4,千:1e3,w:1e4,k:1e3,m:1e6,b:1e9};
 const normalized=value=>String(value??'').normalize('NFKC').replace(/[\u200b-\u200d\uFEFF]/g,'').trim();
 function count(value){
  const match=normalized(value).match(/^(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d+))?\s*(万亿|万|亿|千|[kmbw])?\s*\+?$/i);
  if(!match)return null;
  const n=Number(match[1].replace(/,/g,'')+(match[2]?'.'+match[2]:''))*(unit[match[3]?.toLowerCase()]||1);
  return Number.isSafeInteger(Math.round(n))?Math.round(n):null;
 }
 const terms={heat:'热度|热值|热力|人气',views:'次?阅读|次?浏览|次?播放|次?观看|次?查看|views?|impressions?',likes:'赞同|点赞|喜欢|赞|likes?',comments:'评论|跟贴|跟帖|条回复|回复|条评论|repl(?:y|ies)|comments?',shares:'次?转帖|转发|转载|分享|reposts?'};
 const labels=Object.fromEntries(Object.entries(terms).map(([kind,words])=>[kind,[
  new RegExp('(?:^|[^\\d.,:])('+countPattern+')\\s*(?:'+words+')(?!数|排行)','i'),
  new RegExp('(?:'+words+')(?:数|量)?\\s*[:：]?\\s*('+countPattern+')(?![\\d.,:])','i'),
 ]]));
 function metric(values,kind,{bare=false}={}){
  for(const value of values){
   const s=normalized(value);if(!s||s.length>240)continue;
   if(bare){const n=count(s);if(n!==null)return n;}
   for(const re of labels[kind]||[]){const m=s.match(re);if(m){const n=count(m[1]);if(n!==null)return n;}}
  }
  return null;
 }
 const attr=(el,name)=>el?.getAttribute(name);
 const values=el=>[attr(el,'aria-label'),attr(el,'title'),el?.innerText??el?.textContent];
 const found=(node,selector)=>[...(node?.querySelectorAll(selector)||[])];
 const metrics=(card,selectors)=>{
  const scores={};
  for(const [kind,selector] of Object.entries(selectors)){
   for(const el of found(card,selector)){
    const n=metric(values(el),kind,{bare:true});
    if(n!==null){scores[kind]=Math.max(scores[kind]??0,n);}
   }
  }
  return scores;
 };
 const common={
  heat:'[data-stat="heat"],.heat-value,.hot-value,.hotness',
  views:'[data-stat="views"],.read-count,.view-count,.play-count',
  likes:'[data-stat="likes"],.like-count,.digg-count',
  comments:'[data-stat="comments"],.comment-count,.comments-count',
 };
 const asUrl=value=>{try{return new URL(value,'https://invalid.example');}catch{return null;}};
 const fromLink=(card,pattern,hosts)=>{
  const anchors=card.matches?.('a[href]')?[card,...found(card,'a[href]')]:found(card,'a[href]');
  for(const a of anchors){
   const u=asUrl(a.href);if(!u||u.protocol!=='https:'||!hosts.includes(u.hostname))continue;
   const match=u.pathname.match(pattern);if(match)return match[1];
  }
  return null;
 };
 const ids={
  zh:card=>fromLink(card,/^\/((?:question\/\d+\/answer|question|p)\/\d+)\/?$/,['www.zhihu.com','zhuanlan.zhihu.com']),
  tt:card=>fromLink(card,/^\/(?:article|w|video)\/(\d+)\/?$/,['www.toutiao.com']),
  sohu:card=>fromLink(card,/^\/(?:a\/(\d+_\d+))\/?$/,['www.sohu.com','news.sohu.com'])||
   fromLink(card,/^\/((?:v\/[^/]+\.html|\d{8}\/n\d+\.shtml))$/,['tv.sohu.com']),
  ne:card=>fromLink(card,/\/([A-Z0-9]{16})\.html$/i,['www.163.com','news.163.com'])?.toUpperCase(),
 };
 const used=(cards,idOf,scoresOf)=>cards.map(card=>({card,id:idOf(card),scores:scoresOf(card)})).filter(x=>x.id);
 const specific=(card,selector,kind)=>{
  for(const node of found(card,selector)){
   if(node.closest('article')!==card||node.closest('[data-testid="quoteTweet"],[role="link"]:not(a)'))continue;
   const n=metric(values(node),kind,{bare:true});if(n!==null)return n;
  }
  return null;
 };
 function xRows(doc){
  const reader=globalThis.DengshenXRead;
  const cards=reader?reader.posts(doc).filter(a=>a.closest('main')):found(doc,'main article[data-testid="tweet"]');
  return used(cards,card=>{
   if(reader)return reader.permalink(card)?.pathname.match(/\/status\/(\d+)\/?$/)?.[1]||null;
   for(const t of found(card,'a[href] > time')){
    if(t.closest('article')!==card||t.closest('[data-testid="quoteTweet"],[role="link"]:not(a)'))continue;
    const u=asUrl(t.parentElement?.href),match=u?.hostname==='x.com'&&u.pathname.match(/^\/[A-Za-z0-9_]+\/status\/(\d+)\/?$/);
    if(match)return match[1];
   }
   return null;
  },card=>{
   const scores={
    views:specific(card,'a[href$="/analytics"]','views'),
    likes:specific(card,'[data-testid="like"],[data-testid="unlike"]','likes'),
    comments:specific(card,'[data-testid="reply"]','comments'),
    shares:specific(card,'[data-testid="retweet"],[data-testid="unretweet"]','shares')
   };
   const group=reader?reader.postGroup(card):[...card.querySelectorAll('[role="group"][aria-label]')].find(e=>e.closest('article')===card&&!e.closest('[data-testid="quoteTweet"],[role="link"]:not(a)'));
   for(const kind of Object.keys(scores))if(scores[kind]===null)scores[kind]=metric(values(group),kind);
   return scores;
  });
 }
 function zhRows(doc){
  return used(found(doc,'.HotItem,.TopstoryItem,.AnswerItem,.List-item .ContentItem'),ids.zh,card=>{
   const scores=metrics(card,{
    heat:'.HotItem-metrics,[data-stat="heat"]',
    likes:'.VoteButton--up,.ContentItem-actions button[aria-label^="赞同"],[data-stat="likes"]',
    comments:'.ContentItem-actions button[aria-label*="评论"],.ContentItem-actions .Button--plain,[data-stat="comments"]',
   });
   const rank=card.matches('.HotItem')?count(values(card.querySelector('.HotItem-rank'))[2]):null;
   if(rank>0)scores.ranking=rank;
   return scores;
  });
 }
 function ttRows(doc){
  const cards=new Set();
  for(const node of found(doc,'.feed-card-footer-comment-cmp,.feed-card-wrapper,.feed-card-video-multi-item,.feed-card-video-single,.feed-card-wtt,.feed-wtt-item')){
   const card=node.closest('.feed-card-wrapper,.feed-card-video-multi-item,.feed-card-video-single,.feed-card-wtt,.feed-wtt-item');if(card)cards.add(card);
  }
  return used([...cards],ids.tt,card=>metrics(card,{...common,comments:'.feed-card-footer-comment-cmp a,.feed-card-footer-comment-cmp,[data-stat="comments"]'}));
 }
 function sohuRows(doc){
  return used(found(doc,'.hot-article .img-text,.hot-article .list-item,.hot-article li,.recommend-list .list-item,.article-list .list-item,.news-list li,.feed-item,[data-role="article-card"]'),ids.sohu,card=>metrics(card,common));
 }
 function neRows(doc){
  const cards=found(doc,'.comment-news_item,.data_row.news_article,.news-list li,.news-article-item,[data-role="article-card"]');
  return used(cards,ids.ne,card=>metrics(card,{...common,heat:'.hotnews_count,[data-stat="heat"]',comments:'.post_recommend_tie_text,.hotnews_info a[href*="comment.tie.163.com"],[data-stat="comments"]'}));
 }
 const weiboHosts=['weibo.com','www.weibo.com'];
 function weiboRows(doc){
  const source=globalThis.XAssistantWeiboSource;
  if(!source)return [];
  const feed='.wbpro-feed-content';
  const cards=[...new Set(found(doc,'article '+feed).map(n=>n.closest('article')))].filter(Boolean);
  return used(cards,card=>{
   const time=found(card,'a[class*="_time_"][href]').find(n=>
    n.closest('article')===card&&!n.closest(feed)&&source.page(n.href));
   return source.page(time?.href)?.key;
  },card=>{
   const footer=found(card,'footer').find(n=>n.closest('article')===card&&!n.closest(feed));
   const postStat=n=>n.closest('article')===card&&!n.closest(feed)&&!n.closest(excluded);
   const stat=(nodes,kind)=>{
    const nums=nodes.filter(postStat).map(n=>metric(values(n),kind,{bare:true})).filter(n=>n!==null);
    return nums.length?Math.max(...nums):null;
   };
   const footerItems=selector=>found(footer,selector).map(icon=>icon.closest('[class*="_item_"]')||icon);
   return {
    // Do not mistake the embedded player's play count for the post's reads.
    views:stat(found(card,'[data-stat="views"],.read-count,.view-count,[class*="_readCount_"],[class*="_viewCount_"],[aria-label*="阅读量"],[title*="阅读量"],[aria-label*="浏览量"],[title*="浏览量"]'),'views'),
    likes:stat(found(footer,'[data-stat="likes"],button.woo-like-main,button[title="赞"],button[title="取消赞"],button[title="点赞"]'),'likes'),
    comments:stat(footerItems('[data-stat="comments"],i.woo-font--comment'),'comments'),
    shares:stat(footerItems('[data-stat="shares"],i.woo-font--retweet'),'shares')
   };
  });
 }
 function collect(doc,host){
  if(host==='x.com')return xRows(doc);
  if(['www.zhihu.com','zhuanlan.zhihu.com'].includes(host))return zhRows(doc);
  if(host==='www.toutiao.com')return ttRows(doc);
  if(['www.sohu.com','news.sohu.com','tv.sohu.com'].includes(host))return sohuRows(doc);
  if(['www.163.com','news.163.com'].includes(host))return neRows(doc);
  if(weiboHosts.includes(host))return weiboRows(doc);
  return [];
 }
 const priority=['heat','views','likes','comments','shares','ranking'];
 function top(rows,limit=3){
  // Pick one comparable metric. Prefer the platform's heat count when it can
  // supply the whole top list; do not add views, likes, comments or ranks.
  const distinct=kind=>new Set(rows.filter(row=>row.scores[kind]>0).map(row=>row.id)).size;
  const ordered=priority.map(kind=>({kind,available:distinct(kind)})).filter(m=>m.available>0);
  const choice=ordered.find(m=>m.available>=limit)||ordered.sort((a,b)=>b.available-a.available)[0];
  if(!choice)return [];
  const {kind}=choice,seen=new Set(),direction=kind==='ranking'?1:-1;
  return rows.filter(row=>row.scores[kind]>0).sort((a,b)=>direction*(a.scores[kind]-b.scores[kind])).filter(row=>{
   if(seen.has(row.id))return false;seen.add(row.id);return true;
  }).slice(0,limit).map((row,i)=>({...row,kind,rank:i+1}));
 }
 function install(doc,win){
  let marks=new Set(),timer=null,stopped=false;
  const visible=card=>{
   if(!card.isConnected||card.closest(excluded)||!card.getClientRects().length||win.getComputedStyle(card).visibility==='hidden')return false;
   // Weibo also keeps invisible carousel/transition cards in the DOM.
   if(weiboHosts.includes(win.location.hostname))for(let n=card;n&&n!==doc.documentElement;n=n.parentElement){
    if(win.getComputedStyle(n).opacity==='0')return false;
   }
   return true;
  };
  function update(){
   timer=null;if(stopped)return;
   const selected=top(collect(doc,win.location.hostname).filter(({card})=>visible(card)));
   const next=new Set(selected.map(x=>x.card));
   for(const card of marks)if(!next.has(card))card.removeAttribute(MARK);
   for(const {card,rank} of selected)if(card.getAttribute(MARK)!==String(rank))card.setAttribute(MARK,String(rank));
   marks=next;
   return selected;
  }
  // 只是视觉标记：页面在后台时不算，滚动加载时最多约每秒算一次。
  const schedule=()=>{if(!stopped&&!doc.hidden&&timer===null)timer=win.setTimeout(update,800);};
  const observer=new win.MutationObserver(records=>{
   if(doc.hidden||timer!==null)return;
   if(records.some(r=>!(r.target.nodeType===1?r.target:r.target.parentElement)?.closest('#x-assistant-float,[data-sacred-copy-post],[data-sacred-zhihu-copy],[data-sacred-toutiao-copy],[data-sacred-sohu-copy],[data-sacred-netease-copy],[data-sacred-weibo-copy]')))schedule();
  });
  observer.observe(doc.documentElement,{subtree:true,childList:true,characterData:true,attributes:true,attributeFilter:['aria-label','aria-hidden','hidden','title','href',...(weiboHosts.includes(win.location.hostname)?['style']:[])]});
  win.addEventListener('popstate',schedule);win.addEventListener('pageshow',schedule);doc.addEventListener?.('visibilitychange',schedule);
  const stop=()=>{stopped=true;observer.disconnect();win.clearTimeout(timer);win.removeEventListener('popstate',schedule);win.removeEventListener('pageshow',schedule);doc.removeEventListener?.('visibilitychange',schedule);for(const card of marks)card.removeAttribute(MARK);marks.clear();};
  win.addEventListener('x-assistant-invalidate',stop,{once:true});
  update();
  return {update,stop};
 }
 globalThis.XAssistantPageHeat=Object.freeze({count,metric,collect,top,install});
 if(typeof document!=='undefined'&&typeof window!=='undefined'&&document.documentElement&&window.MutationObserver)install(document,window);
})();
