// 灯神 7.0 · X 页面上的数据悬浮框。
// 固定于视口，可拖动、折叠；数据与控制共用一个浮层。
// 普通浏览页共享同一浮窗；私信、编辑、设置等页面只保留独立工具栏。
// 数据只读本机 chrome.storage.local（由 collector.js 记录），这里可查看趋势，手动补录留在数据页。
(()=>{
 const A=globalThis.DengshenAnalytics,RT=globalThis.XAssistantRuntime;
 if(!A||!RT||globalThis.__dengshenAnalyticsFloat)return;
 globalThis.__dengshenAnalyticsFloat=true;
 const DAY=A.DAY;
 const POS='dsGlassDockPositionV1',AUTO='dsAnalyticsAutoEnabledV1',SYNC='dsAnalyticsSyncV1';
 const st={posts:{},ledger:{},settings:A.mergeSettings(),me:'',auto:true,sync:{},ui:{collapsed:false,tab:'earn',days:7,sort:'views',kind:'post'}};
 let unlens=null,host=null,root=null,retired=false,renderTimer=0,mountTimer=0;

 // ---------- 显示范围 ----------
 function currentOwner(){
  const read=globalThis.DengshenXRead;
  const href=(read?read.profile():document.querySelector('[data-testid="AppTabBar_Profile_Link"]'))?.getAttribute('href')||'';
  const handle=href.match(/^\/([A-Za-z0-9_]{1,15})\/?$/)?.[1].toLowerCase();
  return handle&&handle===st.me.toLowerCase()?handle:'';
 }
 function routeAllowed(){
  // X 换页时个人链接可能短暂消失。登录账号只用于核对数据，不决定工具栏是否可展开。
  const p=location.pathname.toLowerCase();
  return !/^\/(messages|compose|settings|login|logout|account|intent|i\/(grok|chat|messages|articles?\/(edit|new|compose)|flow|display|oauth2|account_access))(\/|$)/.test(p);
 }

 // ---------- 主题：跟着 X 的背景色走 ----------
 function theme(){
  const skin=document.getElementById('x-assistant-float')?.dataset.skin;
  if(skin==='light'||skin==='dark')return skin;
  const c=getComputedStyle(document.body).backgroundColor.match(/\d+/g)?.map(Number)||[255,255,255];
  const lum=(0.299*c[0]+0.587*c[1]+0.114*c[2]);
  return lum>180?'light':c[2]>30&&lum>15?'dim':'dark';
 }

 // ---------- 数据 ----------
 const dataKeys=[A.KEYS.posts,A.KEYS.ledger,A.KEYS.settings,A.KEYS.me,AUTO,SYNC];
 function apply(r){
  if(A.KEYS.me in r){
   const me=typeof r[A.KEYS.me]==='string'?r[A.KEYS.me]:'';
   if(me!==st.me){st.posts={};st.ledger={};st.sync={};}
   st.me=me;
  }
  if(AUTO in r)st.auto=r[AUTO]!==false;
  if(SYNC in r)st.sync=r[SYNC]||{};
  if(POS in r&&!drag)position=validPosition(r[POS]);
  if(A.KEYS.posts in r)st.posts=r[A.KEYS.posts]||{};
  if(A.KEYS.ledger in r)st.ledger=r[A.KEYS.ledger]||{};
  if(A.KEYS.settings in r)st.settings=A.mergeSettings(r[A.KEYS.settings]);
  const ui=r[A.KEYS.ui];
  if(ui&&typeof ui==='object'){
   st.ui={collapsed:!!ui.collapsed,tab:['earn','hot','top','qual'].includes(ui.tab)?ui.tab:'earn',
    days:[7,30].includes(ui.days)?ui.days:7,sort:ui.sort==='rate'?'rate':'views',kind:ui.kind==='article'?'article':'post'};
  }
 }
 const saveUi=()=>RT.storage.set({[A.KEYS.ui]:st.ui}).catch(()=>{});

 // ---------- DOM 小工具 ----------
 function h(tag,attrs,...kids){
  const el=document.createElement(tag);
  for(const [k,v] of Object.entries(attrs||{})){
   if(v==null||v===false)continue;
   if(k==='class')el.className=v;else if(k==='style')el.style.cssText=v;
   else if(k.startsWith('on'))el.addEventListener(k.slice(2),v);
   else el.setAttribute(k,v===true?'':String(v));
  }
  for(const kid of kids.flat()){if(kid==null||kid===false)continue;el.append(kid.nodeType?kid:document.createTextNode(String(kid)));}
  return el;
 }
 const svg=(tag,attrs)=>{const el=document.createElementNS('http://www.w3.org/2000/svg',tag);for(const [k,v] of Object.entries(attrs))el.setAttribute(k,String(v));return el;};
 const postLink=(p,text)=>h('a',{href:`/${p.account||p.a}/status/${p.id}`,class:'post'},text);
 const localDate=ms=>{const d=new Date(ms);return `${d.getMonth()+1}月${d.getDate()}日`;};
 // X 的发放日、周期边界都是 UTC 日期，按 UTC 显示，避免在美洲时区往前错一天
 const utcDate=ms=>{const d=new Date(ms);return `${d.getUTCMonth()+1}月${d.getUTCDate()}日`;};

 // ---------- 挂载 ----------
 const GAP=10,DRAG_SLOP=5;
 let drag=null,position=null,resizeWatch=null,queued=false,snapMotion=null,pressed=false;
 function validPosition(v){
  return v&&Number.isFinite(v.x)&&Number.isFinite(v.y)&&typeof v.right==='boolean'&&typeof v.bottom==='boolean'?v:null;
 }
 function viewport(){
  return {w:document.documentElement.clientWidth||innerWidth,h:document.documentElement.clientHeight||innerHeight};
 }
 // Use one viewport anchor for the full dashboard, folded bar and standalone
 // wordmark. Distances from the nearest sides survive panel and window resizes.
 function surface(){
  if(host?.isConnected)return host;
  if(controls?.isConnected&&!controls.slot)return controls;
 }
 // X mounts its floating chat and Grok shortcuts after page load. Hit-test
 // through our own bar so we can also detect a shortcut directly underneath.
 function cornerTools(w,h){
  let left=w,top=h;
  for(let y=h-42;y>Math.max(0,h-270);y-=56){
   for(const node of document.elementsFromPoint(w-44,y)){
    if(node===host||controls?.contains(node)||host?.contains(node))continue;
    let target=null;
    for(let p=node;p&&p!==document.body&&p!==document.documentElement;p=p.parentElement){
     const fixed=getComputedStyle(p).position==='fixed';
     if(!target&&(fixed||p.matches('button,a,[role="button"],[role="link"],[data-testid="DMDrawer"],[data-testid="GrokDrawer"]'))){
      const r=p.getBoundingClientRect();
      if(r.width>=26&&r.width<=150&&r.height>=26&&r.height<=275)target=r;
     }
     if(!fixed)continue;
     if(target){left=Math.min(left,target.left);top=Math.min(top,target.top);}
     break;
    }
   }
  }
  return top<h?{left,top}:null;
 }
 function move(el,x,y){
  const {w,h}=viewport();
  const within=(n,max)=>Math.round(Math.min(Math.max(GAP,max-GAP),Math.max(GAP,n)));
  const left=within(x,w-el.offsetWidth),top=within(y,h-el.offsetHeight);
  if(el===controls){
   el.style.bottom='auto';
   const right=el.dataset.side==='right';
   el.style.right=right?w-left-el.offsetWidth+'px':'auto';
   el.style.left=right?'auto':left+'px';
  }else el.style.left=left+'px';
  el.style.top=top+'px';
  el.toggleAttribute('data-hints-below',top+el.offsetHeight<170);
 }
 function place(){
  if(retired||drag)return;
  const el=surface();if(!el)return;
  const {w,h}=viewport();
  const v=position||{right:true,bottom:true,x:16,y:w<560?74:18};
  const side=v.side??(v.x<=GAP&&v.x<v.y);
  const column=side&&(el===controls?h>=256:el.dataset.folded==='true'&&h>=330);
  el.toggleAttribute('data-vertical',column);
  el.toggleAttribute('data-expand-down',!column&&!v.bottom);
  el.toggleAttribute('data-grow-up',column&&v.bottom);
  el.dataset.side=v.right?'right':'left';
  const width=el.offsetWidth,height=el.offsetHeight;
  let x=v.right?w-width-v.x:v.x,y=v.bottom?h-height-v.y:v.y;
  // Offset only the rendered position. Never overwrite the user's anchor,
  // so the bar returns automatically if the native tools disappear.
  if(x+width>w-150&&y+height>h-275&&w>90){
   const tools=cornerTools(w,h);
   if(tools&&x+width+GAP>tools.left&&y+height+GAP>tools.top){
    const above=tools.top-height-GAP,before=tools.left-width-GAP;
    if(above>=GAP&&(side||before<GAP))y=above;
    else if(before>=GAP)x=before;
   }
  }
  move(el,x,y);
 }
 function savePosition(v){
  position=v;place();
  RT.storage.set({[POS]:v}).catch(()=>{});
 }
 function snapToEdge(el){
  const box=el.getBoundingClientRect(),{w,h}=viewport();
  const right=box.left>w-box.right,bottom=box.top>h-box.bottom;
  const dx=right?w-box.right:box.left,dy=bottom?h-box.bottom:box.top;
  // Compare the actual frame, not the pointer. Only the closest axis snaps;
  // keep the other one free even if the user lets go near a corner.
  const side=dx<=dy;
  savePosition({right,bottom,side,x:side?GAP:Math.round(dx),y:side?Math.round(dy):GAP});
  const to=el.getBoundingClientRect();
  if(!matchMedia('(prefers-reduced-motion: reduce)').matches&&el.animate){
   snapMotion=el.animate([{translate:(box.left-to.left)+'px '+(box.top-to.top)+'px'},{translate:'0px 0px'}],
    {duration:160,easing:'cubic-bezier(.18,.83,.25,1)'});
  }
 }
 function finish(e){
  if(!drag||drag.id!==e.pointerId)return;
  const prev=drag;drag=null;
  if(prev.capture.hasPointerCapture(e.pointerId))prev.capture.releasePointerCapture(e.pointerId);
  delete prev.el.dataset.dragging;
  delete prev.el.dataset.grabbed;
  if(e.type==='pointerup'&&prev.moved&&surface()===prev.el)snapToEdge(prev.el);
  else if(prev.moved)place();
  // Let a tap reach its original button before any deferred render swaps the DOM.
  if(queued){queued=false;requestAnimationFrame(render);}
 }
 function draggable(node,bar=false){
  node.classList.add('drag-handle');
  if(!bar)node.title='拖动悬浮框 · 松手自动吸附 · 双击复位';
  let swallow=false;
  node.addEventListener('pointerdown',e=>{
   if(drag||e.button!==0||!e.isPrimary||retired)return;
   swallow=false;
   if(e.target.closest('.acts,.ds-hint,.ds-device-card,input,select,a,summary')||!bar&&e.target.closest('button'))return;
   if(node!==controls&&e.composedPath().includes(controls))return;
   const el=surface();if(!el)return;
   // Preserve native clicks: capture on the pressed button, never on a parent
   // that would steal its pointerup. Only real travel consumes the click.
   const capture=e.target.closest('button')||node;
   try{capture.setPointerCapture(e.pointerId);}catch{return;}
   snapMotion?.cancel();snapMotion=null;
   el.dataset.grabbed='true';
   const r=el.getBoundingClientRect();
   drag={id:e.pointerId,el,handle:node,capture,x:e.clientX,y:e.clientY,left:r.left,top:r.top,moved:false};
  });
  node.addEventListener('pointermove',e=>{
   if(!drag||e.pointerId!==drag.id||drag.handle!==node)return;
   const x=e.clientX-drag.x,y=e.clientY-drag.y;
   if(!drag.moved&&Math.hypot(x,y)<DRAG_SLOP)return;
   swallow=drag.moved=true;drag.el.dataset.dragging='true';
   move(drag.el,drag.left+x,drag.top+y);
  });
  for(const type of ['pointerup','pointercancel','lostpointercapture'])node.addEventListener(type,finish);
  node.addEventListener('click',e=>{
   if(node!==controls&&e.composedPath().includes(controls))return;
   if(swallow&&e.detail!==0){e.preventDefault();e.stopImmediatePropagation();}
   swallow=false;
  },true);
  node.addEventListener('dblclick',e=>{
   if(!e.target.closest('button,a,.acts,.ds-hint')&&(!bar||e.target.closest('.grip')))savePosition(null);
  });
  return node;
 }
 // A light-DOM slot keeps the actual service buttons, their event handlers
 // and document selectors alive across analytics renders and X SPA remounts.
 let controls=null,miniHost=null,miniValue=null;
 // Use the measured account rate before abbreviating it, never the single-post thresholds.
 function liveAccount(now){
  return A.hourDisplay(currentOwner()?st:{ledger:{},auto:st.auto},now);
 }
 function miniReading(now){
  const {rate,title,pace}=liveAccount(now);
  const tip='账号总流速 · '+title;
  if(!rate)return {text:'—',tip,ready:false};
  const n=rate.perHour;
  const compact=n<1000?String(n):Number((n/1000).toFixed(n<100000?2:n<1000000?1:0))+'k';
  return {text:(rate.approx?'≈':'')+compact+'/h',ready:true,tip,pace};
 }
 function paintMini(el,info,grip=false){
  if(el.textContent!==info.text){
   el.textContent=info.text;
   if(info.ready)el.dataset.reading=info.text;
   else delete el.dataset.reading;
   el.toggleAttribute('data-tight',info.text.length>=9);
  }
  const title=info.tip+(grip?' · 拖动吸附，双击复位':' · 点击打开控制台');
  if(el.title!==title)el.title=title;
  if(el.dataset.pace!==info.pace){
   if(info.pace)el.dataset.pace=info.pace;
   else delete el.dataset.pace;
  }
  if(el.hasAttribute('data-ready')!==info.ready)el.toggleAttribute('data-ready',info.ready);
 }
 function updateMini(now=Date.now()){
  const brand=!retired&&controls?.dataset.glass&&!controls.slot
   &&controls.querySelector('[data-a="settings"]');
  if(!brand){
   miniHost?.remove();miniHost=miniValue=null;
   const grip=host?.isConnected&&root?.querySelector('.collapsed .grip');
   if(grip){
    const value=grip.querySelector('b');
    paintMini(value,miniReading(now),true);
    if(grip.title!==value.title)grip.title=value.title;
   }
   return;
  }
  if(!miniHost||miniHost.parentElement!==brand){
   miniHost=h('span',{class:'ds-compact-rate'});
   miniValue=h('span',{role:'status'});
   const shadow=miniHost.attachShadow({mode:'closed'});
   shadow.append(h('style',{},'span{display:block;font:650 11px/14px -apple-system,system-ui,sans-serif;font-variant-numeric:tabular-nums;color:#fff;white-space:nowrap;text-shadow:0 1px 2px #000b} span[data-ready]{font-weight:800} span[data-tight]{font-size:10px;letter-spacing:-.2px}'+RATE_CSS),miniValue);
   brand.append(miniHost);
  }
  paintMini(miniValue,miniReading(now));
 }
 const watchControls=new MutationObserver(()=>{syncControls();queueMount();});
 function releaseControls(){
  if(controls?.slot==='controls'){
   controls.removeAttribute('slot');
   document.documentElement.append(controls);
  }
  if(host)delete host.dataset.combined;
 }
 function findControls(){
  if(!controls){
   controls=document.getElementById('x-assistant-float');
   if(controls){
    watchControls.observe(controls,{attributes:true,attributeFilter:['data-glass','data-skin']});
    resizeWatch.observe(controls);
    draggable(controls,true);
   }
  }
 }
 function syncControls(){
  findControls();
  if(!controls||!controls.dataset.glass||retired||
     !host?.isConnected||!routeAllowed()){releaseControls();return;}
  if(controls.parentElement!==host||controls.slot!=='controls'){
   for(const key of ['left','right','top','bottom'])controls.style.removeProperty(key);
   delete controls.dataset.side;
   for(const name of ['data-hints-below','data-vertical','data-grow-up'])controls.removeAttribute(name);
   controls.slot='controls';host.append(controls);
  }
  if(!host.dataset.combined)host.dataset.combined='true';
 }
 function ensureHost(){
  if(!host){
   host=document.createElement('div');host.id='dengshen-analytics-dock';
   globalThis.DengshenGlass?.bind(host);
   root=host.attachShadow({mode:'closed'});
   root.addEventListener('pointerdown',e=>{if(e.button===0)pressed=true;},true);
   root.append(h('style',{},CSS));
   unlens=globalThis.DengshenGlass?.lens(root,host);
   host.dataset.mode='fixed';
   resizeWatch.observe(host);
  }
  return host;
 }
 function mount(){
  if(retired)return;
  findControls();
  if(!routeAllowed()){releaseControls();host?.remove();updateMini();place();return;}
  ensureHost();
  const reattach=!host.isConnected;
  if(host.parentElement!==document.body)document.body.append(host);
  syncControls();
  const th=theme();
  const hot=root.querySelector('.dock[data-owner]:not(.collapsed)');
  if(reattach||host.dataset.theme!==th||hot&&hot.dataset.owner!==currentOwner()){host.dataset.theme=th;render();}
  else{updateMini();place();}
 }
 const queueMount=()=>{if(mountTimer||retired)return;mountTimer=setTimeout(()=>{mountTimer=0;mount();},400);};
 // Bound latency from the first change, even during continuous sampling.
 // Any intervening user action that renders the same data consumes this tick.
 // Runs after the click that follows pointerup has been delivered.
 const release=()=>{
  if(!pressed)return;pressed=false;
  requestAnimationFrame(()=>{if(queued&&!drag&&!pressed){queued=false;render();}});
 };
 for(const type of ['pointerup','pointercancel','blur'])window.addEventListener(type,release,true);
 const queueRender=()=>{
  if(!renderTimer&&!document.hidden&&!retired)renderTimer=setTimeout(render,96);
 };

 // ---------- 渲染 ----------
 function render(){
  clearTimeout(renderTimer);renderTimer=0;
  if(retired)return;
  if(!root||!host?.isConnected){updateMini();return;}
  // Swapping a button between pointerdown and pointerup loses its click.
  if(drag||pressed){queued=true;return;}
  const now=Date.now();
  const old=root.querySelector('.dock');
  const motion=globalThis.DengshenMotion;
  const rail=old?.querySelector('.tabs');
  const switched=!!rail&&old.dataset.tab!==st.ui.tab;
  const previous=switched?motion?.readRail(rail):null;
  const focused=rail&&rail.contains(root.activeElement);
  const wasOpen=old?.querySelector('.moreInfo')?.open;
  const collapsed=st.ui.collapsed||(!host.dataset.open&&innerWidth<560);
  const folded=old&&old.classList.contains('collapsed')!==collapsed?old.getBoundingClientRect():null;
  host.dataset.folded=String(collapsed);
  host.dataset.sync=st.auto?(st.sync.status||'pending'):'off';
  // Keep the selected capsule alive through storage updates. In
  // particular mount() can request two renders before the very first paint.
  const keep=old&&!folded;
  const wrap=keep?old:h('div');
  const previousOwner=old?.dataset.owner;
  const scroll=keep&&!switched?old.querySelector('.body')?.scrollTop||0:0;
  wrap.className=`dock ${host.dataset.theme||'light'} fixed${collapsed?' collapsed drag-handle':''}`;
  if(keep&&collapsed){updateMini(now);place();return;}
  if(collapsed){
   draggable(wrap,true);
   wrap.append(h('div',{class:'grip'},h('span',{},'总流速'),h('b',{role:'status'})));
  }
  else{
   if(st.ui.tab==='hot'||st.ui.tab==='earn')wrap.dataset.owner=currentOwner();
   else delete wrap.dataset.owner;
   const [head,tabs,body]=panel(A.summary(st,now),now);
   if(!keep)wrap.append(head,tabs,body);
   else{
    if(switched&&!wrap.style.height&&wrap.offsetHeight>=400)wrap.style.height=wrap.offsetHeight+'px';
    wrap.querySelector('.head').replaceWith(head);
    wrap.querySelector('.body').replaceWith(body);
    // Handlers read the active state when clicked; only the status labels
    // and ARIA selection change. Keep native focus and interrupted motion.
    rail.querySelectorAll('[role=tab]').forEach((key,i)=>{
     const next=tabs.children[i];
     key.setAttribute('aria-selected',next.getAttribute('aria-selected'));
     if(key.textContent!==next.textContent)key.textContent=next.textContent;
    });
   }
  }
  if(!keep)wrap.append(h('div',{class:'controls-row'},h('slot',{name:'controls'})));
  if(collapsed){
   const expand=h('button',{type:'button',class:'expand',title:'展开灯神数据','aria-label':'展开灯神数据',onclick:()=>{
    host.dataset.open='1';st.ui.collapsed=false;saveUi();render();
   }});
   const arrow=svg('svg',{width:18,height:18,viewBox:'0 0 24 24',fill:'none',stroke:'currentColor','stroke-width':2,'stroke-linecap':'round','stroke-linejoin':'round'});
   arrow.append(svg('path',{d:'M6 15l6-6 6 6'}));expand.append(arrow);wrap.append(expand);
  }
  if(wasOpen&&wrap.querySelector('.moreInfo'))wrap.querySelector('.moreInfo').open=true;
  if(!keep){if(old)old.replaceWith(wrap);else root.append(wrap);}
  wrap.dataset.tab=st.ui.tab;
  if(scroll&&previousOwner===wrap.dataset.owner)wrap.querySelector('.body').scrollTop=scroll;
  updateMini(now);
  place();
  motion?.change(wrap,previous,folded,switched,!old);
  if(focused)wrap.querySelector('.tabs [aria-selected=true]')?.focus({preventScroll:true});
 }
 function payoutLabel(sum,now){
  if(!Number.isFinite(sum.nextPayout))return '发放日待同步';
  const days=Math.floor(sum.nextPayout/DAY)-Math.floor(now/DAY);
  if(!days)return '今日发放';
  return utcDate(sum.nextPayout)+(sum.cyc?.first?'首发':'发放')+' · '+days+'天后';
 }
 function syncText(){
  if(!st.auto)return '已关闭后台同步';
  const sync=st.sync||{},age=Date.now()-sync.at;
  if(sync.status==='running'&&age<180000)return '同步中';
  if(sync.status==='partial')return '部分数据已更新';
  if(sync.status==='error'||sync.status==='running')return '等待下次同步';
  if(sync.status==='done')return '已更新';
  return '等待数据';
 }
 function actIcon(d){
  const icon=svg('svg',{width:18,height:18,viewBox:'0 0 24 24',fill:'none',stroke:'currentColor','stroke-width':2,'stroke-linecap':'round','stroke-linejoin':'round','aria-hidden':'true'});
  icon.append(svg('path',{d}));return icon;
 }
 function panel(sum,now){
  const pending=st.ui.tab==='hot'&&!currentOwner();
  const tabs=[['earn','收益'],['hot','热帖'],['top','排行'],['qual',!pending&&sum.qual.met?'已达标':'达标']];
  const head=h('div',{class:'head'},
   h('div',{class:'title'},h('span',{class:'dot'}),h('b',{},'灯神数据'),!pending&&h('span',{class:'chip',title:'X 原创内容奖励 · 发放日期，不代表官方结算截止时间'},payoutLabel(sum,now))),
   h('div',{class:'acts'},
    h('button',{type:'button',class:'icon',title:'打开完整分析','aria-label':'打开完整分析',onclick:e=>openPage(e.currentTarget,({hot:'vel',top:'top',qual:'qual'})[st.ui.tab]||'overview')},
     actIcon('M14 4h6v6M20 4l-7 7M10 20H4v-6M4 20l7-7')),
    h('button',{type:'button',class:'icon',title:'收起','aria-label':'收起',onclick:()=>{delete host.dataset.open;st.ui.collapsed=true;saveUi();render();}},
     actIcon('M6 9l6 6 6-6'))));
  const bar=h('div',{class:'tabs',role:'tablist'},tabs.map(([id,name])=>h('button',{type:'button',role:'tab','aria-selected':String(st.ui.tab===id),
   onclick:()=>{st.ui.tab=id;saveUi();render();}},name)));
  const page=pending?[h('div',{class:'empty'},'等待读取当前 X 账号。')]:{earn:earnTab,hot:hotTab,top:topTab,qual:qualTab}[st.ui.tab](sum,now);
  const text=syncText();
  const dot=head.querySelector('.dot');dot.title=text;
  dot.setAttribute('aria-label',text);dot.setAttribute('role','status');
  return [draggable(head),bar,h('div',{class:'body'},page)];
 }

 // 收益
 // 数据自动补全，细节与备用手动入口收进二级页面。
 function setupCard(sum){
  const t=st.sync.at;
  const time=t?new Date(t).toLocaleTimeString('zh-CN',{hour:'2-digit',minute:'2-digit'}):'';
  return h('div',{class:'row small muted'},h('span',{},'本机同步'),h('span',{},syncText()+(time?' · '+time:'')));
 }
 function hourRow(now){
  const info=liveAccount(now);
  return h('div',{class:'account-hour',title:info.title,'data-basis':info.basis,'data-pace':info.pace},
   h('span',{},A.velocityIcon(info.rate?2:0,16),info.label),
   h('b',{'data-reading':info.pace&&info.value},info.value),h('small',{},info.stamp));
 }
 function earnTab(sum,now){
  const e=sum.est,out=[],x=sum.mode==='x';
  const sc=setupCard(sum);
  const covered=!!sum.cyc&&Number.isFinite(e.accruedViews);
  const hasMoney=e.earnedSoFar!==null&&covered;
  out.push(h('div',{class:'big'},
   hasMoney?h('div',{},h('div',{class:'k'},'本期累计预估'),h('div',{class:'v money'},A.fmtUsd(e.earnedSoFar)))
    :h('div',{},h('div',{class:'k'},x?'本期认证曝光':'本期曝光'),h('div',{class:'v'},covered?A.fmtCount(e.accruedViews):'—')),
   h('div',{class:'right'},h('div',{class:'k'},'整期预估'),h('div',{class:'v2'},
    !covered?'—':hasMoney?(e.projectedEarnings!==null?'≈'+A.fmtUsd(e.projectedEarnings):'满 1 天后'):e.projectedViews!==null?'≈'+A.fmtCount(e.projectedViews):'满 1 天后'))));
  if(sum.totalEarned!==null||sum.lastPayout!==null){
   out.push(h('div',{class:'row small'},
    h('span',{},'累计到账 ',h('b',{},A.fmtUsd(sum.totalEarned))),
    h('span',{class:'muted'},sum.lastPayout!==null?'上次发放 '+utcDate(sum.lastPayout):'')));
  }
  if(sum.cyc){
   const {days,elapsedDays,start,end}=sum.cyc;
   out.push(h('div',{class:'track'},h('i',{class:'fill',style:'width:'+(elapsedDays/days*100)+'%'})),
    h('div',{class:'row small muted'},h('span',{},(now>=end?'待发放':sum.cyc.first?'首期':'本期')+' · '+days+' 天'),h('span',{},utcDate(start)+' – '+utcDate(end-DAY))));
  }else out.push(h('div',{class:'tiny muted'},'等待 X 提供完整的发放日期。'));
  const prior=sum.cal.previous;
  if(prior)out.push(h('div',{class:'row small muted'},h('span',{},(prior.first?'首期':'上期')+' · '+prior.days+' 天'),h('span',{},utcDate(prior.start)+' – '+utcDate(prior.endMs-DAY))));
  // 认证占比：0–30% 刻度，10% 参考线
  const sv=sum.share.value,pos=Math.min(100,sv/0.3*100);
  out.push(h('div',{class:'share'},
   h('div',{class:'row small'},h('span',{},'认证用户曝光占比'),h('span',{class:'muted'},`${A.fmtPct(sv,1)} · ${sum.share.measured?(x?'近 28 天 X 数据':'X 数据'):'假设值'}`)),
   h('div',{class:'track'},h('i',{class:'fill',style:`width:${pos}%`}),h('i',{class:'ref',style:`left:${10/30*100}%`,title:'10% 参考线'})),
   h('div',{class:'row tiny muted'},h('span',{},'0'),h('span',{style:'margin-left:auto;margin-right:auto;padding-left:18%'},'10% 参考'),h('span',{},'30%'))));
  // 今日 + 7 天：有 X 日线就用 X 的总曝光（UTC 日），否则按帖子读数估
  let labels,vals,title;
  if(x){
   vals=sum.week.map(d=>d.all);labels=sum.week.map((d,i)=>i===6?'今天':['日','一','二','三','四','五','六'][new Date(d.t).getUTCDay()]);title='X 账号分析 · UTC 日';
  }else{
   const starts=A.localDayStarts(now,7);vals=Object.values(st.posts).some(p=>Number.isFinite(p?.views))?A.dailyImpressions(st.posts,starts,now):starts.map(()=>null);labels=starts.map((s,i)=>i===6?'今天':['日','一','二','三','四','五','六'][new Date(s).getDay()]);title='按帖子读数估算';
  }
  const max=Math.max(1,...vals.filter(Number.isFinite));
  const precise=n=>Number.isFinite(n)?Math.round(n).toLocaleString('en-US'):'—';
  const chartHeight=76;
  const chart=svg('svg',{viewBox:'0 0 280 '+chartHeight,class:'spark',role:'img','aria-label':'近 7 天每日曝光'});
  const defs=svg('defs',{});
  for(const [id,alpha] of [['spark-edge',1],['spark-glass',.64]]){
   const grad=svg('linearGradient',{id,x1:0,y1:0,x2:0,y2:1});
   for(const [offset,color] of [[0,'#75eeff'],[.52,'#7ca2ff'],[1,'#cf96ff']])grad.append(svg('stop',{offset,'stop-color':color,'stop-opacity':alpha}));
   defs.append(grad);
  }
  chart.append(defs);
  vals.forEach((v,i)=>{
   const height=Number.isFinite(v)?Math.max(2,v/max*(chartHeight-4)):0;
   const bar=svg('rect',{x:i*40+7,y:chartHeight-height,width:26,height,rx:5,class:i===6?'today':''});
   const tip=svg('title',{});tip.textContent=labels[i]+' · '+precise(v)+' 曝光';bar.append(tip);chart.append(bar);
  });
  const today=h('div',{class:'today',title},
   h('div',{class:'row totals'},h('span',{},'今日曝光',h('b',{},precise(vals[6]))),h('span',{},'近 7 天',h('b',{},vals.every(Number.isFinite)?precise(vals.reduce((a,b)=>a+b,0)):'—'))),
   vals.some(Number.isFinite)?chart:h('div',{class:'empty'},st.auto?'暂未读到曝光数据':'未记录曝光数据'),
   h('div',{class:'row tiny muted'},labels.map(l=>h('span',{},l))));
  // 单价
  if(Number.isFinite(e.rpm)){
   out.push(h('div',{class:'row small muted rpm'},
    h('span',{},'上期每千次认证曝光'),h('b',{},A.fmtRpm(e.rpm))));
   if(Number.isFinite(e.forecast90))out.push(h('div',{class:'row small muted'},h('span',{},'按近 14 天速度，未来 90 天约'),h('b',{},A.fmtUsd(e.forecast90))));
  }else if(sum.payouts.length){
   out.push(h('div',{class:'tiny muted'},'等待上期完整日期与认证曝光。'));
  }
  out.push(h('div',{class:'tiny muted note'},'首期按开通日整天估算。仅按上期折算，认证曝光不等于 X 合格曝光。'));
  const big=out.shift();
  const more=h('details',{class:'moreInfo'},h('summary',{},'数据与估算详情'),sc,out);
  const prompt=sum.opened===null?h('button',{type:'button',class:'set-opening',onclick:e=>openPage(e.currentTarget,'overview')},'填写原创收益开通日  ›'):null;
  const y=A.verifiedHistory(st.ledger,now).yesterday;
  const yesterday=h('button',{type:'button',class:'verified-yesterday',title:'上一 UTC 日 · 认证曝光 ÷ 总曝光，点击查看每日记录',onclick:e=>openPage(e.currentTarget,'overview')},
   h('span',{},'昨日认证 ',h('b',{},precise(y?.verified))),h('span',{},'转化率 ',h('b',{},A.verifiedRate(y?.rate)),'  ›'));
  return [big,prompt,hourRow(now),yesterday,today,more];
 }
 // 热帖只用两次同口径实测。不能用单次曝光、发布均速或历史读数补榜。
 function hotTab(sum,now){
  const {rows,label,empty}=A.exposureList(st,now);
  const rule=`覆盖率 = 已测速主帖数 ÷ 本机记录的近 ${A.EXPOSURE_POST_HOURS} 小时本人主帖数。按单帖流速取前 ${A.EXPOSURE_LIMIT} 条。\n近 30 分钟内同口径采样，优先间隔 10 分钟，至少 5 分钟。末次采样不超过 15 分钟。`;
  const out=[hourRow(now),h('div',{class:'sec',title:rule},label)];
  if(!rows.length)out.push(h('div',{class:'empty'},empty));
  for(const {p,vel} of rows){
   const lvl=A.heatLevel(vel.perHour,st.settings.velocity);
   const speed=(vel.perHour?'≈':'')+A.speedCount(vel.perHour)+'/h';
   const title=A.velocityTitle(vel);
   const end=new Date(vel.end).toLocaleTimeString('zh-CN',{hour:'2-digit',minute:'2-digit',hour12:false});
   const meta=vel.minutes+' 分钟 +'+A.fmtCount(vel.delta)+' 曝光 · '+end;
   out.push(h('div',{class:'item'},h('span',{class:'heat','data-level':lvl,title},A.velocityIcon(lvl,17),speed),
    h('div',{class:'grow'},postLink(p,p.text||'（无文字）'),h('div',{class:'tiny muted',title},meta))));
  }
  return out;
 }
 // 排行
 function topTab(sum,now){
  const seg=(key,opts)=>h('div',{class:'seg'},opts.map(([val,label])=>h('button',{type:'button','aria-pressed':String(st.ui[key]===val),onclick:()=>{st.ui[key]=val;saveUi();render();}},label)));
  const {rows,considered}=A.topPosts(st.posts,{now,days:st.ui.days,sortBy:st.ui.sort,kind:st.ui.kind,limit:5});
  const out=[h('div',{class:'segs'},seg('days',[[7,'7 天'],[30,'30 天']]),seg('sort',[['views','曝光'],['rate','互动率']]),seg('kind',[['post','帖子'],['article','文章']]))];
  if(!rows.length)out.push(h('div',{class:'empty'},considered?'曝光都不到 100，暂不按互动率排。':'这个范围内还没有记录。'));
  rows.forEach((p,i)=>out.push(h('div',{class:'item'},h('span',{class:i===0?'rank first':'rank'},String(i+1)),
   h('div',{class:'grow'},postLink(p,p.text||'（无文字）'),h('div',{class:'tiny muted'},`${A.fmtCount(p.views)} 曝光 · 互动率 ${A.fmtPct(p.rate,2)} · ${localDate(p.createdAt)}`)))));
  const all=Object.values(st.posts).filter(p=>p.kind===st.ui.kind&&Number.isFinite(p.createdAt)&&p.createdAt>=now-st.ui.days*DAY);
  const tips=A.insights(rows,all);
  if(tips.length)out.push(h('div',{class:'insight'},h('b',{},'这几条的共同点'),tips.map(t=>h('div',{},'· '+t))));
  return out;
 }
 // 达标
 function qualTab(sum){
  const q=sum.qual,out=[];
  const meter=(label,v,t,pct)=>h('div',{class:'meter-row'},h('div',{class:'row small'},h('span',{},label),h('span',{class:'muted'},v===null?'未记录':`${A.fmtCount(v)} / ${A.fmtCount(t)}`)),
   h('div',{class:'track'},h('i',{class:'fill'+(pct>=1?' done':''),style:`width:${Math.round((pct||0)*100)}%`})));
  out.push(meter('近 90 天认证曝光',q.impr90,q.target,q.pct),meter('认证粉丝',q.followers,q.followersTarget,q.followersPct));
  const eta=q.met?'两项都已达标':q.impressionsMet?'曝光已达标':q.etaDays===null?'数据积累后自动估算达标时间':`约 ${Math.ceil(q.etaDays)} 天后达标（${localDate(q.etaAt)}前后）`;
  out.push(h('div',{class:'eta'},eta),q.dailyRate>0&&!q.impressionsMet?h('div',{class:'tiny muted'},`净增约 ${A.fmtCount(q.dailyRate)}/天 · ${q.rateBasis==='snapshots'?'按你的记录':'按近 14 天发帖估算'}`):null);
  out.push(h('div',{class:'tiny muted note'},q.coverageDays>=80?`来自 X 账号分析近 ${q.coverageDays} 天的日线，包含回复曝光。`:syncText()+' · 尚无完整的 90 天数据'));
  return out;
 }

 const openPage=(button,tab)=>{
  globalThis.DengshenMotion?.remember(button);
  return RT.call({kind:'PRO_OPEN_ANALYTICS',tab}).catch(()=>{});
 };

 function retire(){
  if(retired)return;retired=true;clearTimeout(renderTimer);clearTimeout(mountTimer);miniHost?.remove();snapMotion?.cancel();unlens?.();watchControls.disconnect();resizeWatch?.disconnect();window.removeEventListener('resize',place);releaseControls();host?.remove();
 }

 // ---------- 样式（都在 shadow root 里，不影响 X 页面） ----------
 const RATE_CSS=`
 [data-pace=slow]{--a:var(--ds-blue-a);--b:var(--ds-blue-b);--c:var(--ds-blue-c);--d:var(--ds-blue-d)}
 [data-pace=medium]{--a:var(--ds-yellow-a);--b:var(--ds-yellow-b);--c:var(--ds-yellow-c);--d:var(--ds-yellow-d)}
 /* Keep the fault key red. Only fast account readings run from orange to red. */
 [data-pace=fast]{--a:#ffb33a;--b:#ff7614;--c:#ff3b20;--d:#ff1d32}
 @media (forced-colors:none){
  /* The glow, outline and face all follow the glyphs, not a rectangular box.
     Only the original text is announced; the decorative layers do not receive clicks. */
  [data-reading]{color:var(--a,#fff)}
  @supports (background-clip:text){
   [data-reading]{
    --rate-ramp:linear-gradient(105deg,var(--a),var(--b) 35%,var(--c) 74%,var(--d));
    position:relative;background-image:linear-gradient(#0819260a,#10072126),var(--rate-ramp);
    filter:brightness(1.1) drop-shadow(0 .7px .6px #0009)
   }
   [data-reading],[data-reading]::before,[data-reading]::after{
    background-color:#fff;background-clip:text;color:transparent;text-shadow:none
   }
   @supports (-webkit-text-stroke:1px transparent){
    [data-reading]{-webkit-text-stroke:.085em transparent}
    [data-reading]::before,[data-reading]::after{
     content:attr(data-reading) / "";position:absolute;inset:0;pointer-events:none;
    }
    [data-reading]::before{
     z-index:-1;background-image:var(--rate-ramp);-webkit-text-stroke:.14em transparent;
     filter:blur(.16em);opacity:.28
    }
    [data-reading]::after{
     -webkit-text-stroke:0;background-image:linear-gradient(#ffffffac,#ffffff52),var(--rate-ramp)
    }
   }
  }
  .account-hour[data-pace] .ds-speed-trend{filter:drop-shadow(0 1px .5px #0009) drop-shadow(0 0 1px color-mix(in srgb,var(--b) 28%,transparent))}
  .account-hour[data-pace] .ds-speed-trend stop:first-child{stop-color:var(--c)!important}
  .account-hour[data-pace] .ds-speed-trend stop:last-child{stop-color:var(--a)!important}
  .account-hour[data-pace=fast] .ds-speed-trend stop:first-child{stop-color:var(--a)!important}
  .account-hour[data-pace=fast] .ds-speed-trend stop:last-child{stop-color:var(--d)!important}
 }
 `;
 const CSS=`
 :host{all:initial;display:block;font-family:inherit;}
 :host([data-mode=fixed]){position:fixed;inset:auto;z-index:2147483640;width:min(334px,calc(100vw - 20px));max-width:none;}
 *{box-sizing:border-box;}
 .dock{--bg:#fff;--line:#f2f2f2;--ink:#131313;--muted:#616161;--soft:#f9f9f9;--accent:#f6f6f6;--gold:#888888;--money:#767676;--bar:#d7d7d7;
  font:14px/1.4 TwitterChirp,-apple-system,"PingFang SC","Microsoft YaHei",system-ui,sans-serif;color:var(--ink);}
 .dim{--bg:#1f1f1f;--line:#424242;--ink:#f9f9f9;--muted:#969696;--soft:#262626;--bar:#424242;--money:#a5a5a5;--gold:#b5b5b5;}
 .dark{--bg:#000;--line:#323232;--ink:#e9e9e9;--muted:#757575;--soft:#181818;--bar:#323232;--money:#a5a5a5;--gold:#b5b5b5;}
 .dock:not(.collapsed){background:var(--bg);border:1px solid var(--line);border-radius:16px;overflow:hidden;}
 .dot{width:8px;height:8px;border-radius:50%;background:var(--gold);flex:none;box-shadow:0 0 0 3px color-mix(in srgb,var(--gold) 22%,transparent);}
 .muted{color:var(--muted);} .small{font-size:13px;} .tiny{font-size:12px;}
 .head{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:12px 14px 6px;}
 .title{display:flex;align-items:center;gap:8px;min-width:0;} .title b{font-size:17px;font-weight:800;white-space:nowrap;}
 .chip{font-size:12px;color:var(--muted);background:var(--soft);border-radius:999px;padding:2px 8px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}
 .acts{display:flex;gap:2px;flex:none;}
 .icon{width:30px;height:30px;border:0;border-radius:9px;background:transparent;font-size:16px;line-height:30px;color:var(--muted);}
 .icon:hover{background:var(--soft);color:var(--ink);}
 .tabs{display:flex;border-bottom:1px solid var(--line);padding:0 6px;}
 .tabs button{flex:1;border:0;background:transparent;padding:10px 0 9px;font-weight:600;color:var(--muted);border-bottom:3px solid transparent;}
 .tabs button:hover{background:var(--soft);}
 .tabs button[aria-selected=true]{color:var(--ink);border-bottom-color:var(--accent);}
 .body{padding:12px 14px 6px;display:grid;gap:12px;}
 .row{display:flex;justify-content:space-between;align-items:baseline;gap:8px;}
 .big{display:flex;justify-content:space-between;align-items:flex-end;gap:10px;}
 .big .k{font-size:12px;color:var(--muted);} .big .v{font-size:30px;font-weight:800;letter-spacing:-.02em;font-variant-numeric:tabular-nums;line-height:1.15;}
 .big .right{text-align:right;} .big .v2{font-size:17px;font-weight:700;font-variant-numeric:tabular-nums;}
 .money{color:var(--money);}
 .track{position:relative;height:8px;border-radius:999px;background:var(--bar);margin:6px 0 3px;overflow:visible;}
 .track .fill{position:absolute;left:0;top:0;bottom:0;border-radius:999px;background:var(--accent);min-width:3px;max-width:100%;}
 .track .fill.done{background:var(--money);}
 .track .ref{position:absolute;top:-4px;bottom:-4px;width:2px;background:var(--gold);border-radius:1px;box-shadow:0 0 0 1px #0009;}
 .spark{width:100%;height:44px;display:block;margin-top:6px;} .spark rect{fill:var(--bar);} .spark rect.today{fill:var(--accent);}
 .today .row.tiny{justify-content:space-around;}
 .today b{font-size:16px;font-variant-numeric:tabular-nums;}
 .rpm{border-top:1px solid var(--line);padding-top:10px;}
 .setup{display:grid;gap:4px;padding:10px;border-radius:12px;background:var(--soft);}
 .step{display:flex;align-items:center;gap:8px;padding:6px 4px;border-radius:8px;color:var(--ink);text-decoration:none;font-size:13px;}
 .step:hover{background:var(--bg);}
 .step .tick{width:18px;height:18px;border-radius:50%;border:1.5px solid var(--bar);display:grid;place-items:center;font-size:11px;font-weight:800;flex:none;}
 .step.ok{color:var(--muted);} .step.ok .tick{background:var(--money);border-color:var(--money);color:#181818;}
 .quick{display:grid;gap:6px;padding:10px;border-radius:12px;background:var(--soft);}
 .inline:not(.dock){display:flex;gap:6px;align-items:center;flex-wrap:wrap;}
 .note{margin-top:-4px;}
 .sec{font-size:12px;font-weight:700;color:var(--muted);text-transform:none;margin-bottom:-6px;}
 .empty{font-size:13px;color:var(--muted);padding:2px 0;}
 .item{display:flex;gap:10px;align-items:flex-start;}
 .grow{min-width:0;flex:1;}
 .post{display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;color:var(--ink);text-decoration:none;font-size:14px;overflow-wrap:anywhere;}
 .post:hover{text-decoration:underline;}
 .heat{flex:none;font-size:12px;font-weight:700;padding:2px 7px;border-radius:999px;background:var(--soft);color:var(--muted);white-space:nowrap;font-variant-numeric:tabular-nums;}
 .heat[data-level="1"]{background:rgba(255,255,255,.11);color:#767676;} .heat[data-level="2"]{background:rgba(255,255,255,.16);color:#7d7d7d;} .heat[data-level="3"]{background:rgba(255,255,255,.21);color:#585858;}
 .rank{flex:none;width:22px;height:22px;border-radius:50%;background:var(--soft);font-size:12px;font-weight:800;display:grid;place-items:center;}
 .rank.first{background:var(--gold);color:#181818;}
 .segs{display:flex;gap:6px;flex-wrap:wrap;}
 .seg{display:flex;border:1px solid var(--line);border-radius:999px;overflow:hidden;}
 .seg button{border:0;background:transparent;padding:4px 10px;font-size:12px;color:var(--muted);}
 .seg button[aria-pressed=true]{background:var(--ink);color:var(--bg);}
 .insight{font-size:13px;padding:10px;border-radius:12px;background:var(--soft);display:grid;gap:3px;} .insight b{font-size:12px;color:var(--muted);}
 .meter-row{display:grid;}
 .eta{font-size:16px;font-weight:700;}
 /* Neutral smoked glass. The three concentrated reflections use a thin
    masked rim and an independent diffuse layer, never an all-around halo. */
 .dock.fixed{
  color-scheme:dark;position:relative;isolation:isolate;
  --bg:#232323;--ink:#fff;--muted:#fff;--accent:#abefff;--soft:#16161632;--line:#ffffff2b;
  --bar:#ffffff48;--gold:#e3c1ff;--money:#7cefc2;--hot:#ffbd9e;
  --glass:radial-gradient(ellipse 38% 12% at 50% 0,#ffffff0d,transparent),linear-gradient(146deg,rgba(42,42,42,var(--ds-tint,.14)),rgba(17,17,17,var(--ds-tint,.14)));
  --rim:radial-gradient(ellipse 22% 4px at 50% 0,#ffffffbd,#fff4 41%,transparent 98%),
    radial-gradient(ellipse 6px 45% at 100% 69%,#6cabfff5,transparent),
    radial-gradient(ellipse 25% 17% at 91% 100%,#f374fff5,transparent);
  --glaze:radial-gradient(ellipse 36% 23% at 50% 0,#ffffff2b,transparent),
    radial-gradient(ellipse 25% 58% at 100% 71%,#f6f6f626,transparent),
    radial-gradient(ellipse 24% 33% at 93% 100%,#f6f6f61e,transparent),
    linear-gradient(146deg,rgba(26,26,26,var(--ds-glaze,.34)),rgba(10,10,10,var(--ds-glaze,.34)));
  --light-throw:inset 0 1px 6px #ffffff06,0 3px 7px -2px #0003;
  font:14px/1.45 -apple-system,BlinkMacSystemFont,"PingFang SC",sans-serif;font-variant-numeric:tabular-nums;
  color:var(--ink);background:var(--glass);text-shadow:0 1px 1px #000c,0 1px 4px #000a,0 0 9px #0005;
  backdrop-filter:var(--ds-lens-map,) blur(var(--ds-blur,2px)) brightness(var(--ds-on-light,.63));
  border:0;border-radius:26px;
  box-shadow:0 14px 32px -8px #0004,0 3px 9px #0001,inset 0 2px 9px -5px #ffffff23
 }
 .dock.fixed:is(.dark,.dim){backdrop-filter:var(--ds-lens-map,) blur(var(--ds-blur,2px)) brightness(var(--ds-on-dark,.90))}
 .head{padding:14px 16px 9px}
 .head .dot{display:none}
 .head .title{flex:1}
 .head .chip{font-size:12px;padding:0;background:none;border-radius:0}
 @media(max-width:350px){
  .head .title{gap:5px}
  .head .title b{font-size:15px}
  .head .chip{font-size:11px}
 }
 .acts .icon{font-size:19px}
 .tabs{margin:0 16px;padding:0;gap:5px;border:0}
 .dock button{
  position:relative;border:0!important;background:var(--glaze)!important;color:var(--muted)!important;
  border-radius:10px;box-shadow:var(--light-throw);font-weight:550;cursor:pointer
 }
 .tabs button{font-size:14px;padding:7px 0}
 .dock button::after{
   content:"";position:absolute;inset:0;border-radius:inherit;padding:1px;
   background:var(--rim);opacity:.80;pointer-events:none;
   mask:linear-gradient(#000 0 0) content-box,linear-gradient(#000 0 0);mask-composite:exclude
 }
 .dock button:is([aria-selected=true],[aria-pressed=true],:hover){
  background:radial-gradient(ellipse at 51% 100%,#8a8bff4a,transparent 90%),var(--glaze)!important;
  color:var(--accent)!important;box-shadow:var(--light-throw)
 }
 .dock button:is([aria-selected=true],[aria-pressed=true],:hover)::after{opacity:1}
 .tabs button[aria-selected=true],.seg button[aria-pressed=true]{font-weight:700}
 :is(.tabs,.seg) button:is([aria-selected=true],[aria-pressed=true])::before{
  content:"";position:absolute;bottom:2px;left:36%;right:36%;height:2px;border-radius:2px;
  background:linear-gradient(90deg,#77efff,#dc9bff);box-shadow:none;pointer-events:none
 }
 .seg{border:0;gap:4px;border-radius:10px;overflow:visible}
 .seg button{padding:5px 9px}
 .acts{gap:6px}
 .acts .icon{position:relative;display:grid;place-items:center;height:34px;width:34px;padding:0;border-radius:14px}
 .acts .icon::before{content:'';position:absolute;inset:-3px}
 .acts .icon svg{pointer-events:none}
 .body{padding:14px 16px 12px;grid-template-columns:minmax(0,1fr);grid-auto-rows:max-content;gap:12px}
 .big{align-items:flex-start;padding-bottom:12px;border-bottom:1px solid var(--line)}
 .big>div{min-width:0;overflow-wrap:anywhere}
 .big .k,.totals{font-size:13px;color:var(--muted)}
 .big :is(.v,.v2){font-size:clamp(20px,1.7vw,25px);font-weight:700;color:var(--ink);line-height:1.4}
 .dock.fixed .big :is(.v,.v2){text-shadow:0 1px 2px #000b}
 .dock.fixed .big .v{color:#a2f1ff}
 .dock.fixed .big .v2{color:#e3c1ff}
 .totals b{display:block;color:var(--ink);font-size:18px;font-weight:690}
 .totals span+span{text-align:right}
 .account-hour{display:flex;align-items:center;flex-wrap:wrap;gap:3px 6px;font-size:13px;font-weight:620;line-height:1.4}
 .account-hour span{display:inline-flex;align-items:center;gap:4px}
 .account-hour b{font-size:16px;font-weight:800;font-variant-numeric:tabular-nums;white-space:nowrap}
 .account-hour[data-basis=pending] b{font-size:13px;color:#e4e9f4}
 .account-hour small{margin-left:auto;font-size:11px;font-weight:530;color:#f5f7ff}
 @media(max-width:350px){
  .account-hour{font-size:12px;column-gap:4px}
  .account-hour b{font-size:15px}
  .account-hour small{font-size:10px}
 }
 .spark{height:auto;margin:8px 0 5px}
 .spark rect,.spark rect.today{fill:url(#spark-glass);stroke:url(#spark-edge);stroke-width:1px;opacity:.79}
 .spark rect.today{opacity:1;filter:none}
 .dock.fixed :is(.muted,.tiny,.small,.chip,.big .k,.totals,.details,summary,.row,.note){color:white;font-weight:560}
 .dock.fixed button{text-shadow:inherit;font-weight:600}
 .dock.fixed .tabs button[aria-selected=true]{
  font-weight:730;color:#0c1320!important;text-shadow:none;
  background:linear-gradient(120deg,#8efbfffa,#91c1fffa 48%,#dca3fffa)!important;
  box-shadow:inset 0 1px 1px #fff9,0 1px 2px #0003
 }
 .dock.fixed .tabs button[aria-selected=true]::before{content:none}
 .today .row.tiny{gap:0}
 .today .row.tiny span{flex:1;text-align:center}
 .moreInfo summary{display:flex;align-items:center;justify-content:space-between;min-height:26px;cursor:pointer;font-size:12px;list-style:none}
 .moreInfo summary::-webkit-details-marker{display:none}
 .moreInfo summary::after{content:'';width:6px;height:6px;border-right:1.5px solid currentColor;border-bottom:1.5px solid currentColor;transform:rotate(45deg);margin:0 5px 3px 0}
 .moreInfo[open] summary::after{transform:rotate(225deg);margin-block:3px 0}
 .moreInfo[open]>*+*{margin-top:13px}
 .moreInfo .row{flex-wrap:wrap}
 .item{align-items:center}
 .item .heat[data-level]{order:2;display:flex;align-items:center;gap:4px;font-size:13px;font-weight:600;color:var(--muted);background:none;padding:0}
 .item .heat[data-level="0"]{color:#fafafa;font-weight:550}
 .item .heat[data-level="1"]{color:#8feacc}
 .item .heat[data-level="2"]{color:#93e2ff;font-weight:650}
 .item .heat[data-level="3"]{color:var(--hot);font-weight:750}
 .dock .set-opening{width:100%;min-height:32px;font-size:13px;color:#ffdf98!important}
 .dock .verified-yesterday{display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:4px;width:100%;padding:6px 9px;font-size:12px;line-height:1.5}
 .verified-yesterday b{color:#a0edff;font-variant-numeric:tabular-nums}

 .controls-row{display:none}
 :host([data-combined]) .controls-row{display:block;margin:0 16px 5px;padding:3px 0;border-top:1px solid var(--line)}
 .dock.fixed:not(.collapsed){display:flex;flex-direction:column;max-height:calc(100dvh - 20px);overflow:visible}
 .fixed :is(.head,.tabs,.controls-row){flex:none}
 .fixed .body{min-height:0;overflow:auto;overscroll-behavior:contain;scrollbar-width:thin;scrollbar-color:var(--line) transparent}
 .fixed[data-tab=hot] .body{max-height:420px}
 .drag-handle{cursor:grab;user-select:none;touch-action:none}
 .drag-handle button{cursor:pointer;touch-action:manipulation}
 .collapsed.drag-handle button{touch-action:none}
 :host([data-dragging]) .drag-handle button{cursor:grabbing}
 :host([data-dragging]) .drag-handle{cursor:grabbing}
 .dock .head{position:relative;padding:12px 12px 9px 16px}
 .dock .head::before{content:'';position:absolute;top:5px;left:50%;transform:translateX(-50%);width:28px;height:3px;border-radius:2px;background:currentColor;opacity:.27}
 .dock .head:hover::before{opacity:.54}
 .dock .head .dot{display:block;background:var(--muted);width:6px;height:6px;box-shadow:none;opacity:.63}
 :host([data-sync=done]) .dock .dot{background:var(--money);opacity:1}
 :host([data-sync=running]) .dock .dot{background:var(--accent);box-shadow:none;opacity:1}
 .fixed.collapsed{display:flex;align-items:center;justify-content:space-between;min-height:52px;padding:4px 6px;border-radius:16px;text-shadow:0 1px 2px #0009}
 :host([data-folded=true]:not([data-vertical])){width:min(334px,calc(100vw - 20px))}
 .fixed.collapsed .grip{position:relative;display:grid;place-content:center;justify-items:center;gap:2px;height:44px;width:72px;flex:none;line-height:1.2;white-space:nowrap}
 .grip span{display:flex;align-items:center;gap:4px;font-size:10.5px;font-weight:570;color:#fffffff2}
 .grip span::before{content:'';width:8px;height:12px;background:radial-gradient(circle,currentColor .95px,transparent 1.15px) 0 0/4px 4px;opacity:.75}
 :host([data-combined]:not([data-vertical])) .grip::after{content:'';position:absolute;right:0;top:11px;height:22px;border-right:1px solid #ffffff38}
 .grip b{font-size:12px;font-weight:610}
 .grip b[data-ready]{font-size:12.5px;font-weight:800;letter-spacing:-.2px;font-variant-numeric:tabular-nums}
 .grip b[data-tight]{font-size:11px;letter-spacing:-.3px}
 .fixed.collapsed .expand{display:grid;place-items:center;flex:none;width:30px;height:34px;border-radius:10px;padding:0;background:transparent!important;color:white!important;box-shadow:none}
 .fixed.collapsed .expand::after{display:none}
 .fixed.collapsed .expand svg{filter:drop-shadow(0 1px 1px #0005);stroke-width:2.4}
 .fixed.collapsed .expand:is(:hover,:focus-visible){background:#ffffff20!important}
 :host([data-expand-down]) .expand svg{transform:rotate(180deg)}
 :host([data-combined]) .collapsed .controls-row{margin:0;padding:0;border:0;flex:1;min-width:0}
 :host([data-vertical][data-folded=true]){width:68px}
 :host([data-vertical]) .fixed.collapsed{flex-direction:column;padding:5px 4px 4px}
 :host([data-vertical]) .collapsed .grip{height:42px;width:100%}
 @media(max-width:334px){
  :host(:not([data-vertical])) .fixed.collapsed{flex-wrap:wrap}
  :host(:not([data-vertical])) .collapsed .grip{display:flex;align-items:center;gap:8px;width:100%;height:25px}
  :host(:not([data-vertical])) .grip::after{display:none}
 }
 :host([data-vertical][data-combined]) .collapsed .controls-row{flex:none;width:100%}
 :host([data-vertical]) .collapsed .expand{width:50px;height:26px}
 :host([data-vertical][data-side=left]) .expand svg{transform:rotate(90deg)}
 :host([data-vertical][data-side=right]) .expand svg{transform:rotate(-90deg)}
 @media(max-height:300px){.dock .head{padding-block:3px}.dock .tabs button{padding-block:2px}}
 :host([data-combined]) .body{padding-bottom:10px}
 ${RATE_CSS}
 ${globalThis.DengshenMotion?.css||''}
 /* The static perimeter is shared by the expanded and compact dock. */
 .dock.fixed{
  --rim:linear-gradient(161deg,#ffffff75,#ffffff12 46%,#ffffff34);
  --glaze:linear-gradient(160deg,#ffffff12,#ffffff04);
  --line:#ffffff24;
  --glass:linear-gradient(162deg,#ffffff0e,transparent 23%),linear-gradient(148deg,rgba(40,40,40,var(--ds-tint,.14)),rgba(16,16,16,var(--ds-tint,.14)));
  text-shadow:0 1px 2px #0009,0 0 4px #0003;
  box-shadow:0 15px 36px -10px #0005,0 3px 7px -2px #0002;
  backdrop-filter:var(--ds-lens-map,) blur(var(--ds-dock-blur,6px)) brightness(var(--ds-card-light,.54))
 }
 .dock.fixed:is(.dark,.dim){
  backdrop-filter:var(--ds-lens-map,) blur(var(--ds-dock-blur,6px)) brightness(var(--ds-on-dark,.90))
 }
 .dock.fixed.collapsed{border-radius:18px}
 .dock.fixed .tabs[data-liquid]{
  position:relative;isolation:isolate;gap:0;margin-inline:14px;
  border-radius:24px;padding:3px;background:#05090f24;box-shadow:inset 0 1px 2px #0002
 }
 .dock.fixed .tabs[data-liquid] button[role=tab]{
  color:#ffffffdb!important;font-weight:550;background:transparent!important;box-shadow:none;border-radius:18px;
  text-shadow:0 1px 2px #0006;transition:color .12s,background-color .12s
 }
 .dock.fixed .tabs[data-liquid] button[aria-selected=true]{color:white!important;font-weight:710}
 .dock.fixed .tabs[data-liquid] button:not([aria-selected=true]):hover{background:#ffffff10!important;color:white!important}
 .dock.fixed .tabs[data-liquid] button::after{content:none}
 /* Same glass key as the panel's ··· and × : shared rim gradient, dock key weight. */
 .dock.fixed .acts .icon{background:linear-gradient(148deg,#ffffff0e,#ffffff05)!important;box-shadow:inset 0 1px 2px #ffffff12,0 3px 8px -3px #0003;color:#fff!important}
 .dock.fixed .acts .icon::after{content:'';position:absolute;inset:0;border-radius:inherit;padding:1.2px;background:var(--ds-static-rim);opacity:1;pointer-events:none;mask:linear-gradient(#000 0 0) content-box,linear-gradient(#000 0 0);mask-composite:exclude}
 .dock.fixed .acts .icon:hover{background:linear-gradient(120deg,#c8edff33,#eff5ff1a)!important}
 .dock.fixed .acts .icon:active{transform:scale(.97)}
 .dock.fixed .head{padding-bottom:9px}
 .dock.fixed .head .chip,.dock.fixed .big .k,.dock.fixed .totals,.dock.fixed .account-hour small{
  color:#f5f8ffdc;font-weight:510
 }
 .dock.fixed .body{padding-top:16px;gap:13px;align-content:start;flex:1 1 auto}
 .dock.fixed .big :is(.v,.v2){letter-spacing:-.03em;font-weight:660;text-shadow:0 1px 2px #0005}
 .dock.fixed .verified-yesterday{background:#ffffff0b!important;box-shadow:none;border-radius:9px}
 .dock.fixed .verified-yesterday:hover{background:#ffffff18!important}
 .dock.fixed .verified-yesterday::after{opacity:.4}
 .dock.fixed .moreInfo summary{font-weight:520;color:#f6f8ffdc}
 .dock.fixed .item{padding-block:10px}
 .dock.fixed .item .post{font-weight:530}
 .dock.fixed .spark rect:not(.today){opacity:.62}
 .dock.fixed .spark rect.today{opacity:1}
 @media(max-height:620px){.dock.fixed .body{gap:9px;padding-top:10px}}
 @media(prefers-reduced-motion:reduce){.dock.fixed .tabs button{transition:none!important}}
 :focus-visible{outline:2px solid var(--accent);outline-offset:-2px}
 `;

 // ---------- 启动 ----------
 (async()=>{
  // Subscribe before reading: a fresh snapshot can arrive while the initial
  // storage read is still in flight. Keep event batches in their original order.
  let initial=[];
  window.addEventListener('x-assistant-invalidate',retire,{once:true});
  try{
   chrome.storage.onChanged.addListener((c,area)=>{
    if(area!=='local'||retired)return;
    const delta={};
    for(const key of dataKeys)if(key in c)delta[key]=c[key].newValue;
    if(initial){
     for(const key of [POS,A.KEYS.ui])if(key in c)delta[key]=c[key].newValue;
     if(Object.keys(delta).length)initial.push(delta);
     return;
    }
    if(c[POS]&&!drag){position=validPosition(c[POS].newValue);place();}
    if(Object.keys(delta).length){apply(delta);queueRender();}
   });
  }catch{}
  try{apply(await RT.storage.get([...dataKeys,A.KEYS.ui,POS]));}catch(e){if(RT.isInvalid?.(e))return retire();}
  if(retired)return;
  for(const delta of initial)apply(delta);
  initial=null;
  resizeWatch=new ResizeObserver(place);
  window.addEventListener('resize',place);
  mount();
  new MutationObserver(queueMount).observe(document.body,{childList:true,subtree:true});
  let lastPath=location.pathname,tick=0;
  window.addEventListener('resize',queueMount);
  setInterval(()=>{
   if(retired)return;
   if(location.pathname!==lastPath){lastPath=location.pathname;queueMount();}
   else if(++tick%2===0)queueMount();   // SPA 换页后也检查浮窗是否仍在
  },1000);
  const refresh=()=>{if(!retired&&!document.hidden)render();};
  document.addEventListener('visibilitychange',refresh);
  setInterval(refresh,15000);
 })();
})();
