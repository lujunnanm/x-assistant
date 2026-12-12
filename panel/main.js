// 控制台入口：授权通过后由 pro/settings-gate.mjs 载入。只做路由和全局按钮。
import {$,send,note} from './ui.js';
import * as overview from './overview.js';
import * as ai from './ai.js';
import * as library from './library.js';
import * as rules from './rules.js';
import * as records from './records.js';
import * as update from './update.js';

const PAGES={overview:['总览',overview],ai:['AI 设置',ai],library:['文案库',library],rules:['运行规则',rules],records:['记录',records],update:['检查更新',update]};
// 旧版本的锚点（工作页浮窗、工作台里的链接）仍然能跳到对应位置。
const ALIASES={'ai-settings':'ai','default-settings':'ai','time-settings':'rules','interaction-settings':'rules',
 'followback-settings':'rules','reply-memory':'records',following:'records',logs:'records'};

const links=[...document.querySelectorAll('#settings-nav a'),document.getElementById('nav-update')];
const views=new Map([...document.querySelectorAll('main>[data-page]')].map(node=>[node.dataset.page,node]));
const started=new Set();

function route(focus){
 const hash=location.hash.slice(1),name=PAGES[hash]?hash:ALIASES[hash]||'overview';
 const [title,page]=PAGES[name];
 for(const [key,node] of views)node.hidden=key!==name;
 for(const link of links){
  if(link.getAttribute('href')==='#'+name)link.setAttribute('aria-current','true');
  else link.removeAttribute('aria-current');
 }
 $('page-title').textContent=title;note('');
 // 每个页面第一次打开时才初始化，打开控制台时只读总览需要的数据。
 if(!started.has(name)){started.add(name);page.init?.();}
 page.show?.();
 if(focus){
  const anchor=ALIASES[hash]&&$(hash);
  if(anchor)anchor.scrollIntoView({block:'start'});
  else{window.scrollTo(0,0);$('page-title').focus({preventScroll:true});}
 }
}
window.addEventListener('hashchange',()=>route(true));

$('stop-all').onclick=async()=>{
 try{await send('STOP_ALL');note('已请求停止全部模块；已提交的请求无法撤回，结果未知时仍需人工核对');}
 catch(error){note(error.message,'error');}
};
// 页眉的运行状态和导航上的文案数来自总览，直接打开其他页面时也要读。
if(!started.has('overview')){started.add('overview');overview.init();}
const manifest=chrome.runtime.getManifest();
$('nav-version').textContent=manifest.version_name||manifest.version;
route(false);
