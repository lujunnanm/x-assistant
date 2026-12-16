/* Presentation only. Reuse the service controls, timers, and recovery handlers. */
(()=>{
 const root=document.getElementById('x-assistant-float');
 if(!root||root.dataset.glass)return;
 const header=root.querySelector('header'),brand=root.querySelector('[data-a="settings"]');
 if(!header||!brand)return;
 root.dataset.glass='8.0';
 globalThis.DengshenGlass?.bind(root);
 const logo=document.createElement('img');logo.src=chrome.runtime.getURL('icons/dengshen-switch-wordmark.png');
 const mark=document.createElement('span');mark.className='ds-wordmark';mark.setAttribute('aria-hidden','true');
 logo.alt='';logo.width=32;logo.height=32;mark.append(logo);brand.replaceChildren(mark);
 brand.title='打开灯神控制台';brand.setAttribute('aria-label',brand.title);
 const icons=globalThis.DengshenKeys;
 const lens=(button,name)=>{button.innerHTML='<span class="ds-lens" aria-hidden="true">'+icons[name]+'</span>';};
 const keys=[];
 for(const section of root.querySelectorAll('section[data-module]')){
  const btn=section.querySelector('.module-icon'),timer=section.querySelector('.countdown'),issue=section.querySelector('.module-issue');
  if(!btn||!timer||!issue)continue;
  keys.push(btn);
  lens(btn,section.dataset.module);
  const pop=document.createElement('div');pop.className='ds-hint';
  const label=document.createElement('span');label.className='ds-step';
  const reopen=section.querySelector('.ds-reopen');
  if(reopen){
   reopen.style.cssText='padding:0;border:0;background:none;color:inherit;text-align:inherit;min-width:0;overflow-wrap:anywhere';
   pop.append(reopen);
  }
  pop.append(label,timer,issue);section.append(pop);
  const sync=()=>{
   if(reopen)label.hidden=!reopen.hidden;
   const text=section.dataset.caption||btn.getAttribute('aria-label');
   if(label.textContent!==text)label.textContent=text;
  };
  const obs=new MutationObserver(sync);obs.observe(section,{attributes:true,attributeFilter:['data-caption']});
  if(reopen)obs.observe(reopen,{attributes:true,attributeFilter:['hidden']});
  sync();
 }
 keys.push(brand);
 // Keyboard users reach the persistent brand first, then the revealed controls.
 root.insertBefore(brand.parentElement,header);
 let timer, touched=false;
 function show(){clearTimeout(timer);if(root.hasAttribute("data-grabbed"))return;root.dataset.expanded='true';}
 function hide(){clearTimeout(timer);touched=false;delete root.dataset.expanded;}
 function leave(){clearTimeout(timer);timer=setTimeout(()=>{if(root.hasAttribute('data-grabbed'))return leave();if(!root.matches(':hover')&&!root.querySelector(':focus-visible'))hide();},440);}
 root.addEventListener('pointerenter',e=>{if(e.pointerType!=='touch')show()});
 root.addEventListener('pointerleave',leave);
 root.addEventListener('focusin',show);root.addEventListener('focusout',leave);
 document.addEventListener('pointerdown',e=>{if(root.dataset.expanded&&!root.contains(e.target))hide();},true);
 brand.addEventListener('click',event=>{
  if(!root.slot&&event.pointerType==='touch'&&!touched){event.stopImmediatePropagation();touched=true;show();}
 },true);
 root.addEventListener('keydown',e=>{
  if(e.key==='Escape'){document.activeElement?.blur();hide();return;}
  const vertical=root.hasAttribute('data-vertical')||root.parentElement?.hasAttribute('data-vertical');
  if(!['ArrowRight','ArrowLeft'].includes(e.key)&&!(vertical&&['ArrowDown','ArrowUp'].includes(e.key)))return;
  const btns=keys.filter(v=>!v.disabled),i=btns.indexOf(e.target);if(i<0)return;
  e.preventDefault();btns[(i+btns.length+(['ArrowRight','ArrowDown'].includes(e.key)?1:-1))%btns.length].focus();
 });
 function readTheme(){
  const bg=[document.body,document.documentElement].map(el=>el&&getComputedStyle(el).backgroundColor).find(c=>c&&c!=='transparent'&&c!=='rgba(0, 0, 0, 0)');
  const rgb=bg?.match(/[0-9.]+/g)?.map(Number);
  const dark=rgb?.length>=3?rgb[0]*.2126+rgb[1]*.7152+rgb[2]*.0722<132:matchMedia('(prefers-color-scheme: dark)').matches;
  const scheme=dark?'dark':'light';
  if(root.dataset.skin!==scheme)root.dataset.skin=scheme;
 }
 const skinObserver=new MutationObserver(readTheme);
 for(const el of [document.documentElement,document.body])if(el)skinObserver.observe(el,{attributes:true,attributeFilter:['style','class','data-theme']});
 readTheme();
 window.addEventListener('x-assistant-invalidate',()=>{skinObserver.disconnect();hide();},{once:true});
})();
