// 灯神 7.0 · 数据分析页。
// 数据全部来自本机 chrome.storage.local（由 analytics/collector.js 在 x.com 上只读记录）。
const A=globalThis.DengshenAnalytics;
const $=id=>document.getElementById(id);
const DAY=A.DAY;
const st={posts:{},watch:{},ledger:{},settings:A.mergeSettings(),diag:{},me:''};

// ---------- 小工具 ----------
function h(tag,attrs,...kids){
 const el=document.createElement(tag);
 for(const [k,v] of Object.entries(attrs||{})){
  if(v==null||v===false)continue;
  if(k==='class')el.className=v;
  else if(k.startsWith('on'))el.addEventListener(k.slice(2),v);
  else el.setAttribute(k,v===true?'':String(v));
 }
 for(const kid of kids.flat()){if(kid==null||kid===false)continue;el.append(kid.nodeType?kid:document.createTextNode(String(kid)));}
 return el;
}
const fmtDate=ms=>Number.isFinite(ms)?new Date(ms).toISOString().slice(0,10):'—';
const fmtDateTime=ms=>Number.isFinite(ms)?new Date(ms).toLocaleString('zh-CN',{hour12:false,month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit'}):'—';
const parseDate=v=>/^\d{4}-\d{2}-\d{2}$/.test(v||'')?Date.parse(v+'T00:00:00Z'):null;
const card=(k,v,s,cls)=>h('div',{class:'card'+(cls?' '+cls:'')},h('p',{class:'k'},k),h('p',{class:'v'},v),s?h('p',{class:'s'},s):null);
function table(el,head,rows,empty){
 el.replaceChildren();
 if(!rows.length){el.append(h('caption',{class:'empty'},empty));return;}
 el.append(h('thead',{},h('tr',{},head.map(c=>h('th',{class:c.cls||''},c.t)))),
  h('tbody',{},rows.map(r=>h('tr',{},r.map((cell,i)=>h('td',{class:head[i].cls||''},cell))))));
}
const store=values=>chrome.storage.local.set(values);
// 写 ledger 前先读最新值，避免覆盖 X 页面上采集脚本刚写进去的日线、到账记录
const patchLedger=async fn=>{const r=await chrome.storage.local.get(A.KEYS.ledger);const l=r[A.KEYS.ledger]||{};fn(l);await chrome.storage.local.set({[A.KEYS.ledger]:l});};
async function download(name,blob){
 const url=URL.createObjectURL(blob);
 const a=h('a',{href:url,download:name});document.body.append(a);a.click();a.remove();
 setTimeout(()=>URL.revokeObjectURL(url),4000);
}
const say=(id,text)=>{$(id).textContent=text;};

// ---------- 载入与同步 ----------
const AUTO_KEY='dsAnalyticsAutoEnabledV1',SYNC_KEY='dsAnalyticsSyncV1';
const auto=$('auto-sync');
let syncEnabled=true,syncInfo=null,savingAuto=false,syncRevision=0,autoRevision=0;
function renderSync(){
 const status=syncInfo?.status==='running'&&Date.now()-syncInfo.at>180000?'pending':syncInfo?.status;
 const labels={running:'正在同步 X 数据',done:'已同步',partial:'部分数据已同步',error:'同步失败 · 显示本机数据'};
 const valid=Object.hasOwn(labels,status);
 const time=valid&&Number.isFinite(syncInfo?.at)?' · '+fmtDateTime(syncInfo.at):'';
 auto.checked=syncEnabled;auto.disabled=savingAuto;
 st.auto=syncEnabled;st.sync=syncInfo;
 const target=$('sync-status');
 target.dataset.status=syncEnabled&&valid?status:'idle';
 target.title=syncEnabled&&valid?syncInfo.reason||'':'';
 target.textContent=!syncEnabled?'自动同步已关闭':valid?labels[status]+time:'等待自动同步';
}
auto.addEventListener('change',async()=>{
 if(savingAuto)return;
 savingAuto=true;auto.disabled=true;say('auto-error','');
 const next=auto.checked;
 try{await store({[AUTO_KEY]:next});syncEnabled=next;autoRevision++;}
 catch{say('auto-error','保存失败，已恢复原设置。');}
 finally{savingAuto=false;renderSync();}
});
let settingsDirty=false,cycleDirty=false;
$('settings-form').addEventListener('input',()=>{settingsDirty=true;});
$('cycle-total').addEventListener('input',()=>{cycleDirty=true;});
const dataKeys=['posts','watch','ledger','settings','diag','me'];
let loading=null,renderTimer=0;
const dirty=new Set();
function applyData(r){
 if(A.KEYS.me in r){
  const me=typeof r[A.KEYS.me]==='string'?r[A.KEYS.me]:'';
  if(me!==st.me){
   settingsDirty=cycleDirty=false;$('s-rstart').value='';$('opening-date').value='';say('opening-status','');
   st.posts={};st.watch={};st.ledger={};st.diag={};st.me=me;
  }
 }
 for(const key of ['posts','watch','ledger','diag'])if(A.KEYS[key] in r)st[key]=r[A.KEYS[key]]||{};
 if(A.KEYS.settings in r)st.settings=A.mergeSettings(r[A.KEYS.settings]);
}
async function load(){
 const revision=syncRevision,pref=autoRevision;
 const changes=loading=[];
 try{
  const r=await chrome.storage.local.get([...dataKeys.map(k=>A.KEYS[k]),AUTO_KEY,SYNC_KEY]);
  if(loading!==changes)return;
  if(revision===syncRevision)syncInfo=r[SYNC_KEY];
  if(pref===autoRevision)syncEnabled=r[AUTO_KEY]!==false;
  renderSync();
  applyData(Object.fromEntries(dataKeys.map(k=>[A.KEYS[k],r[A.KEYS[k]]])));
  // An initial read or explicit reload must not replace a newer live sample.
  for(const delta of changes)applyData(delta);
 }finally{if(loading===changes)loading=null;}
}
const scheduleRender=()=>{
 if(renderTimer||!dirty.size)return;
 renderTimer=setTimeout(()=>{
  renderTimer=0;
  if(!$('app').hidden&&!$('analytics-root').hidden)renderVisible(dirty);
  dirty.clear();
 },96);
};
chrome.storage.onChanged.addListener((c,area)=>{
 if(area!=='local'||!loading&&($('app').hidden||$('analytics-root').hidden))return;
 if(AUTO_KEY in c||SYNC_KEY in c){
  if(AUTO_KEY in c){autoRevision++;syncEnabled=c[AUTO_KEY].newValue!==false;}
  if(SYNC_KEY in c){syncRevision++;syncInfo=c[SYNC_KEY].newValue;}
  renderSync();
  dirty.add('sync');
 }
 // Storage changes already carry the whole changed map. Do not re-read all
 // posts and snapshots when only a diagnostic or sync state has changed.
 const delta={};
 for(const key of dataKeys)if(A.KEYS[key] in c){
  delta[A.KEYS[key]]=c[A.KEYS[key]].newValue;
  dirty.add(key);
 }
 if(Object.keys(delta).length){
  if(loading)loading.push(delta);
  if(analyticsReady)applyData(delta);
 }
 if(analyticsReady)scheduleRender();
});
// 正在输入时不重绘，免得把没保存的字冲掉
const editing=()=>/^(INPUT|SELECT|TEXTAREA)$/.test(document.activeElement?.tagName||'')&&document.activeElement.type!=='checkbox';

// The panel and older local view fixtures call this loader by its legacy
// name. Analytics is free; opening it only reads local data.
let analyticsReady=false,opening=null;
async function checkLicense(refreshData=false){
 if(analyticsReady&&!refreshData)return;
 if(!opening)opening=load().then(()=>{
  analyticsReady=true;$('app').hidden=false;renderAll();
 }).finally(()=>{opening=null;});
 return opening;
}

// ---------- 分页 ----------
const TABS=['overview','qual','top','vel','radar','data','diag'];
function selectTab(name,writeHash=true){
 for(const t of TABS){
  $('tab-'+t).setAttribute('aria-selected',String(t===name));
  $('p-'+t).hidden=t!==name;
 }
 $('trend').hidden=['radar','data','diag'].includes(name);
 if(analyticsReady)renderVisible();
 if(writeHash)history.replaceState(null,'','#analytics-'+name);
}
for(const t of TABS)$('tab-'+t).addEventListener('click',()=>selectTab(t));

// ---------- 周期 / 收益 ----------
const payouts=()=>Array.isArray(st.ledger.payouts)?st.ledger.payouts:[];
function currentEstimate(now=Date.now()){return A.summary(st,now);}
const count=n=>Number.isFinite(n)?Math.round(n).toLocaleString('en-US'):'—';
const svg=(name,attrs)=>{const el=document.createElementNS('http://www.w3.org/2000/svg',name);for(const [key,val] of Object.entries(attrs))el.setAttribute(key,val);return el;};
const hasCycleData=sum=>!!sum.cyc&&Number.isFinite(sum.est.accruedViews);
function renderTrend(sum,now){
 const x=sum.week.some(d=>Number.isFinite(d.all)),e=sum.est;
 const days=x?sum.week.map(d=>d.t):A.localDayStarts(now,7);
 const posts=Object.values(st.posts).filter(p=>Number.isFinite(p?.views)&&Number.isFinite(p.createdAt));
 // 绝不能把未覆盖日期当作「零曝光」。有读数且确实为零则照常展示。
 const values=x?sum.week.map(d=>d.all):A.dailyImpressions(st.posts,days,now).map((n,i)=>
  posts.some(p=>p.createdAt<(days[i+1]??now)&&(p.snaps?.at(-1)?.[0]??p.lastSeen)>days[i])?n:null);
 const missing=values.filter(n=>!Number.isFinite(n)).length;
 const cycleData=hasCycleData(sum);
 const usd=n=>cycleData?A.fmtUsd(n):'—';
 const metrics=[['今日曝光',count(values[6])],['近 7 天曝光',missing?'—':count(values.reduce((s,v)=>s+v,0))],['本期累计预估',usd(e.earnedSoFar)],['整期预估',usd(e.projectedEarnings)]];
 $('numbers').replaceChildren(...metrics.map(([label,v])=>h('div',{},label,h('strong',{},v))));
 $('source').textContent=(x?'X 每日曝光 · UTC':'每日曝光估算 · 本地时间')+(missing?' · 缺 '+missing+' 天读数':'')+' · 收益为预估值';
 const target=$('plot');target.replaceChildren();
 if(missing===7){target.append(h('p',{class:'empty'},'暂无曝光读数'));return;}
 const graph=svg('svg',{viewBox:'0 0 600 150',preserveAspectRatio:'none','aria-hidden':'true'});
 const defs=svg('defs',{}),grad=svg('linearGradient',{id:'area',gradientUnits:'userSpaceOnUse',x1:0,x2:0,y1:0,y2:144});
 for(const [offset,opacity] of [[0,.36],[1,0]])grad.append(svg('stop',{offset,'stop-color':'#749eff','stop-opacity':opacity}));
 const stroke=svg('linearGradient',{id:'trend-line',gradientUnits:'userSpaceOnUse',x1:0,x2:600,y1:0,y2:0});
 for(const [offset,color] of [[0,'#64edff'],[.48,'#8da9ff'],[1,'#e3a7ff']])stroke.append(svg('stop',{offset,'stop-color':color}));
 defs.append(grad,stroke);graph.append(defs);target.append(graph);
 for(const y of [24,64,104,144])graph.append(svg('path',{d:'M0 '+y+'H600',stroke:'var(--line)','stroke-dasharray':'3 4'}));
 const max=Math.max(1,...values.filter(Number.isFinite));
 let y0=null;
 values.forEach((value,i)=>{
  const x1=i*100,d=new Date(days[i]);
  const label=i===6?'今天':x?fmtDate(days[i]).slice(5).replace('-','/'):(d.getMonth()+1)+'/'+d.getDate();
  target.append(h('span',{class:'tick',style:'left:'+i/6*100+'%'},label));
  if(!Number.isFinite(value)){y0=null;return;}
  const y=144-value/max*120;
  if(y0!==null){
   const curve='M'+(x1-100)+' '+y0+' C'+(x1-60)+' '+y0+' '+(x1-40)+' '+y+' '+x1+' '+y;
   graph.append(svg('path',{d:curve+' V144 H'+(x1-100)+'Z',fill:'url(#area)'}),svg('path',{d:curve,stroke:'url(#trend-line)','stroke-width':3,'stroke-linecap':'round',fill:'none'}));
  }
  y0=y;
  const hint=label+' · '+count(value)+' 曝光';
  target.append(h('span',{tabindex:0,class:'point',style:'left:'+i/6*100+'%;top:'+y/1.5+'%','data-tip':hint,'aria-label':hint}));
 });
}
// An X notification can be consulted by the user. This form never reads mail.
const openingLimit=(sum,now)=>Math.min(Math.floor(now/DAY)*DAY,(sum.payouts.at(-1)?.paidAt??Infinity)-DAY);
$('opening-form').addEventListener('submit',async e=>{
 e.preventDefault();
 const owner=st.me,field=$('opening-date'),date=parseDate(field.value),save=e.currentTarget.querySelector('button');
 if(!owner)return say('opening-status','请先在 X 登录当前账号。');
 if(!analyticsReady||save.disabled)return;
 save.disabled=true;
 try{
  const k=A.KEYS,r=await chrome.storage.local.get([k.me,k.settings,k.ledger]);
  if(r[k.me]!==owner||st.me!==owner)return say('opening-status','账号已切换，请重新确认开通日。');
  const now=Date.now(),s=A.summary({settings:r[k.settings],ledger:r[k.ledger]},now);
  if(s.opened!==null){await load();renderAll();return;}
  if(date===null||date<=0||date>openingLimit(s,now))return say('opening-status','开通日不能晚于今天，且须早于首笔发放日。');
  await store({[k.settings]:{...r[k.settings],rewardsStart:date}});
  await load();
  if(st.me===owner)$('s-rstart').value=fmtDate(date);
  renderAll();
 }catch{say('opening-status','保存失败，请重试。');}
 finally{save.disabled=false;}
});
const changeText=n=>n==null?'—':(n>0?'+':'')+count(n);
const direction=n=>n>0?'up':n<0?'down':'flat';
let historyKey='';
function renderVerified(now){
 const {yesterday:y,records}=A.verifiedHistory(st.ledger,now);
 say('verified-count',count(y?.verified));
 say('verified-delta',changeText(y?.change));
 $('verified-delta').dataset.direction=direction(y?.change);
 say('verified-rate',A.verifiedRate(y?.rate));
 say('verified-history-count',records.length?'每日记录 · '+records.length+' 天':'每日记录');
 $('verified-log').querySelector('summary').title=fmtDate(Math.floor(now/DAY)*DAY-DAY)+' UTC · '+(y?'点击查看每天的认证曝光和总曝光':'等待昨日完整读数');
 if(!$('verified-log').open)return;
 const stamp=JSON.stringify([st.me,records]);
 if(stamp===historyKey)return;
 historyKey=stamp;
 table($('verified-days'),[{t:'日期'},{t:'认证曝光'},{t:'较前日'},{t:'总曝光'},{t:'转化率'}],records.map(r=>[
  fmtDate(r.date),count(r.verified),h('span',{'data-direction':direction(r.change)},changeText(r.change)),count(r.total),A.verifiedRate(r.rate)
 ]),'暂无完整日线，等待 X 账号分析同步。');
}
$('verified-log').addEventListener('toggle',()=>{if(analyticsReady&&$('verified-log').open)renderVerified(Date.now());});
function renderOverview(now=Date.now(),sum=currentEstimate(now)){
 const {cyc,acc,est,cal,total,share}=sum,s=st.settings,xMode=sum.mode==='x';
 $('cycle-range').dataset.utcDay=String(Math.floor(now/DAY));
 renderVerified(now);
 const hasStart=sum.opened!==null;
 $('opening-form').hidden=hasStart;
 $('opening-date').max=fmtDate(openingLimit(sum,now));
 $('s-rstart').max=$('opening-date').max;
 if(hasStart)say('opening-status','开通日 '+fmtDate(sum.opened)+(sum.openingSource==='x'?' · 来源：X 原创内容奖励':' · 本账号已填写'));
 else if(!$('opening-date').value)say('opening-status',st.me?'':'请先在 X 登录当前账号。');
 renderTrend(sum,now);
 const paid=sum.lastPayout===null?'待同步':fmtDate(sum.lastPayout);
 const next=sum.nextPayout===null?'待同步':fmtDate(sum.nextPayout);
 const period=cyc?.first?'预计首发 '+next:'上次 '+paid+' · 下次 '+next;
 $('cycle-range').textContent=period+(cyc?(cyc.daysLeft?' · 还剩 '+cyc.daysLeft+' 天':' · 今天'):'');
 $('cycle-range').title='X 原创内容奖励页 · 日期按 UTC 显示'+(st.ledger.rewards?.t?' · 最近完整同步 '+fmtDateTime(st.ledger.rewards.t):'');
 const range=(start,end)=>fmtDate(start)+' 至 '+fmtDate(end-DAY);
 $('pay-period').textContent=cyc?(cyc.first?'首期':'本期')+'统计 '+range(cyc.start,cyc.end)+' · '+cyc.days+' 天 · UTC'+
  (now>=cyc.end?' · 已截止，待发放':''):'';
 $('pay-period').hidden=!cyc;
 $('pay-period').title=cyc?.source==='account'?'按本账号 X Analytics 的 Pay period 分组推算':'按已核对的 X Pay period 双周日期推算';
 const known=hasCycleData(sum);
 const prev=cal.previous;
 const rpmSub=prev?`${A.fmtUsd(prev.amount)} ÷ ${count(prev.verified)} × 1,000`:
  !sum.payouts.length?'等待首笔发放':!hasStart&&sum.payouts.length===1?'请填写开通日':'等待上期完整认证曝光';
 $('overview-cards').replaceChildren(
  xMode?card('本周期认证曝光',known?count(est.accruedViews):'—',known?`已覆盖 ${est.daysCovered} 天 · 总曝光 ${A.fmtCount(acc.total)}`:'暂无本期日线'):
  card('本周期曝光',known?A.fmtCount(est.accruedViews):'—',total!==null?'手动补充':known?`本期 ${acc.count} 条原创帖的累计曝光`:'暂无本期读数'),
  xMode||sum.totalEarned!==null?card('累计到账',A.fmtUsd(sum.totalEarned),'X 原创内容奖励'):
  card('估算认证曝光',known?A.fmtCount(est.monetizableSoFar):'—',`认证占比 ${A.fmtPct(share.value,1)}${share.measured?'（实测）':'（假设）'} · 回复占比 ${A.fmtPct(s.replyShare,0)}`),
  card('本期累计预估',known?A.fmtUsd(est.earnedSoFar):'—',prev?'按上期折算单价':'等待上期单价','accent'),
  card('整期预估',known?A.fmtUsd(est.projectedEarnings):'—',!known||est.projectedViews===null?'暂无足够数据':`按目前速度，整期约 ${A.fmtCount(est.projectedViews)} 曝光`,'accent'),
  card('上期每千次认证曝光',A.fmtRpm(est.rpm),rpmSub),
  ...(Number.isFinite(est.forecast90)?[card('未来 90 天（按近 14 天速度）',A.fmtUsd(est.forecast90),'粗略外推，只供参考')]:[]),
 );
 $('overview-note').textContent=cyc?'按 X Pay period 估算。首期从开通日按整天计，认证曝光不等于 X 合格曝光。':
  !hasStart?'开通日用于首期预估，不会自动倒推。':'等待 X 提供完整发放日期，不按固定天数推算。';
 $('cycle-total-form').closest('details').hidden=!cyc||xMode;
 if(!cycleDirty)$('cycle-total').value=total!==null?String(total):'';
 table($('past-cycles'),[{t:'X 发放日',cls:'text'},{t:'估算统计期（UTC）'},{t:'天数'},{t:'认证曝光'},{t:'实际到账'},{t:'折算 / 千次'}],sum.payouts.slice(0,4).map(p=>{
  const span=sum.intervals.find(r=>r.paidAt===p.paidAt),rate=cal.rows.find(r=>r.paidAt===p.paidAt);
  return [fmtDate(p.paidAt),span?(span.first?'首期 ':'')+range(span.start,span.endMs):'—',span?(span.endMs-span.start)/DAY+' 天':'—',count(rate?.verified),A.fmtUsd(p.amount),A.fmtRpm(rate?.rpm)];
 }),'还没有 X 发放记录。');
}
$('cycle-total-form').addEventListener('submit',async e=>{
 e.preventDefault();
 const n=A.parseCount($('cycle-total').value);
 if(n===null){say('overview-note','没看懂这个数字，请填像 1,250,000 或 125万 这样的写法。');return;}
 const {cyc}=currentEstimate();
 if(!cyc)return;
 await patchLedger(l=>{l.cycleTotals={...(l.cycleTotals||{}),[cyc.end]:n};});cycleDirty=false;await load();renderAll();
});
$('cycle-total-clear').addEventListener('click',async()=>{
 const {cyc}=currentEstimate();if(!cyc)return;
 const totals={...(st.ledger.cycleTotals||{})};delete totals[cyc.end];
 await patchLedger(l=>Object.assign(l,{cycleTotals:totals}));cycleDirty=false;await load();renderAll();
});

// ---------- 达标 ----------
const qualHistory=()=>(Array.isArray(st.ledger.history)?st.ledger.history:[]).filter(x=>x&&Number.isFinite(x.t)).sort((a,b)=>a.t-b.t);
function renderQual(q=currentEstimate().qual){
 const s=st.settings,hist=qualHistory(),last=hist[hist.length-1]||null;
 $('qual-rule').textContent=`门槛：近 90 天认证曝光 ≥ ${A.fmtCount(s.targetImpressions)}（回复不算）· 认证粉丝 ≥ ${s.targetFollowers}`;
 const eta=q.impressionsMet?'曝光已达标':q.etaDays===null?'—':`${Math.ceil(q.etaDays)} 天后`;
 $('qual-cards').replaceChildren(
  card('认证曝光（近 90 天）',A.fmtCount(q.impr90),q.remaining!==null?(q.remaining?`还差 ${A.fmtCount(q.remaining)}`:'已超过门槛'):'暂无认证曝光记录'),
  card('认证粉丝',q.followers===null?'—':String(q.followers),q.followersLeft!==null?(q.followersLeft?`还差 ${q.followersLeft} 个`:'已超过门槛'):null),
  card('预计达标',eta,q.etaAt&&!q.impressionsMet?`${fmtDate(q.etaAt)} 前后 · 日增 ${A.fmtCount(q.dailyRate)}（${q.rateBasis==='snapshots'?'按你的记录':'按近 14 天发帖估算'}）`:q.dailyRate!==null&&q.dailyRate<=0?'近期没有净增长':null,q.met?'good':'accent'),
 );
 const bar=(label,value,total,pct)=>h('div',{class:'bar-row'},
  h('div',{class:'top'},h('span',{},label),h('span',{},value===null?'—':`${A.fmtCount(value)} / ${A.fmtCount(total)} · ${A.fmtPct(pct,1)}`)),
  value===null?null:h('div',{class:'meter'+(pct>=1?' done':''),role:'progressbar','aria-valuemin':0,'aria-valuemax':100,'aria-valuenow':Math.round((pct||0)*100)},h('i',{style:`width:${Math.round((pct||0)*1000)/10}%`})));
 $('qual-bars').replaceChildren(bar('认证曝光',q.impr90,q.target,q.pct||0),bar('认证粉丝',q.followers,q.followersTarget,q.followersPct||0));
 $('qual-history').replaceChildren(...(hist.length?hist.slice(-12).reverse().map(x=>h('div',{class:'row'},
  h('span',{},`${fmtDateTime(x.t)} · 曝光 ${x.impr90==null?'—':A.fmtCount(x.impr90)} · 粉丝 ${x.followers==null?'—':x.followers} · ${x.src==='net'?'X 数据':x.src==='page'?'页面读取':'手填'}`),
  h('button',{type:'button',class:'secondary',onclick:()=>removeHistory(x.t)},'删除'))):[h('div',{class:'empty'},'还没有记录。')]));
}
async function removeHistory(t){
 await patchLedger(l=>Object.assign(l,{history:qualHistory().filter(x=>x.t!==t)}));await load();renderAll();
}
$('qual-form').addEventListener('submit',async e=>{
 e.preventDefault();
 const impr=$('qual-impr').value.trim()?A.parseCount($('qual-impr').value):null,fol=$('qual-fol').value.trim()?A.parseCount($('qual-fol').value):null;
 if(($('qual-impr').value.trim()&&impr===null)||($('qual-fol').value.trim()&&fol===null)||(impr===null&&fol===null))return say('qual-status','数字没看懂：请填像 312,450、31万 这样的写法，至少填一项。');
 const prev=qualHistory().slice(-1)[0];
 const entry={t:Date.now(),impr90:impr??prev?.impr90??null,followers:fol??prev?.followers??null,src:'manual'};
 await patchLedger(l=>Object.assign(l,{history:[...qualHistory(),entry].slice(-120)}));
 $('qual-impr').value='';$('qual-fol').value='';say('qual-status','已记录。');await load();renderAll();
});

// ---------- Top10 ----------
let topRows=[];
function renderTop(){
 const now=Date.now();
 const {rows,considered}=A.topPosts(st.posts,{now,days:Number($('top-days').value),sortBy:$('top-sort').value,kind:$('top-kind').value,limit:10});
 topRows=rows;
 const total=Object.keys(st.posts).length;
 $('top-note').textContent=total?`范围内共 ${considered} 条原创${$('top-kind').value==='article'?'文章':'帖子'}（本机共记录 ${total} 条）。`+($('top-sort').value==='rate'?'互动率 = (点赞+回复+转发+收藏) ÷ 曝光，曝光不足 100 的不参与。':''):'本机暂无原创帖记录。';
 table($('top-table'),[{t:'#'},{t:'帖子',cls:'text'},{t:'发布'},{t:'曝光'},{t:'点赞'},{t:'回复'},{t:'转发'},{t:'互动率'}],rows.map((p,i)=>[
  String(i+1),
  h('a',{href:`https://x.com/${encodeURIComponent(p.account)}/status/${p.id}`,target:'_blank',rel:'noopener noreferrer'},p.text||'（无文字）'),
  fmtDate(p.createdAt),A.fmtCount(p.views),A.fmtCount(p.likes),A.fmtCount(p.replies),A.fmtCount(p.reposts),A.fmtPct(p.rate,2)]),'这个范围内没有符合的帖子。');
}
for(const id of ['top-days','top-sort','top-kind'])$(id).addEventListener('change',renderTop);
$('top-copy').addEventListener('click',async()=>{
 const text=topRows.map((p,i)=>`${i+1}. ${p.text||'（无文字）'}\n   曝光 ${A.fmtCount(p.views)} · 点赞 ${A.fmtCount(p.likes)} · 回复 ${A.fmtCount(p.replies)} · 互动率 ${A.fmtPct(p.rate,2)}\n   https://x.com/${p.account}/status/${p.id}`).join('\n');
 try{await navigator.clipboard.writeText(text);say('top-note','已复制。');}catch{say('top-note','复制失败，请手动选择。');}
});

// ---------- 流速 ----------
function speed(level,vel){
 return h('span',{class:'heat','data-level':level,title:A.velocityTitle(vel)},A.velocityIcon(level),(vel.approx&&vel.perHour?'≈':'')+A.speedCount(vel.perHour)+'/h');
}
function renderAccountHour(now=Date.now()){
 const info=A.hourDisplay(st.me?st:{},now),row=$('account-hour');
 const text=[info.basis,info.pace,info.stamp,info.value,info.title].join('|');
 if(row.dataset.reading===text)return;
 row.dataset.reading=text;row.dataset.basis=info.basis;row.title=info.title;
 if(info.pace)row.dataset.pace=info.pace;
 else delete row.dataset.pace;
 row.replaceChildren(A.velocityIcon(2,20),h('span',{},info.label),h('strong',{},info.value),h('small',{},info.stamp));
}
let velocityStamp='';
function renderVelocity(){
 const now=Date.now(),v=st.settings.velocity;
 renderAccountHour(now);
 const {rows:shown,label,empty}=A.exposureList(st,now);
 const stamp=JSON.stringify([st.me,v,label,empty,shown.map(({p,vel})=>
  [p.id,p.text,p.account,p.createdAt,vel.start,vel.end,vel.delta,vel.source])]);
 if(velocityStamp===stamp)return;
 velocityStamp=stamp;
 $('vel-count').textContent=label;
 $('vel-rule').textContent=`覆盖率 = 已测速主帖数 ÷ 本机记录的近 ${A.EXPOSURE_POST_HOURS} 小时本人主帖数。按最近 30 分钟实测流速取前 ${A.EXPOSURE_LIMIT} 条。起步 ≥${A.fmtShort(v.sprout)} · 上升 ≥${A.fmtShort(v.rocket)} · 爆发 ≥${A.fmtShort(v.fire)}`;
 table($('vel-table'),[{t:'单帖流速'},{t:'帖子',cls:'text'},{t:'发布于'},{t:'采样于'},{t:'区间新增'},{t:'口径'}],shown.map(({p,vel})=>{
  const level=A.heatLevel(vel.perHour,v);
  return [speed(level,vel),
   h('a',{href:`https://x.com/${encodeURIComponent(p.account)}/status/${p.id}`,target:'_blank',rel:'noopener noreferrer'},p.text||'（无文字）'),
   fmtDateTime(p.createdAt),h('span',{title:A.velocityTitle(vel)},fmtDateTime(vel.end)),
   '+'+count(vel.delta),A.velocityLabel(vel)];
 }),empty);
 $('vel-foot').textContent='同口径采样优先间隔 10 分钟，至少 5 分钟。末次采样不超过 15 分钟。≈ 表示按实际间隔折算为每小时流速。';
}

// The three views share a navigation slot, not their metrics or limits.
let board='all';
const boardControls=document.querySelectorAll('#p-radar [data-board]');
for(const button of boardControls)button.addEventListener('click',()=>{
 if(!analyticsReady||board===button.dataset.board)return;
 board=button.dataset.board;
 renderRadar();
});
function renderRadar(){
 for(const button of boardControls)button.setAttribute('aria-pressed',String(button.dataset.board===board));
 $('hot-board').hidden=board==='radar';
 $('timeline-board').hidden=board!=='radar';
 const now=Date.now(),{items,sampleCount}=A.hotspots(st,now);
 const matches=items.filter(p=>p.isHighMatch);
 say('hot-count',String(items.length));
 say('match-count',String(matches.length));
 if(board==='radar'){renderTimeline();return;}
 say('match-rule',sampleCount?'从本人 '+sampleCount+' 条高曝光原创帖提取关键词。匹配 ≥24 分或命中至少两个不同词组，即为高匹配。':'暂无可用于匹配的原创帖。同步本人原创帖后会自动匹配。');
 const rows=board==='match'?matches:items;
 const empty=!st.me?'等待识别当前 X 账号。':board==='match'&&!sampleCount?'暂无本人原创帖样本，同步后会自动匹配。':
  !items.length?'浏览 X 首页、探索或搜索后，符合条件的帖子会自动出现在这里。':'暂无高匹配帖子，可切回全部热点。';
 const heads=[{t:'#',cls:'rank'},{t:'帖子',cls:'text'},{t:'曝光',cls:'views'},{t:'发布均速',cls:'average'},{t:'热度',cls:'score'},{t:'匹配',cls:'match'}];
 const focused=$('hotspot-table').contains(document.activeElement)?document.activeElement.href:null;
 table($('hotspot-table'),heads,rows.map((p,i)=>{
  const {id,author,text,createdAt,views,perHour,score,partial,matchScore,isHighMatch,matchedTerms}=p;
  const mins=Math.floor((now-createdAt)/A.MIN);
  const age=mins<1?'刚刚':mins<60?mins+' 分钟前':Math.floor(mins/60)+' 小时前';
  const meta=h('span',{class:'hot-meta'},h('b',{},'@'+author),h('time',{title:fmtDateTime(createdAt)},age),
   matchedTerms.length?h('span',{class:'terms'},matchedTerms.join(' · ')):null);
  const link=h('a',{href:'https://x.com/'+author+'/status/'+id,target:'_blank',rel:'noopener noreferrer',
   title:'@'+author+' · '+fmtDateTime(createdAt)+' · '+count(views)+' 曝光\n'+text},h('span',{class:'hot-text',dir:'auto'},text),meta);
  const match=h('span',{class:isHighMatch?'is-match':'',title:!sampleCount?'暂无原创帖样本':
   matchedTerms.length?(isHighMatch?'高匹配':'命中')+' · '+matchedTerms.join('、'):'未命中关键词'},sampleCount?String(matchScore):'—');
  return [String(i+1).padStart(2,'0'),link,h('span',{title:count(views)},A.homeSpeedText(views)),
   h('span',{title:'发布均速 '+A.speedCount(perHour)+'/h'+(mins<6?' · 新帖按 6 分钟折算':'')},A.homeSpeedText(perHour)+'/h'),
   h('span',{title:partial?'部分互动数据缺失，热度为估算值':'综合热度，满分 100'},(partial?'≈':'')+score),match];
 }),empty);
 if(focused)Array.from($('hotspot-table').querySelectorAll('a')).find(a=>a.href===focused)?.focus({preventScroll:true});
}
function renderTimeline(){
 const rows=A.radarPosts(st),v=st.settings.velocity;
 $('radar-note').textContent=`你刷到的起量帖 · 近 ${v.windowHours} 小时发布 · ≥ ${A.fmtCount(v.sprout)}/h · ${rows.length} 条`;
 table($('radar-table'),[{t:'流速 ↓'},{t:'帖子',cls:'text'},{t:'发布于',cls:'published'},{t:'曝光',cls:'views'}],
  rows.map(({id,author,text,createdAt,views,vel,level})=>{
   const link=h('a',{href:`https://x.com/${author}/status/${id}`,target:'_blank',rel:'noopener noreferrer',
    title:`@${author} · ${fmtDateTime(createdAt)} · ${A.fmtCount(views)} 曝光\n${text}`},
    h('span',{},'@'+author),text||'查看原帖');
   return [speed(level,vel),link,fmtDateTime(createdAt),count(views)];
  }),'暂未刷到起量帖，浏览 X 时间线后会自动更新。');
}

// ---------- 设置 / 收益记录 ----------
function fillSettings(){
 const s=st.settings;
 $('s-verified').value=+(s.verifiedShare*100).toFixed(2);$('s-reply').value=+(s.replyShare*100).toFixed(2);
 $('s-rstart').value=s.rewardsStart!=null?fmtDate(s.rewardsStart):'';
 $('s-target-impr').value=s.targetImpressions;$('s-target-fol').value=s.targetFollowers;
 $('s-v1').value=s.velocity.sprout;$('s-v2').value=s.velocity.rocket;$('s-v3').value=s.velocity.fire;
 $('s-vwin').value=s.velocity.windowHours;$('s-vmin').value=s.velocity.minViews;$('s-scan').value=s.scanMaxScreens;
}
$('settings-form').addEventListener('submit',async e=>{
 e.preventDefault();
 const n=id=>Number($(id).value);
 const next=A.mergeSettings({
  verifiedShare:n('s-verified')/100,replyShare:n('s-reply')/100,manualRpm:st.settings.manualRpm,
  cycleAnchorEnd:st.settings.cycleAnchorEnd,
  rewardsStart:parseDate($('s-rstart').value),
  targetImpressions:n('s-target-impr'),targetFollowers:n('s-target-fol'),
  velocity:{sprout:n('s-v1'),rocket:n('s-v2'),fire:n('s-v3'),windowHours:n('s-vwin'),minViews:n('s-vmin')},
  scanMaxScreens:n('s-scan'),
 });
 if(next.rewardsStart!==null&&(next.rewardsStart<=0||next.rewardsStart>openingLimit(currentEstimate(),Date.now())))return say('settings-status','开通日不能晚于今天，且须早于首笔发放日。');
 const owner=(await chrome.storage.local.get(A.KEYS.me))[A.KEYS.me]||'';
 if(owner!==st.me||!owner&&next.rewardsStart!==null)return say('settings-status','请先确认当前 X 账号，重新打开设置。');
 await store({[A.KEYS.settings]:next});settingsDirty=false;await load();renderAll();say('settings-status','已保存。');
});
$('s-reset').addEventListener('click',async()=>{await store({[A.KEYS.settings]:A.mergeSettings()});settingsDirty=false;await load();renderAll();say('settings-status','已恢复默认。');});

function renderPayouts(){
 const list=payouts().filter(Boolean).sort((a,b)=>(b.paidAt??b.endMs)-(a.paidAt??a.endMs));
 $('payout-list').replaceChildren(...(list.length?list.map(p=>h('div',{class:'row'},
  h('span',{},(p.src==='x'?'X 发放 '+fmtDate(p.paidAt):'手动记录 '+fmtDate(p.endMs-1))+' · '+A.fmtUsd(p.amount)+(Number.isFinite(p.impr)?' · 总曝光 '+A.fmtCount(p.impr):'')),
  h('button',{type:'button',class:'secondary',onclick:()=>removePayout(p)},'删除'))):[h('div',{class:'empty'},'还没有收益记录。')]));
}
async function removePayout(target){
 await patchLedger(l=>{l.payouts=(l.payouts||[]).filter(p=>target.src==='x'?p.src!=='x'||(p.paidAt??p.endMs)!==(target.paidAt??target.endMs):p.src==='x'||p.endMs!==target.endMs);});await load();renderAll();
}
$('payout-form').addEventListener('submit',async e=>{
 e.preventDefault();
 const d=parseDate($('po-date').value),amount=Number($('po-amount').value);
 const impr=$('po-impr').value.trim()?A.parseCount($('po-impr').value):null;
 if(d===null||!Number.isFinite(amount)||amount<0||($('po-impr').value.trim()&&impr===null))return say('payout-status','日期、金额或曝光的写法有误。');
 // 补录的统计截止日不移动到其他日期，也不参与 X 发放日期判断。
 const end=d+DAY;
 const rec={endMs:end,amount,...(impr!==null?{impr}:{})};
 await patchLedger(l=>{l.payouts=[...(l.payouts||[]).filter(p=>p.src==='x'||p.endMs!==end),rec];});
 $('po-amount').value='';$('po-impr').value='';say('payout-status','已记录。');await load();renderAll();
});

// ---------- 导入导出 / 清除 ----------
const finite=v=>typeof v==='number'&&Number.isFinite(v)?v:null;
function cleanPost(p){
 if(!p||typeof p!=='object'||!/^\d{10,20}$/.test(String(p.id)))return null;
 return {id:String(p.id),account:String(p.account||'').toLowerCase().replace(/[^a-z0-9_]/g,'').slice(0,15),text:String(p.text||'').slice(0,200),
  createdAt:finite(p.createdAt),kind:p.kind==='article'?'article':'post',views:finite(p.views),likes:finite(p.likes),replies:finite(p.replies),
  reposts:finite(p.reposts),bookmarks:finite(p.bookmarks),firstSeen:finite(p.firstSeen)??Date.now(),lastSeen:finite(p.lastSeen)??Date.now(),
  snaps:A.mergeSnaps([],p.snaps)};
}
$('analytics-export').addEventListener('click',()=>{
 const body={app:'dengshen-analytics',version:1,exportedAt:Date.now(),posts:st.posts,ledger:st.ledger,settings:st.settings};
 download(`灯神数据备份-${fmtDate(Date.now())}.json`,new Blob([JSON.stringify(body)],{type:'application/json'}));
 say('data-status','已导出。备份里有你的帖子文字和收益记录，请妥善保管。');
});
$('import').addEventListener('change',async e=>{
 const file=e.target.files?.[0];e.target.value='';if(!file)return;
 try{
  if(file.size>30*1024*1024)throw Error('文件过大');
  const body=JSON.parse(await file.text());
  if(body?.app!=='dengshen-analytics'||body.version!==1)throw Error('不是灯神的数据备份');
  const posts={...st.posts};
  for(const raw of Object.values(body.posts||{})){const p=cleanPost(raw);if(p&&(!posts[p.id]||p.lastSeen>=(posts[p.id].lastSeen||0)))posts[p.id]=p;}
  const L=body.ledger&&typeof body.ledger==='object'?body.ledger:{};
  const hist=[...qualHistory(),...(Array.isArray(L.history)?L.history:[]).filter(x=>x&&finite(x.t)!==null).map(x=>({t:x.t,impr90:finite(x.impr90),followers:finite(x.followers),src:['page','net'].includes(x.src)?x.src:'manual',...(finite(x.total)!==null?{total:x.total}:{})}))];
  const seen=new Set(),dedup=hist.filter(x=>!seen.has(x.t)&&seen.add(x.t)).sort((a,b)=>a.t-b.t).slice(-120);
  const po=new Map(payouts().map(p=>[p.src==='x'?'x:'+(p.paidAt??p.endMs):p.endMs,p]));
  for(const p of Array.isArray(L.payouts)?L.payouts:[])if(finite(p?.endMs)!==null&&finite(p.amount)!==null&&p.amount>=0&&!po.has('x:'+(p.paidAt??p.endMs)))po.set(p.endMs,{endMs:p.endMs,amount:p.amount,...(finite(p.impr)!==null?{impr:p.impr}:{})});
  const totals={...(st.ledger.cycleTotals||{})};
  for(const [k,v] of Object.entries(L.cycleTotals||{}))if(/^\d+$/.test(k)&&finite(v)!==null)totals[k]=v;
  await store({[A.KEYS.posts]:A.prunePosts(posts,Date.now()),[A.KEYS.ledger]:{...st.ledger,history:dedup,payouts:[...po.values()],cycleTotals:totals},
   ...(body.settings?{[A.KEYS.settings]:A.mergeSettings(body.settings)}:{})});
  await load();renderAll();say('data-status','已导入并与现有数据合并。');
 }catch(err){say('data-status','导入失败：'+(err?.message||'文件格式不对'));}
});
$('analytics-clear').addEventListener('click',async()=>{
 if(!confirm('清除灯神保存在本机的全部分析数据（帖子记录、收益记录、达标记录、设置）？\n\n不会影响你的 X 账号和灯神的其他功能，也无法撤销。'))return;
 await chrome.storage.local.remove(Object.values(A.KEYS).filter(k=>k!==A.KEYS.me));
 settingsDirty=cycleDirty=false;await load();renderAll();say('data-status','已清除。');
});

// ---------- 诊断 ----------
function renderDiag(){
 const posts=Object.values(st.posts),times=posts.map(p=>p.createdAt).filter(Number.isFinite);
 const rows=[
  ['本机识别的 X 账号',st.me?'@'+st.me:'尚未识别'],
  ['已记录原创帖',String(posts.length)],
  ['记录范围',times.length?`${fmtDate(Math.min(...times))} 至 ${fmtDate(Math.max(...times))}`:'—'],
  ['其中带曝光数的',String(posts.filter(p=>Number.isFinite(p.views)).length)],
  ['达标记录',String(qualHistory().length)],['收益记录',String(payouts().length)],
  ['他人新帖观察',String(Object.keys(st.watch).length)],
 ];
 const d=st.diag||{};
 if(d.sweep)rows.push(['最近一次读取页面',`${fmtDateTime(d.sweep.t)} · 看到 ${d.sweep.seen} 张帖子卡，其中本人 ${d.sweep.mine} 张${d.sweep.me?'':'（没找到登录账号）'}`]);
 if(d.net)rows.push(['最近一次读到 X 数据',`${fmtDateTime(d.net.t)} · 接口 ${d.net.op} · ${d.net.seen} 条帖子，其中本人原创 ${d.net.mine} 条`]);
 if(d.creatorNet)rows.push(['最近一次创作者接口',`${fmtDateTime(d.creatorNet.t)} · ${d.creatorNet.op} · ${d.creatorNet.found?.length?'识别出 '+d.creatorNet.found.join('、'):'没认出认证曝光/粉丝字段'}`],
  ['相关字段（只有名字，没有数值）',d.creatorNet.paths?.length?d.creatorNet.paths.join('\n'):'无']);
 if(d.account)rows.push(['最近一次账号分析',`${fmtDateTime(d.account.t)} · 读到 ${d.account.days} 天日线（共存 ${d.account.total} 天）${d.account.vf!=null?' · 认证粉丝 '+d.account.vf:''}`]);
 if(d.rewards)rows.push(['最近一次收益页',`${fmtDateTime(d.rewards.t)} · ${d.rewards.payouts} 笔到账${d.rewards.total?' · 累计':''}${d.rewards.next?' · 下次发放日':''}`]);
 if(d.cleanup)rows.push(['清理旧数据',`${fmtDateTime(d.cleanup.t)} · 移除 ${d.cleanup.removed} 条空记录`]);
 if(d.creator)rows.push(['最近一次创作者页',`${fmtDateTime(d.creator.t)} · ${d.creator.path} · ${d.creator.found?.length?'读到 '+d.creator.found.join('、'):'暂无读数'}`]);
 if(d.scan)rows.push(['最近一次主页扫描',`${fmtDateTime(d.scan.t)} · 滚动 ${d.scan.screens} 屏，读到 ${d.scan.seen} 条，新增 ${d.scan.added} 条`]);
 $('diag-body').replaceChildren(...rows.map(([k,v])=>h('div',{class:'kv'},h('b',{},k),h('span',{},v))),
  h('div',{class:'empty'},'如果「看到的帖子卡」一直是 0：确认已登录 X、页面在前台，并刷新一次 x.com。X 改版后读不到曝光数时，这里的数字会先变成 0。'));
}

// ---------- 扫描主页 ----------
let scanning=false;
const pause=ms=>new Promise(r=>setTimeout(r,ms));
async function scan(){
 if(scanning)return;
 if(!st.me)return say('scan-status','尚未识别当前 X 账号，暂时无法扫描。');
 scanning=true;$('scan').disabled=true;say('scan-status','正在打开你的主页…');
 try{
  const path='/'+st.me;
  const tabs=await chrome.tabs.query({url:'https://x.com/*'});
  let tab=tabs.find(t=>{try{return new URL(t.url).pathname.toLowerCase()===path;}catch{return false;}});
  if(tab){await chrome.tabs.update(tab.id,{active:true});await chrome.windows.update(tab.windowId,{focused:true});}
  else{tab=await chrome.tabs.create({url:'https://x.com'+path,active:true});}
  for(let i=0;i<30;i++){const t=await chrome.tabs.get(tab.id);if(t.status==='complete')break;await pause(500);}
  await pause(2500);
  say('scan-status','正在滚动读取（最多约 1 分钟，请保持这个标签页在前台）…');
  let result=null;
  for(let i=0;i<8&&!result;i++){
   try{result=await chrome.tabs.sendMessage(tab.id,{kind:'DS_ANALYTICS_SCAN'});}catch{await pause(1500);}
  }
  if(!result)say('scan-status','没能联系到页面里的灯神。请刷新 x.com 标签页后再试。');
  else if(!result.ok)say('scan-status',{retired:'请刷新 x.com 后重试。','not-profile':'当前标签页不是你的主页，已停止。','no-self':'页面里没有找到登录账号，请确认已登录。'}[result.reason]||'扫描未完成：'+result.reason);
  else say('scan-status',`完成：滚动 ${result.screens} 屏，读到 ${result.seen} 条，新增 ${result.added} 条。`);
 }catch(err){say('scan-status','扫描失败：'+(err?.message||'未知错误'));}
 finally{scanning=false;$('scan').disabled=false;await load();renderAll();}
}
$('scan').addEventListener('click',scan);
$('open-creator').addEventListener('click',()=>{chrome.tabs.create({url:'https://x.com/settings/monetization'}).catch(()=>{});});

// ---------- 总绘制 ----------
function renderVisible(changes){
 if(!changes){clearTimeout(renderTimer);renderTimer=0;dirty.clear();}
 const changed=(...keys)=>!changes||changes.has('me')||keys.some(key=>changes.has(key));
 const now=Date.now();
 // The trend is shared; other views catch up on selection, not on each
 // individual account, profile or diagnostic write from the collector.
 if(!$('trend').hidden&&changed('posts','ledger','settings')){
  const sum=currentEstimate(now);
  if(!$('p-overview').hidden)renderOverview(now,sum);
  else renderTrend(sum,now);
  if(!$('p-qual').hidden)renderQual(sum.qual);
 }
 if(!$('p-top').hidden&&changed('posts'))renderTop();
 if(!$('p-vel').hidden&&changed('posts','ledger','settings','sync'))renderVelocity();
 if(!$('p-radar').hidden&&changed('posts','watch','settings'))renderRadar();
 if(!$('p-diag').hidden&&changed('diag','posts','watch','ledger'))renderDiag();
 if(!$('p-data').hidden&&changed('settings','ledger')){
  $('s-rstart').max=fmtDate(openingLimit(currentEstimate(now),now));
  renderPayouts();
  if(!settingsDirty&&!editing())fillSettings();
 }
}
function renderAll(){
 clearTimeout(renderTimer);renderTimer=0;dirty.clear();
 const now=Date.now(),sum=currentEstimate(now);
 renderOverview(now,sum);renderQual(sum.qual);renderTop();renderVelocity();renderPayouts();renderDiag();
 if(!$('p-radar').hidden)renderRadar();
 if(!settingsDirty&&!editing())fillSettings();
}

const visible=()=>!document.hidden&&!$('analytics-root').hidden&&!$('analytics-root').closest('.workspace').hidden;
const refresh=()=>{if(visible()){
 checkLicense();
 if(analyticsReady&&$('cycle-range').dataset.utcDay!==String(Math.floor(Date.now()/DAY))){
  renderOverview();
 }
 if(analyticsReady&&!$('p-vel').hidden)renderVelocity();
 if(analyticsReady&&!$('p-radar').hidden)renderRadar();
}};
document.addEventListener('visibilitychange',refresh);
setInterval(refresh,15000);
export function show(){
 const tab=location.hash.startsWith('#analytics-')?location.hash.slice(11):'';
 selectTab(TABS.includes(tab)?tab:'vel',false);
 checkLicense(true);
}
