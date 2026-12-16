// 控制台入口：独立页面或通过受信任的内嵌检查后载入。只做路由和全局按钮。
import {$,send,note} from './ui.js';
import * as overview from './overview.js';
import * as ai from './ai.js';
import * as library from './library.js';
import * as rules from './rules.js';
import * as records from './records.js';
import * as search from './search.js';
import {setupTransparency} from './transparency.js';
import * as update from './update.js';

const analytics={
 async show(){
  try{
   const page=await import('../analytics/page.js');
   if(document.body.dataset.view==='analytics')page.show();
  }catch(error){note('数据页加载失败，请重新打开。','error');console.error(error);}
 }
};
const PAGES={analytics:['数据',analytics],search:['高级搜索',search],ai:['AI 设置',ai],library:['文案库',library],rules:['运行规则',rules],records:['运行记录',records],update:['检查更新',update]};
// 旧版本的锚点（工作页浮窗、工作台里的链接）仍然能跳到对应位置。
const ALIASES={'ai-settings':'ai','default-settings':'ai','time-settings':'rules','interaction-settings':'rules',
 'followback-settings':'rules','reply-memory':'records',logs:'records',
 'worker-details':'records','interaction-stats':'records',activity:'records'};

const links=document.querySelectorAll('.glass-nav nav a');
const menu=$('more-menu');
document.addEventListener('click',event=>{
 if(!menu.contains(event.target)||event.target.closest('a'))menu.open=false;
});
document.addEventListener('keydown',event=>{
 if(menu.open&&event.key==='Escape'){menu.open=false;menu.querySelector('summary').focus();}
});
menu.addEventListener('focusout',event=>{if(event.relatedTarget&&!menu.contains(event.relatedTarget))menu.open=false;});
const views=new Map([...document.querySelectorAll('main>[data-page]')].map(node=>[node.dataset.page,node]));
const started=new Set();

function route(focus){
 const hash=location.hash.slice(1),name=Object.hasOwn(PAGES,hash)?hash:Object.hasOwn(ALIASES,hash)?ALIASES[hash]:'analytics';
 const [title,page]=PAGES[name];
 document.body.dataset.view=name;menu.open=false;
 for(const [key,node] of views)node.hidden=key!==name;
 for(const link of links){
  if(link.getAttribute('href')==='#'+name)link.setAttribute('aria-current','true');
  else link.removeAttribute('aria-current');
 }
 const current=document.querySelector('#settings-nav a[aria-current]');
 if(current&&current.parentElement.scrollWidth>current.parentElement.clientWidth)
  current.scrollIntoView({block:'nearest',inline:'nearest'});
 const view=views.get(name),subnav=view.querySelector('.section-nav');
 if(subnav){
  const active=[...subnav.children].find(a=>a.hash==='#'+hash)||subnav.firstElementChild;
  for(const a of subnav.children){
   $(a.hash.slice(1)).hidden=a!==active;
   if(a===active)a.setAttribute('aria-current','page');else a.removeAttribute('aria-current');
  }
 }
 $('page-title').textContent=title;note('');
 // 只初始化打开过的分页，保留未保存的输入。
 if(!started.has(name)){started.add(name);page.init?.();}
 page.show?.();
 if(focus){
  const anchor=Object.hasOwn(ALIASES,hash)&&$(hash);
  if(anchor&&!subnav)anchor.scrollIntoView({block:'start'});
  else{window.scrollTo(0,0);$('page-title').focus({preventScroll:true});}
 }
}
window.addEventListener('hashchange',()=>route(true));

// 全局状态与更多菜单共用同一个开关，不随分页重新绑定。
overview.init();
setupTransparency();
const manifest=chrome.runtime.getManifest();
$('nav-version').textContent=manifest.version_name||manifest.version;
route(false);
