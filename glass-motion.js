/* Presentation only. No message handlers, task state or synthetic clicks. */
(()=>{
 if(globalThis.DengshenMotion)return;
 const reduced=matchMedia('(prefers-reduced-motion: reduce)');
 const forced=matchMedia('(forced-colors: active)');
 // Private, opt-in override for the selection and zoom effects. Never change
 // a system setting or expose extension storage to the host document.
 const preference='dsFullGlassMotionV1';
 let full=false,changed=false,control;
 const calm=()=>reduced.matches&&!full||forced.matches||!Element.prototype.animate;
 function reflect(){
  if(control){
   control.setAttribute('aria-pressed',String(full));
   control.querySelector('span').textContent=full?'完整开启':'跟随系统';
  }
 }
 const ready=globalThis.chrome?.storage?.local?.get(preference)?.then(data=>{
  if(!changed){full=data[preference]===true;reflect();}
 }).catch(()=>{});
 globalThis.chrome?.storage?.onChanged?.addListener((items,area)=>{
  if(area==='local'&&items[preference]){
   changed=true;full=items[preference].newValue===true;reflect();
  }
 });
 const ease='cubic-bezier(.2,.8,.2,1)';
 const selected=':scope > a[aria-current]:not([aria-current=false]),:scope > button[aria-selected=true]';
 const tag=(name,cls)=>{const el=document.createElement(name);el.className=cls;el.setAttribute('aria-hidden','true');return el;};

 // Read the currently visible capsule, not the last selected index. This also
 // handles a second selection before the first one has finished stretching.
 function readRail(rail){
  const pill=rail?.querySelector(':scope > .ds-liquid:not([hidden])');
  if(!pill)return;
  const r=pill.getBoundingClientRect(),b=rail.getBoundingClientRect();
  if(r.width&&r.height)return {x:r.left-b.left+rail.scrollLeft-rail.clientLeft,y:r.top-b.top+rail.scrollTop-rail.clientTop,w:r.width,h:r.height};
 }
 function sync(rail,from){
  const active=rail.querySelector(selected);
  let pill=rail.querySelector(':scope > .ds-liquid');
  if(!active||!active.offsetWidth){if(pill)pill.hidden=true;return;}
  if(!pill){
   pill=tag('span','ds-liquid');rail.append(pill);
   rail.dataset.liquid='';
  }
  pill.hidden=false;
  const x=active.offsetLeft,y=active.offsetTop,w=active.offsetWidth,h=active.offsetHeight;
  const signature=[x,y,w,h].join(' ');
  if(pill.dataset.position===signature)return;
  pill.dataset.position=signature;
  for(const a of pill.getAnimations())a.cancel();
  Object.assign(pill.style,{width:w+'px',height:h+'px',left:x+'px',top:y+'px'});
  if(calm()||!from)return;
  const dx=from.x+from.w/2-x-w/2,dy=from.y+from.h/2-y-h/2;
  if(Math.abs(dx)+Math.abs(dy)<1)return;
  // Travel from the visible centre. Keep the stretch bounded even on long jumps.
  const distance=Math.hypot(dx,dy);
  const duration=Math.round(155+Math.min(95,distance*.42));
  const move=(x,y,s=1)=>'translate('+x+'px,'+y+'px) scaleX('+s+')';
  const stretch=Math.abs(dy)>h*.6?1:1+Math.min(.09,distance/1700);
  pill.animate([
   {transform:move(dx,dy,Math.min(1.22,Math.max(.8,from.w/w))),easing:'cubic-bezier(.22,.58,.4,1)'},
   {transform:move(dx*.14,dy*.14,stretch),offset:.62,easing:'cubic-bezier(.16,.7,.25,1)'},
   {transform:'none'}
  ],{duration});
 }
 function watch(rail){
  let frame=0,last=null;
  const update=()=>{
   frame=0;
   const el=rail.querySelector(selected);
   const from=el!==last?readRail(rail):null;
   sync(rail,from);
   last=el?.offsetWidth?el:null;
  };
  const queue=()=>{if(!frame)frame=requestAnimationFrame(update);};
  const size=new ResizeObserver(queue),state=new MutationObserver(queue);
  state.observe(rail,{attributes:true,subtree:true,attributeFilter:['aria-selected','aria-current']});
  size.observe(rail);
  for(const key of rail.querySelectorAll(':scope > :is(a,button)'))size.observe(key);
  update();
 }
 // The same static, hollow edge follows the glass capsule and the dock.
 // Its palette comes from glass-keys.css in the panel and on the shadow host.
 const css=`
 .ds-liquid{
  display:block;position:absolute;pointer-events:none;box-sizing:border-box;z-index:-1;
  border-radius:999px;transform-origin:center;
  background:radial-gradient(90% 64% at 31% 0,#ffffff56,transparent 85%),
             linear-gradient(173deg,#eaf6ff42,#ffffff0b 51%,#e3f6ff3b);
  backdrop-filter:blur(4px) saturate(1.28) brightness(.88);
  box-shadow:inset 0 -2px 5px #ffffff30,0 2px 6px -2px #0006;
 }
 .ds-liquid[hidden]{display:none}
 @media(forced-colors:none){
  .dock.fixed::after,.ds-liquid::after{
   content:'';position:absolute;inset:0;z-index:3;pointer-events:none;
   border-radius:inherit;padding:1.6px;background:var(--ds-static-rim);opacity:1;
   mask:linear-gradient(#fff 0 0) content-box,linear-gradient(#fff 0 0);mask-composite:exclude;
  }
 }
 @media(forced-colors:active){.ds-liquid{outline:2px solid Highlight;outline-offset:-2px}}
 `;
 function panel(){
  const style=document.createElement('style');style.textContent=css;document.head.append(style);
  control=document.getElementById('ds-full-motion');
  if(control){
   reflect();
   Promise.resolve(ready).then(()=>control.disabled=false);
   control.onclick=async()=>{
    if(control.disabled)return;
    const next=!full;control.disabled=true;
    try{await chrome.storage.local.set({[preference]:next});changed=true;full=next;reflect();}
    catch{control.querySelector('span').textContent='未保存';}
    finally{control.disabled=false;}
   };
  }
  for(const rail of document.querySelectorAll('#settings-nav,#app .tabs'))watch(rail);
 }
 function change(wrap,previous,folded,tabChanged){
  const rail=wrap.querySelector('.tabs');
  if(rail)sync(rail,previous);
  if(calm())return;
  if(folded){
   const closing=wrap.classList.contains('collapsed');
   fly(wrap,folded,false,closing?145:195);
  }
  if(tabChanged&&!folded){
   wrap.querySelector('.body')?.animate([{opacity:.78,transform:'translateY(3px)'},{opacity:1,transform:'none'}],{duration:155,easing:ease});
  }
 }
 function fly(dialog,origin,closing=false,duration=closing?135:205,current=null){
  if(calm())return;
  const r=dialog.getBoundingClientRect();
  if(!r.width||!r.height)return;
  // Keep movement local even if the launcher is at the far edge of a large screen.
  const limit=v=>Math.min(1,Math.max(-1,v));
  const dx=origin?limit((origin.left+origin.width/2-r.left-r.width/2)/240)*7:0;
  const dy=origin?limit((origin.top+origin.height/2-r.top-r.height/2)/180)*8:6;
  const dock=dialog.classList.contains('dock');
  const start={transform:'translate('+dx+'px,'+dy+'px) scale('+(dock ? .988 : .975)+')',opacity:dock ? .76 : 0};
  const end=current||{transform:'none',opacity:1};
  return dialog.animate(closing?[end,start]:[start,end],{
   duration,easing:closing?'cubic-bezier(.4,0,.8,.45)':'cubic-bezier(.2,.82,.23,1)',
   fill:closing?'forwards':'none'
  });
 }
 // Capture a rect in the isolated script at click time, before the async
 // extension round trip can move focus, resize the panel or replace the tab.
 let press;
 function remember(button){
  if(button)press={rect:button.getBoundingClientRect(),at:performance.now()};
 }
 function takeOrigin(){
  const last=press;press=null;
  return last&&performance.now()-last.at<1800?last.rect:null;
 }
 globalThis.DengshenMotion=Object.freeze({css,change,readRail,fly,panel,remember,takeOrigin});
})();
