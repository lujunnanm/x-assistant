// 工作台界面。所有写入经后台串行处理；这里只读存储、调用 DeepSeek、渲染。
// 采集到的内容一律用 textContent 渲染。
import {WB,normalizeSettings,engagement,postTime,isBenchmark,cleanHandle,httpsUrl,makeId,hashText,clip,cut} from './store.mjs';
import {buildBrief,parseIntel,intelCounts,evidenceFor} from './grok.mjs';
import {deepseekJSON,buildMining,parseTopics,buildWriting,parseDrafts,gatherEvidence,buildDistill,parseProfile,postEvidence,newsEvidence} from './ai.mjs';
import {checkDraft,weightedLength} from './checks.mjs';
import {mergeProfiles} from './profiles.mjs';
import {isWorkbenchRow} from './origin.mjs';

const $=id=>document.getElementById(id);
const LIBRARY='xAssistantPostingCopiesV1',SERVICE='xAssistantManagedServiceV1',DEEPSEEK='xAssistantDeepSeekKeyV1';
const timezone=Intl.DateTimeFormat().resolvedOptions().timeZone||'';
let data={settings:normalizeSettings(),posts:[],news:{items:[],status:{}},topics:[],drafts:[],profiles:mergeProfiles(),library:[],service:null,hasDeepSeek:false,hook:{url:'',configured:false}};
const edits=new Map(),checkedNews=new Set(),openReplies=new Set();
let freshDrafts=[],pendingIntel=null,settingsDirty=false,selectedTopic='',enableOnImport=new Map();

function h(tag,props={},...children){
 const node=document.createElement(tag);
 for(const [key,value] of Object.entries(props)){
  if(value===undefined||value===null||value===false)continue;
  if(key==='class')node.className=value;
  else if(key.startsWith('on'))node.addEventListener(key.slice(2),value);
  else if(key in node&&key!=='list')node[key]=value;
  else node.setAttribute(key,value===true?'':value);
 }
 node.append(...children.flat().filter(c=>c!==null&&c!==undefined&&c!==false));
 return node;
}
const link=(url,label)=>httpsUrl(url)?h('a',{href:httpsUrl(url),target:'_blank',rel:'noopener noreferrer'},label):h('span',{},label);
const badge=(text,tone='')=>h('span',{class:'badge '+tone},text);
const empty=text=>h('p',{class:'empty'},text);
const number=value=>value==null?'—':value>=1e4?(value/1e4).toFixed(value>=1e5?0:1)+'万':String(value);
const ago=value=>{
 const time=typeof value==='number'?value:Date.parse(value);
 if(!time)return '时间未知';
 const minutes=Math.max(0,Math.round((Date.now()-time)/6e4));
 return minutes<60?minutes+' 分钟前':minutes<48*60?Math.round(minutes/60)+' 小时前':Math.round(minutes/1440)+' 天前';
};
function say(text,tone='info'){
 const box=$('message');box.textContent=text;box.dataset.tone=tone;box.hidden=!text;
 clearTimeout(say.timer);if(text&&tone!=='error')say.timer=setTimeout(()=>box.hidden=true,7000);
}
async function send(kind,extra={}){
 const response=await chrome.runtime.sendMessage({kind,...extra});
 if(!response?.ok)throw Error(response?.error||'后台没有响应，请在扩展管理页重新加载灯神');
 return response.state;
}
const run=(button,task,busy='处理中…')=>async event=>{
 event?.preventDefault?.();
 const target=button||event.currentTarget,label=target.textContent;
 if(target.disabled)return;
 target.disabled=true;target.textContent=busy;
 try{await task(event);}catch(error){say(error.message,'error');}
 finally{target.disabled=false;target.textContent=label;}
};
const on=(id,task,busy)=>{const node=$(id);node.addEventListener('click',run(node,task,busy));};
async function copy(text,done){
 try{await navigator.clipboard.writeText(text);say(done);}
 catch{const area=h('textarea',{value:text,rows:10,class:'fallback'});$('message').replaceChildren('自动复制失败，请手动复制：',area);$('message').hidden=false;$('message').dataset.tone='error';area.select();}
}

async function load(){
 const [stored,hook]=await Promise.all([
  chrome.storage.local.get([...Object.values(WB).filter(key=>key!==WB.GROK_KEY),LIBRARY,SERVICE,DEEPSEEK]),
  send('WB_GROK_GET'),
 ]);
 data={
  settings:normalizeSettings(stored[WB.SETTINGS]),
  posts:stored[WB.POSTS]||[],
  news:{items:[],status:{},...stored[WB.NEWS]},
  topics:stored[WB.TOPICS]||[],
  drafts:stored[WB.DRAFTS]||[],
  profiles:mergeProfiles(stored[WB.PROFILES]),
  library:stored[LIBRARY]?.rows||[],
  service:stored[SERVICE]||null,
  hasDeepSeek:!!stored[DEEPSEEK],
  hook,
 };
}
const posting=()=>!!(data.service?.enabled&&data.service?.selected?.posting);
const ready=topic=>gatherEvidence(topic,data.posts,data.news.items);

function renderOverview(){
 const imported=data.library.filter(isWorkbenchRow);
 const stat=(label,value,detail,href)=>h('a',{class:'stat',href},h('span',{},label),h('b',{},String(value)),h('small',{},detail));
 $('stats').replaceChildren(
  stat('资讯',data.news.items.length,data.news.refreshedAt?ago(data.news.refreshedAt)+'刷新':'还没刷新','#news'),
  stat('爆帖',data.posts.length,'对标 '+data.posts.filter(p=>isBenchmark(p.author,data.settings)).length+' · 未核验 '+data.posts.filter(p=>!p.verified).length,'#posts'),
  stat('选题',data.topics.length,data.topics[0]?'最新 '+ago(data.topics[0].createdAt):'还没挖掘','#topics'),
  stat('草稿',data.drafts.length,'文案库里的工作台稿 '+imported.length+' 条','#drafts'));
 const line=(ok,text)=>h('li',{class:ok?'ok':'off'},text);
 $('health').replaceChildren(
  line(data.hasDeepSeek,data.hasDeepSeek?'DeepSeek 密钥已保存':'缺 DeepSeek 密钥：到灯神「AI 配置」保存'),
  line(data.settings.captureEnabled,data.settings.captureEnabled?'浏览采集已开启':'浏览采集已关闭'),
  line(data.hook.configured,data.hook.configured?'已接入自己的 Grok':'尚未接入 Grok（仍可用复制 / 粘贴）'),
  line(!posting(),posting()?'发帖模块运行中：导入并启用的稿件会按队列自动发出':'发帖模块未运行：导入的稿件只会进文案库'));
}

function renderNews(){
 $('source-status').replaceChildren(...data.settings.sources.filter(s=>s.enabled).map(source=>{
  const status=data.news.status?.[source.id];
  return badge(source.name+(status?status.ok?' · '+status.count+' 条':' · 失败：'+status.error:' · 未刷新'),status&&!status.ok?'bad':'');
 }));
 const select=$('news-source'),current=select.value;
 select.replaceChildren(h('option',{value:''},'全部'),...[...new Set(data.news.items.map(i=>i.source))].map(name=>h('option',{value:name},name)));
 select.value=[...select.options].some(o=>o.value===current)?current:'';
 const query=$('news-search').value.trim().toLowerCase();
 const items=data.news.items.filter(i=>(!select.value||i.source===select.value)&&(!query||i.title.toLowerCase().includes(query))).slice(0,120);
 for(const id of checkedNews)if(!data.news.items.some(i=>i.id===id))checkedNews.delete(id);
 $('news-topic').disabled=!checkedNews.size;
 $('news-list').replaceChildren(...(items.length?items.map(item=>h('article',{class:'item news'},
  h('input',{type:'checkbox','aria-label':'选择资讯',checked:checkedNews.has(item.id),onchange:e=>{e.target.checked?checkedNews.add(item.id):checkedNews.delete(item.id);$('news-topic').disabled=!checkedNews.size;}}),
  h('div',{},
   h('h4',{},link(item.url,item.title)),
   h('p',{class:'meta'},item.source,' · ',ago(item.publishedAt||item.fetchedAt),item.points?' · '+item.points+' 分 / '+item.comments+' 评':'',item.discussion&&item.discussion!==item.url?[' · ',link(item.discussion,'讨论')]:null,item.via==='grok'?badge('Grok 转述','warn'):null),
   item.summary?h('p',{class:'summary'},cut(item.summary,220)):null),
  h('div',{class:'actions'},
   h('button',{class:'ghost',onclick:run(null,()=>topicFrom(item.title,[newsEvidence(item)],true))},'写这条'),
   h('button',{class:'ghost quiet',onclick:run(null,()=>send('WB_NEWS_REMOVE',{id:item.id}))},'移除'))
 )):[empty('还没有资讯。点“立即刷新”。')]));
}

async function topicFrom(question,evidence,go){
 const topic={id:makeId('t'),createdAt:new Date().toISOString(),question:cut(question,300),why:'',heat:3,angles:[],evidence,origin:'manual'};
 await send('WB_TOPICS_ADD',{topics:[topic]});
 await load();
 if(go){selectedTopic=topic.id;location.hash='#write';render();}
 else{render();say('已建选题');}
}

function postCard(post){
 const bench=isBenchmark(post.author,data.settings),m=post.metrics||{};
 return h('article',{class:'item post'},
  h('div',{},
   h('p',{class:'meta'},h('b',{},post.name||'@'+post.author),' @'+post.author+' · '+ago(postTime(post)),
    bench?badge('对标','ice'):null,
    post.verified?badge('页面实读','good'):badge(post.source==='grok'?'Grok 转述 · 未核验':'手动 · 未核验','warn'),
    post.timeMismatch&&!post.verified?badge('时间对不上','bad'):null,
    post.truncated?badge('正文被折叠，点进原帖补全','warn'):null),
   h('p',{class:'body'},post.text||'（只有媒体）'),
   post.quote?h('p',{class:'quote'},cut(post.quote,300)):null,
   post.whyHot?h('p',{class:'summary'},'为什么火：'+post.whyHot):null,
   h('p',{class:'meta'},'浏览 '+number(m.views)+' · 赞 '+number(m.likes)+' · 转 '+number(m.reposts)+' · 评 '+number(m.replies)+' · 藏 '+number(m.bookmarks)),
   post.replies?.length?h('details',{open:openReplies.has(post.id),ontoggle:e=>e.target.open?openReplies.add(post.id):openReplies.delete(post.id)},
    h('summary',{},'收到的回复 '+post.replies.length+' 条'),
    h('ul',{},post.replies.slice(0,20).map(r=>h('li',{},(r.author?'@'+r.author+'：':'')+r.text)))):null),
  h('div',{class:'actions'},
   link(post.url,post.verified?'原帖 ↗':'打开核验 ↗'),
   h('button',{class:'ghost',onclick:run(null,()=>topicFrom('关于“'+cut(post.text.replace(/\s+/g,' '),60)+'”大家在关心什么',[postEvidence(post)],true))},'以此写稿'),
   h('button',{class:'ghost',onclick:run(null,()=>send('WB_POST_STAR',{id:post.id,starred:!post.starred}))},post.starred?'取消收藏':'收藏'),
   h('button',{class:'ghost quiet',onclick:run(null,()=>send('WB_POST_REMOVE',{id:post.id}))},'移除')));
}
function renderPosts(){
 const filter=$('posts-filter').value,query=$('posts-search').value.trim().toLowerCase();
 const bench=p=>isBenchmark(p.author,data.settings);
 const rows=data.posts.filter(p=>({all:true,bench:bench(p),hot:!bench(p),unverified:!p.verified,starred:!!p.starred})[filter])
  .filter(p=>!query||(p.author+' '+p.name+' '+p.text).toLowerCase().includes(query))
  .sort($('posts-sort').value==='time'?(a,b)=>postTime(b)-postTime(a):(a,b)=>engagement(b)-engagement(a));
 $('posts-count').textContent=rows.length+' / '+data.posts.length+' 条'+(rows.length>80?'，只显示前 80 条':'');
 $('post-list').replaceChildren(...(rows.length?rows.slice(0,80).map(postCard):[empty('这里还没有帖子。打开 x.com 浏览对标账号主页，或去“Grok 情报员”收一批。')]));
}

function context(topic=''){
 return {topic,accounts:data.settings.benchmarks,sinceHours:data.settings.sinceHours,minLikes:data.settings.minLikes,minViews:data.settings.minViews,timezone};
}
function renderGrok(){
 $('setup-preview').value=buildBrief('setup',context());
 if(document.activeElement!==$('hook-url')&&!$('hook-url').dataset.dirty)$('hook-url').value=data.hook.url;
 $('hook-status').textContent=data.hook.configured?'已接入自己的 Grok':'请接入自己的 Grok';
 $('hook-key').placeholder='粘贴你自己的 Webhook 密钥';
 $('hook-fire').disabled=!data.hook.configured;
}

function renderTopics(){
 $('topic-list').replaceChildren(...(data.topics.length?data.topics.map(topic=>h('article',{class:'item topic'},
  h('div',{},
   h('h4',{},topic.question),
   h('p',{class:'meta'},'热度 '+'●'.repeat(topic.heat)+'○'.repeat(5-topic.heat)+' · '+ago(topic.createdAt),badge({deepseek:'DeepSeek 挖掘',grok:'Grok 转述',manual:'手动'}[topic.origin]||topic.origin,topic.origin==='grok'?'warn':'')),
   topic.why?h('p',{class:'summary'},topic.why):null,
   topic.angles?.length?h('ul',{},topic.angles.map(a=>h('li',{},a))):null,
   topic.evidence?.length?h('p',{class:'sources'},'依据：',topic.evidence.map((e,i)=>link(e.url,'['+(i+1)+'] '+cut(e.label,28)))):h('p',{class:'meta'},'没有挂依据，写稿时只能靠你填的观点')),
  h('div',{class:'actions'},
   h('button',{onclick:()=>{selectedTopic=topic.id;location.hash='#write';}},'写这个'),
   h('button',{class:'ghost quiet',onclick:run(null,()=>send('WB_TOPIC_REMOVE',{id:topic.id}))},'移除'))
 )):[empty('还没有选题。先收一些资讯和帖子，再点挖掘。')]));
}

const currentTopic=()=>data.topics.find(t=>t.id===$('write-topic').value);
const currentProfile=()=>data.profiles.find(p=>p.id===$('write-profile').value)||data.profiles[0];
function renderWrite(){
 const topics=$('write-topic'),wanted=selectedTopic||topics.value;
 topics.replaceChildren(...(data.topics.length?data.topics.map(t=>h('option',{value:t.id},t.question)):[h('option',{value:''},'先去“选题挖掘”建一个问题')]));
 if(data.topics.some(t=>t.id===wanted)){topics.value=wanted;selectedTopic=wanted;}
 const profiles=$('write-profile'),chosen=profiles.value;
 profiles.replaceChildren(...data.profiles.map(p=>h('option',{value:p.id},p.name)));
 if(data.profiles.some(p=>p.id===chosen))profiles.value=chosen;
 $('write-profile-summary').textContent=currentProfile().summary+'（'+currentProfile().basis+'）';
 const evidence=currentTopic()?.evidence||[];
 $('write-evidence').replaceChildren(...(evidence.length?[h('span',{class:'meta'},'素材 '+evidence.length+' 条：'),...evidence.map((e,i)=>link(e.url,'['+(i+1)+'] '+cut(e.label,36)))]:[]));
 $('write-results-title').hidden=!freshDrafts.length;
 $('write-results').replaceChildren(...data.drafts.filter(d=>freshDrafts.includes(d.id)).map(draftCard));
}

function draftChecks(draft,text){
 const evidence=ready({evidence:draft.evidence});
 return checkDraft(text,{sources:evidence.texts,note:draft.note||'',topic:draft.topicQuestion||'',unverified:evidence.unverified,factChecks:draft.factChecks||[],factCheckedText:draft.factCheckedText});
}
function draftCard(draft){
 const row=draft.imported&&data.library.find(r=>r.id===draft.imported.rowId);
 const text=()=>edits.get(draft.id)??draft.text;
 const length=h('span',{class:'meta'}),issues=h('ul',{class:'checks'}),confirmBox=h('div',{class:'confirm',hidden:true});
 const save=h('button',{class:'ghost'},'保存修改'),load=h('button',{},row?'已在文案库':'导入文案库');
 const update=()=>{
  const value=text(),found=draftChecks(draft,value);
  length.textContent='加权长度 '+weightedLength(value)+' / 280';
  issues.replaceChildren(...(found.length?found.map(i=>h('li',{class:i.level},i.message)):[h('li',{class:'info'},'规则检查没有发现问题（事实仍需你自己确认）')]));
  save.disabled=value===draft.text;load.disabled=!!row||!value.trim();confirmBox.hidden=true;
  return found;
 };
 const area=h('textarea',{rows:Math.min(14,Math.max(5,text().split('\n').length+2)),value:text(),'aria-label':'草稿正文','data-draft':draft.id,oninput:e=>{e.target.value===draft.text?edits.delete(draft.id):edits.set(draft.id,e.target.value);update();}});
 const enable=h('input',{type:'checkbox',checked:enableOnImport.get(draft.id)??data.settings.importEnabled,onchange:e=>enableOnImport.set(draft.id,e.target.checked)});
 const doImport=async()=>{
  const result=await send('WB_IMPORT',{draftId:draft.id,text:text(),enabled:enable.checked});
  edits.delete(draft.id);
  say('已导入文案库，标记为“工作台”'+(result.enabled?posting()?'。发帖模块运行中，会按队列自动发出。':'，状态启用。':'，状态停用。'));
 };
 save.addEventListener('click',run(save,async()=>{await send('WB_DRAFT_SAVE',{id:draft.id,text:text()});edits.delete(draft.id);say('草稿已保存');}));
 load.addEventListener('click',run(load,async()=>{
  const red=update().filter(i=>i.level==='red');
  if(!red.length)return doImport();
  const force=h('button',{class:'danger'},'仍然导入');
  force.addEventListener('click',run(force,doImport));
  confirmBox.replaceChildren(h('span',{},'有 '+red.length+' 个严重问题，确定要导入吗？'),force,h('button',{class:'ghost',onclick:()=>confirmBox.hidden=true},'返回修改'));
  confirmBox.hidden=false;
 }));
 update();
 const profile=data.profiles.find(p=>p.id===draft.profileId);
 return h('article',{class:'item draft','data-id':draft.id},
  h('div',{},
   h('p',{class:'meta'},ago(draft.createdAt),badge(draft.engine==='grok'?'Grok 写':'DeepSeek 写'),profile?badge(profile.name):null,
    draft.imported?badge(row?'在文案库 · '+(row.enabled?'启用':'停用'):'已移出文案库（发出或删除）',row?'ice':''):null),
   draft.topicQuestion?h('p',{class:'summary'},'问题：'+draft.topicQuestion):null,
   draft.angle?h('p',{class:'summary'},'角度：'+draft.angle):null,
   area,length,issues,
   draft.evidence?.length?h('p',{class:'sources'},'依据：',draft.evidence.map((e,i)=>link(e.url,'['+(i+1)+']'))):null,
   confirmBox,
   h('div',{class:'bar'},load,h('label',{class:'check inline'},enable,'导入后启用'),save,
    h('button',{class:'ghost',onclick:run(null,()=>copy(text(),'正文已复制'))},'复制正文'),
    h('button',{class:'ghost',onclick:run(null,async()=>{await send('WB_DRAFT_SAVE',{id:draft.id,text:text()});edits.delete(draft.id);await copy(buildBrief('verify',{draftId:draft.id,draftText:text().trim()}),'核查指令已复制。发给 Grok，再把回复收回工作台。');})},'让 Grok 核查'),
    h('button',{class:'ghost quiet',onclick:run(null,async()=>{await send('WB_DRAFT_REMOVE',{id:draft.id});edits.delete(draft.id);})},'删除草稿'))));
}
function renderDrafts(){
 const filter=$('drafts-filter').value;
 const rows=data.drafts.filter(d=>filter==='all'||(filter==='imported')===!!d.imported);
 $('drafts-count').textContent=rows.length+' 条';
 $('draft-list').replaceChildren(...(rows.length?rows.slice(0,60).map(draftCard):[empty('还没有草稿。去写作台写几条。')]));
}

function renderStyles(){
 const handles=$('distill-handle'),chosen=handles.value;
 handles.replaceChildren(...data.settings.benchmarks.map(name=>h('option',{value:name},'@'+name+'（已收集 '+data.posts.filter(p=>p.author.toLowerCase()===name.toLowerCase()).length+' 条）')));
 if(data.settings.benchmarks.includes(chosen))handles.value=chosen;
 $('profile-list').replaceChildren(...data.profiles.map(profile=>{
  const name=h('input',{value:profile.name,'aria-label':'风格名'}),rules=h('textarea',{rows:8,value:profile.rules,'aria-label':'写作规则'});
  const changed=!!profile.updatedAt;
  return h('article',{class:'item profile'},h('div',{},
   h('p',{class:'meta'},profile.basis,profile.builtin?badge(changed?'内置 · 已修改':'内置'):badge('蒸馏','ice')),
   name,h('p',{class:'summary'},profile.summary),rules,
   h('div',{class:'bar'},
    h('button',{onclick:run(null,async()=>{await send('WB_PROFILE_SAVE',{profile:{...profile,name:name.value,rules:rules.value}});say('风格卡已保存');})},'保存'),
    !profile.builtin||changed?h('button',{class:'ghost quiet',onclick:run(null,()=>send('WB_PROFILE_REMOVE',{id:profile.id}))},profile.builtin?'恢复内置':'删除'):null)));
 }));
}

function renderSources(checked=new Map()){
 $('s-sources').replaceChildren(...data.settings.sources.map(source=>h('div',{class:'source'},
  h('label',{class:'check'},h('input',{type:'checkbox',checked:checked.get(source.id)??source.enabled,'data-source':source.id}),source.name),
  h('small',{},source.url),
  source.id.startsWith('custom_')?h('button',{type:'button',class:'ghost quiet',onclick:run(null,()=>saveSources(formSources().filter(x=>x.id!==source.id)))},'删除'):null)));
}
async function saveSources(sources){
 await send('WB_SETTINGS_SAVE',{patch:{sources}});await load();
 renderSources();
}
function renderSetup(){
 if(settingsDirty)return;
 const s=data.settings;
 $('s-capture').checked=s.captureEnabled;$('s-bench').value=s.benchmarks.join('\n');$('s-keywords').value=s.keywords.join('，');
 $('s-likes').value=s.minLikes;$('s-views').value=s.minViews;$('s-since').value=s.sinceHours;
 $('s-auto').checked=s.autoNews;$('s-interval').value=s.newsIntervalHours;$('s-enabled').checked=s.importEnabled;
 renderSources();
}

const views={overview:renderOverview,news:renderNews,posts:renderPosts,grok:renderGrok,topics:renderTopics,write:renderWrite,drafts:renderDrafts,styles:renderStyles,setup:renderSetup};
const currentView=()=>views[location.hash.slice(1)]?location.hash.slice(1):'overview';
function render(){
 const name=currentView();
 for(const section of document.querySelectorAll('[data-view]'))section.hidden=section.dataset.view!==name;
 for(const a of $('nav').querySelectorAll('a'))a.toggleAttribute('aria-current',a.getAttribute('href')==='#'+name);
 views[name]();
}
// 正在列表里打字时不重画，免得光标跳走；离开输入框后补画。
const typing=()=>document.activeElement?.closest?.('#draft-list,#write-results,#profile-list')&&/^(TEXTAREA|INPUT)$/.test(document.activeElement.tagName)&&document.activeElement.type!=='checkbox';
let stale=false;
async function refresh(){await load();if(typing()){stale=true;return;}stale=false;render();}
document.addEventListener('focusout',()=>setTimeout(()=>{if(stale&&!typing()){stale=false;render();}},150));
let refreshTimer=0;
chrome.storage.onChanged.addListener((changes,area)=>{
 if(area!=='local'||!Object.keys(changes).some(k=>k.startsWith('dsWb')||[LIBRARY,SERVICE,DEEPSEEK].includes(k)))return;
 clearTimeout(refreshTimer);refreshTimer=setTimeout(()=>refresh().catch(e=>say(e.message,'error')),60);
});
window.addEventListener('hashchange',()=>{say('');render();window.scrollTo(0,0);});

for(const button of document.querySelectorAll('[data-act="refresh-news"]'))button.addEventListener('click',run(button,async()=>{
 const result=await send('WB_NEWS_REFRESH'),failed=Object.values(result.status).filter(s=>!s.ok).length;
 say('新增 '+result.added+' 条资讯'+(failed?'，'+failed+' 个来源失败（见资讯雷达）':''),failed?'error':'info');
},'抓取中…'));
for(const id of ['news-source','posts-filter','posts-sort','drafts-filter'])$(id).addEventListener('change',render);
for(const id of ['news-search','posts-search'])$(id).addEventListener('input',render);
on('news-topic',async()=>{
 const items=data.news.items.filter(i=>checkedNews.has(i.id)).slice(0,8);
 await topicFrom(items.length===1?items[0].title:'这几条消息对普通用户意味着什么：'+items.map(i=>cut(i.title,24)).join('；'),items.map(newsEvidence),true);
 checkedNews.clear();
});
on('manual-add',async()=>{await send('WB_POST_ADD',{url:$('manual-url').value,text:$('manual-text').value});$('manual-url').value='';$('manual-text').value='';say('已添加');});

for(const button of document.querySelectorAll('[data-copy]'))button.addEventListener('click',run(button,async()=>{
 if(button.dataset.copy==='setup')return copy(buildBrief('setup',context()),'建例程指令已复制，发给任意一个 Grok Bot。');
 return copy(buildBrief($('ask-task').value,context($('ask-topic').value.trim())),'指令已复制，发给 Grok。回复完成后把结果收回来。');
}));
$('hook-url').addEventListener('input',e=>e.target.dataset.dirty='1');
const allow=async url=>{
 const origin=new URL(url).origin+'/*';
 if(!await chrome.permissions.request({origins:[origin]}))throw Error('没有授予访问 '+new URL(url).hostname+' 的权限，未保存');
};
$('hook-save').addEventListener('click',async()=>{
 try{
  const url=$('hook-url').value.trim(),key=$('hook-key').value.trim();
  if(!httpsUrl(url)||!key)throw Error('请填写你自己的 HTTPS Webhook URL 和密钥。');
  await allow(url); // 必须紧跟点击，浏览器才会弹授权框
  await send('WB_GROK_SAVE',{url,key});
  $('hook-key').value='';delete $('hook-url').dataset.dirty;await load();renderGrok();renderOverview();say('已保存你的 Grok 接入。');
 }catch(error){say(error.message,'error');}
});
on('hook-clear',async()=>{await send('WB_GROK_CLEAR');$('hook-url').value='';$('hook-key').value='';delete $('hook-url').dataset.dirty;await load();renderGrok();renderOverview();say('已断开 Grok。');});
on('hook-fire',async()=>{await send('WB_GROK_TRIGGER',{task:$('hook-task').value,topic:$('hook-topic').value,timezone});say('Grok Bot 已受理。等它跑完，到它的对话里复制结果贴到下面。');},'正在叫它…');
$('intel-text').addEventListener('input',()=>{pendingIntel=null;$('intel-apply').disabled=true;$('intel-summary').textContent='';});
on('intel-check',async()=>{
 const intel=parseIntel($('intel-text').value),c=intelCounts(intel);
 pendingIntel=$('intel-text').value;$('intel-apply').disabled=false;
 $('intel-summary').textContent='读到：帖子 '+c.posts+'、资讯 '+c.news+'、问题 '+c.questions+'、稿子 '+c.drafts+'、核查 '+c.checks+(intel.warnings.length?'。注意：'+intel.warnings.join('；'):'');
});
$('intel-apply').addEventListener('click',async()=>{
 const button=$('intel-apply');button.disabled=true;
 try{
  const s=await send('WB_GROK_IMPORT',{text:pendingIntel});
  $('intel-summary').textContent='已收进：新帖子 '+s.posts+'（共读到 '+s.postsSeen+'）、资讯 '+s.news+'、选题 '+s.topics+'、稿子 '+s.drafts+'、核查 '+s.checks+(s.unmatchedChecks?'（'+s.unmatchedChecks+' 条核查找不到对应草稿）':'')+(s.warnings.length?'。注意：'+s.warnings.join('；'):'');
  $('intel-text').value='';pendingIntel=null;
 }catch(error){say(error.message,'error');button.disabled=false;}
});

on('mine',async()=>{
 const request=buildMining(data.posts,data.news.items,{sinceHours:Number($('mine-window').value)});
 if(request.count.posts+request.count.news<3)throw Error('素材太少（帖子 '+request.count.posts+'、资讯 '+request.count.news+'）。先刷新资讯、浏览 X 或让 Grok 收一批，或扩大时间范围');
 $('mine-status').textContent='正在分析帖子 '+request.count.posts+' 条、资讯 '+request.count.news+' 条…';
 try{
  const topics=parseTopics(await deepseekJSON({system:request.system,input:request.input}),request.refs);
  await send('WB_TOPICS_ADD',{topics});
  $('mine-status').textContent='挖到 '+topics.length+' 个问题'+(request.count.posts?'':'（本次只有资讯，没有帖子和回复）');
 }catch(error){$('mine-status').textContent='';throw error;}
},'分析中…');
on('topic-add',async()=>{const question=$('topic-new').value.trim();if(!question)throw Error('先写下问题');await topicFrom(question,[],false);$('topic-new').value='';});

$('write-topic').addEventListener('change',()=>{selectedTopic=$('write-topic').value;renderWrite();});
$('write-profile').addEventListener('change',renderWrite);
function writingInput(){
 const topic=currentTopic();
 if(!topic)throw Error('先选一个问题');
 const profile=currentProfile(),note=$('write-note').value.trim(),evidence=ready(topic);
 if(!evidence.items.length&&!note)throw Error('这个问题没有素材，请在“我的观点和实测”里写点内容');
 if(profile.id==='dzy_test'&&!note)throw Error('实测风格需要你先填实测结果');
 return {topic,profile,note,evidence};
}
on('write-deepseek',async()=>{
 const {topic,profile,note,evidence}=writingInput();
 const request=buildWriting({topic,evidence:evidence.items,profile,note,length:$('write-length').value});
 const drafts=parseDrafts(await deepseekJSON({system:request.system,input:request.input,maxTokens:$('write-length').value==='long'?8192:4096}),topic,profile.id,note,evidence.items);
 freshDrafts=drafts.map(d=>d.id);
 await send('WB_DRAFTS_ADD',{drafts});
 say('写好 '+drafts.length+' 条，已存进草稿库');
},'写稿中…');
let grokWriting=null;
on('write-grok',async()=>{
 const {topic,profile,note,evidence}=writingInput();
 grokWriting={topic,profileId:profile.id,note};
 const lines=evidence.items.slice(0,10).map(e=>'- '+e.url+' ：'+cut(e.text.replace(/\s+/g,' '),240)).join('\n');
 await copy(buildBrief('write',{...context(),topic:topic.question,evidence:lines,style:profile.rules+($('write-length').value==='long'?'\n篇幅：长帖':'\n篇幅：短帖，130 汉字以内'),note}),'写稿指令已复制。发给 Grok，再把回复贴到下面。');
});
on('write-paste-apply',async()=>{
 const intel=parseIntel($('write-paste').value);
 if(!intel.drafts.length)throw Error('这段回复里没有稿子');
 const topic=grokWriting?.topic||currentTopic(),at=new Date().toISOString();
 const drafts=intel.drafts.map(d=>({id:makeId('d'),createdAt:at,updatedAt:at,text:d.text,angle:d.angle,engine:'grok',profileId:grokWriting?.profileId||currentProfile().id,topicId:topic?.id||'',topicQuestion:topic?.question||'',note:grokWriting?.note??$('write-note').value.trim(),
  evidence:[...(topic?.evidence||[]),...d.sourceUrls.filter(url=>!topic?.evidence?.some(e=>e.url===url)).map(url=>evidenceFor(url,data.posts,data.news.items))],factChecks:[],imported:null}));
 freshDrafts=drafts.map(d=>d.id);
 await send('WB_DRAFTS_ADD',{drafts});
 $('write-paste').value='';say('收了 '+drafts.length+' 条草稿');
});

on('distill',async()=>{
 const handle=cleanHandle($('distill-handle').value);
 if(!handle)throw Error('先在设置里填对标账号');
 const request=buildDistill(handle,data.posts);
 const profile=parseProfile(await deepseekJSON({system:request.system,input:request.input}),handle,request.count);
 await send('WB_PROFILE_SAVE',{profile});
 say('已生成风格卡：'+profile.name);
},'蒸馏中…');

$('settings').addEventListener('input',e=>{if(!e.target.id.startsWith('s-feed'))settingsDirty=true;});
const formSources=()=>data.settings.sources.map(s=>({...s,enabled:$('s-sources').querySelector('[data-source="'+s.id+'"]')?.checked??s.enabled}));
$('settings').addEventListener('submit',async event=>{
 event.preventDefault();
 try{
  await send('WB_SETTINGS_SAVE',{patch:{captureEnabled:$('s-capture').checked,benchmarks:$('s-bench').value.split(/[\s,，]+/).filter(Boolean),keywords:$('s-keywords').value.split(/[,，\n]+/).map(w=>w.trim()).filter(Boolean),
   minLikes:$('s-likes').value,minViews:$('s-views').value,sinceHours:$('s-since').value,autoNews:$('s-auto').checked,newsIntervalHours:$('s-interval').value,importEnabled:$('s-enabled').checked,sources:formSources()}});
  settingsDirty=false;enableOnImport=new Map();await refresh();say('设置已保存');
 }catch(error){say(error.message,'error');}
});
$('s-feed-add').addEventListener('click',async()=>{
 try{
  const url=httpsUrl($('s-feed-url').value);
  if(!url)throw Error('订阅地址必须是 https 链接');
  await allow(url);
  const id='custom_'+hashText(url).replace(/[^a-z0-9]/g,'');
  await saveSources([...formSources().filter(s=>s.id!==id&&s.url!==url),{id,name:clip($('s-feed-name').value,40),type:'rss',url,enabled:true}]);
  $('s-feed-url').value='';$('s-feed-name').value='';say('来源已添加');
 }catch(error){say(error.message,'error');}
});
for(const button of document.querySelectorAll('[data-clear]')){
 let armed=0;const label=button.textContent;
 button.addEventListener('click',async()=>{
  if(Date.now()-armed>5000){armed=Date.now();button.textContent='再点一次确认';setTimeout(()=>button.textContent=label,5000);return;}
  armed=0;button.textContent=label;
  try{await send('WB_CLEAR',{what:button.dataset.clear});say('已清空');}catch(error){say(error.message,'error');}
 });
}
refresh().catch(error=>say(error.message,'error'));
