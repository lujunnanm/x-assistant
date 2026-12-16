// Only this isolated, top-frame script holds the one-time entry challenge.
// The page never receives extension commands, data, or access to the iframe.
(()=>{
 if(window!==top||globalThis.dsGlassCardInstalled)return;
 globalThis.dsGlassCardInstalled=true;
 let live,leaving;
 function source(focus){
  const key=document.querySelector('#x-assistant-float [data-a=settings]');
  const node=focus?.id==='dengshen-analytics-dock'?focus:key;
  const r=node?.getBoundingClientRect();
  if(!r?.width||!r.height||r.right<0||r.bottom<0||r.x>=innerWidth||r.y>=innerHeight)return null;
  // The analytics arrow is inside a closed shadow tree. Start there rather
  // than measuring the whole data panel as if it were the button.
  if(node!==key)return {left:r.right-78,top:r.top+14,width:28,height:28};
  return r;
 }
 function dispose(c){
  if(!c||c.disposed)return;
  c.disposed=true;
  if(c===leaving)leaving=null;
  c.flight?.cancel();clearTimeout(c.timeout);clearTimeout(c.revealTimer);
  c.unbind?.();c.unlens?.();c.dialog.close();c.host.remove();
  if(!live&&c.focus?.isConnected)c.focus.focus?.({preventScroll:true});
 }
 function close(immediate=false){
  if(immediate===true)dispose(leaving);
  const c=live;if(!c)return;
  live=null;clearTimeout(c.timeout);clearTimeout(c.revealTimer);
  const visible=c.flight?.playState==="running"?getComputedStyle(c.dialog):null;
  const start=visible?{opacity:visible.opacity,transform:visible.transform}:null;
  c.flight?.cancel();
  if(immediate===true||!c.arrived||!c.dialog.open||!c.host.isConnected)return dispose(c);
  c.frame.inert=true;
  c.dialog.classList.add('leaving');
  c.flight=globalThis.DengshenMotion?.fly(c.dialog,c.origin||source(c.focus),true,undefined,start);
  if(!c.flight)return dispose(c);
  leaving=c;
  c.flight.finished.then(()=>dispose(c),()=>dispose(c));
 }
 function theme(){
  const skin=document.querySelector('#x-assistant-float')?.dataset.skin;
  if(skin==='dark'||skin==='light')return skin;
  for(const el of [document.body,document.documentElement]){
   if(!el)continue;
   const c=getComputedStyle(el).backgroundColor.match(/[\d.]+/g)?.map(Number);
   if(c&&c.length>=3&&c[3]!==0)return c[0]*.2126+c[1]*.7152+c[2]*.0722<132?'dark':'light';
  }
  return matchMedia('(prefers-color-scheme:dark)').matches?'dark':'light';
 }
 function show({page,section,toggle}){
  if(live?.host.isConnected){
   if(toggle)close();else live.frame.focus({preventScroll:true});
   return true;
  }
  if(live||leaving)close(true);
  const focus=document.activeElement,skin=theme();
  const host=document.createElement('div');
  host.id='dengshen-glass-card';
  host.style.cssText='all:initial!important;display:block!important;position:fixed!important;inset:0 auto auto 0!important;width:0!important;height:0!important';
  const root=host.attachShadow({mode:'closed'});
  const style=document.createElement('style');
  style.textContent=`
   dialog{box-sizing:border-box;padding:0;border:0;position:fixed;inset:0;margin:auto;
    width:min(820px,calc(100vw - 32px));height:min(580px,calc(100dvh - 42px));max-width:none;max-height:none;
    overflow:hidden;border-radius:32px;isolation:isolate;overscroll-behavior:contain;color-scheme:dark;
    background:transparent;box-shadow:0 19px 44px -10px #0004,0 4px 10px #0001}
   dialog.pending{opacity:0;pointer-events:none}
   dialog.leaving iframe{pointer-events:none}
   dialog.visible:not(.leaving) iframe{transition:opacity .10s ease-out}
   .glass-back{position:absolute;inset:0;pointer-events:none;border-radius:inherit;
    --light:var(--ds-card-light,.54);
    background:linear-gradient(150deg,rgba(62,62,62,var(--ds-tint,.14)),rgba(24,24,24,var(--ds-tint,.14)));
    backdrop-filter:var(--ds-lens-map,) blur(var(--ds-card-blur,8px)) brightness(var(--light));
    box-shadow:inset 0 6px 14px -9px #ffffff40,inset 0 -7px 14px -9px #ffffff3d}
   dialog.dark .glass-back{--light:var(--ds-on-dark,.90)}
   dialog::backdrop{background:rgb(7 9 17 / var(--ds-veil,.14))}
   iframe{position:relative;z-index:1;border:0;display:block;width:100%;height:100%;background:transparent;opacity:0;color-scheme:dark}
   .visible iframe{opacity:1}
   .visible .wait{display:none}
   .wait{position:absolute;z-index:2;inset:0;display:grid;place-content:center;justify-items:center;gap:14px;font:14px system-ui,sans-serif;color:#e5e5e5}
   .dark .wait{color:#dadada}
   .wait:before{content:"";width:20px;height:20px;border:2px solid #a7a7a744;border-top-color:#c0c0c0;border-radius:50%;animation:turn .8s linear infinite}
   .issue .wait:before{display:none}
   .wait button{font:inherit;cursor:pointer;border:0;border-radius:18px;padding:7px 16px;color:inherit;background:#1515156b;box-shadow:inset 0 1px 1px #fff5,2px 1px 5px #7f7f7f72}
   @keyframes turn{to{transform:rotate(360deg)}}

   @media(max-width:600px),(max-height:500px){dialog{width:min(820px,calc(100vw - 16px));height:min(580px,calc(100dvh - 16px));border-radius:21px}}
   @media(prefers-reduced-motion:reduce){dialog,.wait:before,dialog iframe{animation:none;transition:none!important}}
  `;
  const dialog=document.createElement('dialog'),frame=document.createElement('iframe'),wait=document.createElement('div');
  dialog.setAttribute('aria-label','灯神控制台');dialog.className=skin;
  wait.className='wait';wait.setAttribute('role','status');
  frame.title='灯神控制台';frame.referrerPolicy='no-referrer';
  frame.allow='clipboard-write';
  const proof=crypto.randomUUID();
  frame.src=chrome.runtime.getURL('glass-entry.html')+'#'+proof;
  const c=live={host,frame,dialog,focus,proof,page,section,skin,bound:0};
  c.unbind=globalThis.DengshenGlass.bind(dialog);
  const layer=document.createElement('div');layer.className='glass-back';
  dialog.append(layer,frame,wait);root.append(style,dialog);
  let outside=false;
  dialog.addEventListener('pointerdown',e=>{outside=e.target===dialog;});
  dialog.addEventListener('click',e=>{if(e.target===dialog&&outside&&e.isTrusted)close();});
  dialog.addEventListener('cancel',e=>{e.preventDefault();close();});
  dialog.addEventListener('wheel',e=>e.preventDefault(),{passive:false});
  document.documentElement.append(host);
  c.origin=globalThis.DengshenMotion?.takeOrigin()||source(focus);
  dialog.classList.add('pending');
  try{dialog.showModal();c.unlens=globalThis.DengshenGlass.lens(root,layer);frame.focus({preventScroll:true});}catch{close(true);return false;}
  // Start with the real iframe when ready, not an invisible loading surface.
  // A slow frame still gets a visible loading state within 160ms.
  c.reveal=()=>{
   if(live!==c||c.arrived)return;
   clearTimeout(c.revealTimer);c.arrived=true;
   dialog.classList.remove('pending');
   c.flight=globalThis.DengshenMotion?.fly(dialog,c.origin);
  };
  c.revealTimer=setTimeout(c.reveal,160);
  c.timeout=setTimeout(()=>{
   if(live!==c)return;
   dialog.classList.add('issue');
   const dismiss=document.createElement('button');dismiss.type='button';dismiss.textContent='关闭';dismiss.onclick=close;
   wait.replaceChildren('暂时无法加载，请刷新页面重试',dismiss);
  },9000);
  return true;
 }
 function receive(msg){
  const c=live;
  if(!c||!c.host.isConnected||!c.dialog.open||!(msg.frame>0))return null;
  if(msg.op==='bind'){
   if(c.bound||c.proof!==msg.proof)return null;
   c.proof=null;c.bound=msg.frame;
   return {accepted:true,page:c.page,section:c.section};
  }
  if(c.bound!==msg.frame)return null;
  // Only the bound extension frame can consume this single-use seed.
  if(msg.op==='check'&&c.page==='panel'&&(c.section==='search'||location.pathname==='/search')){
   return {accepted:true,skin:c.skin,search:globalThis.DengshenSearchSeed?.()};
  }
  if(msg.op==='close')close();
  if(msg.op==='ready'){
   clearTimeout(c.timeout);
   c.dialog.classList.add('visible');
   if(msg.view!=='account')c.reveal();
   c.host.dataset.view=String(msg.view).slice(0,20);
  }
  return {accepted:true,skin:c.skin};
 }
 chrome.runtime.onMessage.addListener((msg,sender,reply)=>{
  if(sender.id!==chrome.runtime.id||sender.tab)return;
  if(msg?.kind==='DS_CARD_SHOW')reply({shown:show(msg)});
  else if(msg?.kind==='DS_CARD_HOST')reply(receive(msg));
 });
 window.addEventListener('pagehide',()=>close(true));
 window.addEventListener('x-assistant-invalidate',()=>close(true),{once:true});
})();
