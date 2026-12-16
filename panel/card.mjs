// One private extension document serves the full and embedded views.
// No web-page postMessage handlers, commands, page HTML or data sharing.
const call=(op,params={})=>chrome.runtime.sendMessage({kind:'DS_CARD',op,...params}).then(r=>r?.ok?r.state:null).catch(()=>null);
const $=selector=>document.querySelector(selector);
async function mount(){
 const session=await call('check');
 if(!session?.accepted)return false;
 if(session.search)globalThis.dsInitialSearch=session.search;
 const html=document.documentElement;
 html.dataset.card='';html.dataset.theme='dark';
 const workspace=$('.workspace'),nav=$('.glass-nav');
 const close=document.createElement('button');
 close.type='button';close.className='card-close';close.title='关闭控制台 (Esc)';close.setAttribute('aria-label','关闭控制台');
 close.innerHTML=globalThis.DengshenKeys.close;
 close.onclick=()=>call('close');
 function putClose(){const parent=workspace.hidden?document.body:nav;if(close.parentElement!==parent)parent.append(close);}
 putClose();
 new MutationObserver(putClose).observe(workspace,{attributes:true,attributeFilter:['hidden']});
 const ready=()=>call('ready',{view:workspace.hidden?'account':document.body.dataset.view||'analytics'});
 const observer=new MutationObserver(ready);
 observer.observe(workspace,{attributes:true,attributeFilter:['hidden']});
 observer.observe(document.body,{attributes:true,attributeFilter:['data-view']});
 ready();
 document.addEventListener('keydown',event=>{
  if(event.key!=='Escape'||event.isComposing||event.defaultPrevented||$('dialog[open],#more-menu[open]'))return;
  // Editors get first refusal. Prevent the browser from dismissing two layers.
  if(!event.defaultPrevented){event.preventDefault();call('close');}
 });
 document.addEventListener('click',event=>{
  const a=event.target.closest('a[href]');
  if(!a||event.defaultPrevented||a.hasAttribute('download')||event.button!==0)return;
  const url=new URL(a.href);
  if(url.origin!==location.origin)return;
  if(['/panel.html','/analytics.html'].includes(url.pathname)){
   // Replacing a subframe URL avoids polluting the original site's Back stack.
   event.preventDefault();location.replace(url.href);
  }else if(['/pro/index.html','/deletion.html','/workbench/workbench.html'].includes(url.pathname)){
   event.preventDefault();chrome.tabs.create({url:url.href});
  }
 });
 return true;
}
if(self===top||await mount()){
 globalThis.DengshenGlass.bind(document.documentElement);
 globalThis.DengshenMotion?.panel();
 await import('../pro/settings-gate.mjs');
}
