// 发帖文案库：查看、编辑、启停、优先、批量导入导出。所有写入都经后台串行处理并核对版本号。
import {$,h,send,note,action,confirmChange,onLocalChange,download} from './ui.js';
import {isWorkbenchRow,originLabel} from '../workbench/origin.mjs';
import {splitPostingPaste,parsePostingPackage,classifyPostingImport,cleanPostingPublishText,postingImages,orderPostingCopies,
 postingAssetInfo,postingMediaType,postingMediaIssue,postingLibraryUsage,postingExportParts,POSTING_PACKAGE_MAX_BYTES} from '../posting-copy.mjs';
import {postingAssetDataUrl,preparePostingAssets,readPostingAsset} from '../posting-assets.mjs';

const COPIES_KEY='xAssistantPostingCopiesV1';
// 一次只渲染一页，库里有几千条时打开和搜索也不卡。
const PAGE=50;
let copies=null,shownKey=null,limit=PAGE,importPreview=null,exportRevision=null,searchTimer=null;
const openCopies=new Set(),drafts=new Map(),views=new Map(),previewUrls=new Map();

const visible=()=>!$('library').closest('[data-page]').hidden;
function releasePreviews(container){
 for(const [node,url] of previewUrls)if(container.contains(node)){URL.revokeObjectURL(url);previewUrls.delete(node);}
}
const button=(text,onclick,tone='secondary')=>h('button',{type:'button',class:tone,onclick},text);
const imageSource=image=>image?.startsWith('data:')?image:chrome.runtime.getURL(image);

// 查重：忽略空白与换行差异后正文完全相同的算一组。只做筛选显示，不改任何文案。
const textKey=row=>typeof row.text==='string'?row.text.normalize('NFC').replace(/\s+/gu,' ').trim():'';
function repeatedTexts(rows){
 const counts=new Map();
 for(const row of rows){const key=textKey(row);if(key)counts.set(key,(counts.get(key)||0)+1);}
 return new Map([...counts].filter(([,count])=>count>1));
}
function filterCopies(rows){
 const query=$('library-search').value.trim().toLowerCase(),origin=$('library-origin').value,status=$('library-status').value;
 const repeated=status==='duplicate'?repeatedTexts(rows):null;
 const matches=rows.filter(row=>(!origin||isWorkbenchRow(row)===(origin==='workbench'))
  &&(!status||(repeated?repeated.has(textKey(row)):status==='enabled'?row.enabled:status==='disabled'?!row.enabled:row.priority===true))
  &&(!query||[row.text,row.id,row.newsId,...row.sourceUrls||[]].join(' ').toLowerCase().includes(query)));
 return matches;
}
// 查重视图里把同一组排在一起。
function arrange(rows){
 const ordered=orderPostingCopies(rows);
 if($('library-status').value!=='duplicate')return ordered;
 const first=new Map();ordered.forEach((row,index)=>{if(!first.has(textKey(row)))first.set(textKey(row),index);});
 return [...ordered].sort((a,b)=>first.get(textKey(a))-first.get(textKey(b)));
}
function filterNote(filtered,rows){
 if($('library-status').value!=='duplicate')return '匹配 '+filtered.length+' / '+rows.length+' 条';
 const groups=new Set(filtered.map(textKey)).size;
 return filtered.length?`正文重复 ${groups} 组，共 ${filtered.length} 条。每组排在一起，请自行决定停用或删除哪条。`:'没有正文重复的文案。';
}
const filtering=()=>!!($('library-search').value.trim()||$('library-origin').value||$('library-status').value);

function appendImages(box,row){
 for(const [i,value] of postingImages(row).entries()){
  const video=postingMediaType(value)==='video/mp4';
  const media=video?h('video',{class:'copy-image',preload:'metadata',playsInline:true,controls:true,'aria-label':'文案 '+row.id+' 的视频 '+(i+1)})
   :h('img',{class:'copy-image',loading:'lazy',alt:'文案 '+row.id+' 的配图 '+(i+1)});
  box.append(media);
  if(!postingAssetInfo(value))media.src=imageSource(value);
  else void readPostingAsset(value).then(blob=>{
   if(!media.isConnected)return;
   const url=URL.createObjectURL(blob);previewUrls.set(media,url);media.src=url;
  }).catch(error=>{if(media.isConnected)media.replaceWith(h('small',{},error.message));});
 }
}

function details(box,row){
 appendImages(box,row);
 const issue=postingMediaIssue(row);
 if(issue)box.append(h('p',{class:'hint'},issue.message));
 const ids=['ID：'+row.id,row.newsId&&'新闻 '+row.newsId,row.variantId&&'文案版本 '+row.variantId,row.imageAssetId&&'配图资产 '+row.imageAssetId].filter(Boolean);
 box.append(h('small',{},ids.join(' · ')));
 if(row.sourceUrls?.length)box.append(h('div',{class:'copy-sources'},row.sourceUrls.map((url,i)=>h('a',{href:url,target:'_blank',rel:'noopener noreferrer'},'来源 '+(i+1)))));
}

async function applyOp(op,expectedRevision=copies?.revision){
 if(!copies)throw Error('发帖文案库尚未加载');
 try{const updated=await send('POST_COPIES_OP',{op:{...op,expectedRevision}});render(updated);return updated;}
 catch(error){if(/已变化|其他窗口/.test(error.message))await refresh();throw error;}
}
const upsert=(row,patch)=>applyOp({action:'upsert',id:row.id,expected:row,row:{...row,...patch}});

function editForm(row,removed,view,remount){
 const draft=drafts.get(row.id);
 const input=h('textarea',{rows:6,maxLength:10000,required:!postingImages(row).length,value:draft.text,data:{copyEditor:row.id},
  oninput:()=>{draft.text=input.value;}});
 const error=h('p',{id:'copy-error-'+row.id,class:'copy-inline-error',role:'status'},draft.error||'');
 input.setAttribute('aria-describedby',error.id);
 const cancel=button('取消',()=>{
  drafts.delete(row.id);
  if(removed){openCopies.delete(row.id);redraw();$('library-search').focus();}
  else{remount();view.edit?.focus();}
 });
 const save=h('button',{type:'submit',class:'copy-save',disabled:removed},'保存修改');
 const form=h('form',{class:'copy-inline-form'},h('label',{},'编辑原文',input),
  removed?h('p',{class:'hint'},'这条已从文案库移除。可复制草稿，不能覆盖或恢复已移除的条目。'):null,
  h('div',{class:'bar'},save,cancel,h('span',{class:'hint'},'⌘/Ctrl + Enter 保存，Esc 取消')),error);
 input.onkeydown=e=>{
  if(e.key==='Enter'&&(e.metaKey||e.ctrlKey)){e.preventDefault();form.requestSubmit(save);}
  else if(e.key==='Escape'){e.preventDefault();cancel.click();}
 };
 form.onsubmit=action(async()=>{
  draft.text=input.value;
  try{
   const current=copies.rows.find(item=>item.id===row.id);
   if(!current)throw Error('原文案已移除；没有保存，草稿仍保留');
   if(current.text!==draft.original.text)throw Error('正文已在其他窗口改变，没有覆盖；可复制当前草稿后取消编辑');
   await upsert(current,{text:draft.text});
  }catch(e){
   draft.error=e.message;
   const node=views.get(row.id)?.error;if(node)node.textContent=draft.error;
   return;
  }
  drafts.delete(row.id);redraw();
  (views.get(row.id)?.edit||$('library-search')).focus({preventScroll:true});
  note('文案已保存；启停、优先和附件不变');
 });
 view.input=input;view.error=error;
 return form;
}

function renderRow(row,removed=false){
 const view={};views.set(row.id,view);
 const body=h('div',{class:'copy-body',id:'copy-body-'+row.id});
 const images=postingImages(row);
 const meta=[removed?'已移除 · 草稿仍在':row.enabled?'启用':'停用',row.priority?'优先':null,images.length?images.length+' 个附件':null,postingMediaIssue(row)?'暂不可自动发布':null].filter(Boolean).join(' · ');
 const origin=h('span',{class:'copy-origin',data:{origin:isWorkbenchRow(row)?'workbench':'library'}},originLabel(row));
 const toggle=h('button',{type:'button',class:'copy-toggle','aria-controls':body.id,onclick:()=>{setOpen(!openCopies.has(row.id));updateCollapse();}},
  h('span',{class:'copy-disclosure','aria-hidden':'true'}),
  h('span',{class:'copy-summary'},h('span',{class:'copy-headline'},row.text.split('\n').find(line=>line.trim())?.trim()||'仅附件文案'),h('span',{class:'copy-meta'},origin,meta)));
 // 启停和优先放在行首，不用展开就能操作。
 const quick=h('div',{class:'copy-quick'},
  button(row.enabled?'停用':'启用',action(async()=>{
   await upsert(row,{enabled:!row.enabled});note(row.enabled?'文案已停用':'文案已启用');
  })),
  view.priority=button(row.priority?'取消优先':'优先发布',action(async()=>{
   await upsert(row,{priority:!row.priority});
   views.get(row.id)?.priority.focus({preventScroll:true});
   note(!row.priority?(row.enabled?'已设为优先，下一次选稿时生效':'已设为优先；启用后才参与发布'):'已恢复普通发布顺序');
  })));
 view.priority.classList.add('copy-priority');view.priority.dataset.active=String(row.priority===true);
 view.priority.title='只调整下次选稿顺序，不会立即发送';
 quick.hidden=removed;
 const box=h('article',{class:'row',data:{status:removed?'removed':row.enabled?'enabled':'disabled',copyId:row.id}},
  h('div',{class:'copy-head'},toggle,quick),body);

 function setOpen(open){
  if(open)openCopies.add(row.id);else openCopies.delete(row.id);
  body.hidden=!open;toggle.setAttribute('aria-expanded',String(open));
  if(open)mount();else{releasePreviews(body);body.replaceChildren();view.input=null;}
 }
 function mount(){
  releasePreviews(body);body.replaceChildren();view.input=null;view.error=null;
  const editing=drafts.has(row.id);
  const content=h('div',{class:'copy-content'},editing?editForm(row,removed,view,mount):h('p',{},row.text));
  details(content,row);body.append(content);
  if(editing||removed)return;
  view.edit=button('编辑',()=>{drafts.set(row.id,{original:row,text:row.text});mount();view.input.focus();});
  const bar=h('div',{class:'bar copy-actions'},view.edit);
  if(images.length&&row.text.trim())bar.append(button('移除配图',action(async()=>{
   const next={...row,text:cleanPostingPublishText(row.text,row.sourceUrls)};delete next.image;delete next.images;delete next.imageAssetId;
   await applyOp({action:'upsert',id:row.id,expected:row,row:next});note('配图、配图说明和来源链接已移除，启停状态不变');
  })));
  bar.append(button('删除',action(async()=>{
   if(await confirmChange('将删除这条文案。取消不会更改文案库。','删除文案')){await applyOp({action:'delete',id:row.id,expected:row});note('文案已删除');}
  }),'danger'));
  body.append(bar);
 }
 setOpen(openCopies.has(row.id));
 return box;
}

const updateCollapse=()=>{$('library-collapse').disabled=![...views.keys()].some(id=>openCopies.has(id));};

function summarize(rows){
 const enabled=rows.filter(row=>row.enabled).length,priority=rows.filter(row=>row.enabled&&row.priority).length;
 const made=rows.filter(isWorkbenchRow).length,mb=postingLibraryUsage(rows)/1024**2;
 $('count').textContent=rows.length+' 条';
 $('library-summary').textContent='启用 '+enabled+' · 优先 '+priority+' · 停用 '+(rows.length-enabled)+(made?' · 工作台做的 '+made:'')+' · 已用 '+mb.toFixed(mb<10?2:1)+' MB / 1 GB';
}

function render(next){
 if(copies&&next.revision<copies.revision)return;
 if(importPreview&&next.revision!==importPreview.revision)invalidateImport('文案库已更新，请重新预览后导入。');
 if(next.revision!==exportRevision){$('export-part').hidden=true;$('export-part').replaceChildren();exportRevision=null;}
 copies=next;
 if(!visible())return;
 const filtered=arrange(filterCopies(next.rows)),searching=filtering();
 const ids=new Set(next.rows.map(row=>row.id)),orphans=[...drafts.values()].filter(d=>!ids.has(d.original.id));
 for(const id of openCopies)if(!ids.has(id)&&!drafts.has(id))openCopies.delete(id);
 // 正在编辑的条目即使排到后面也要保留在页面上。
 const page=filtered.slice(0,limit),beyond=filtered.slice(limit).filter(row=>drafts.has(row.id));
 const key=JSON.stringify([next.revision,filtered.length,page.map(row=>row.id),beyond.map(row=>row.id),orphans.map(d=>d.original.id)]);
 if(key===shownKey)return;shownKey=key;
 summarize(next.rows);
 $('library-filter-count').textContent=searching?filterNote(filtered,next.rows):'';
 $('rows').dataset.empty=searching?'没有匹配的文案。':'暂无文案，点击「添加文案」开始。';
 const rest=filtered.length-page.length-beyond.length;
 $('library-more').hidden=rest<=0;$('library-more').textContent='再显示 '+Math.min(PAGE,rest)+' 条（还有 '+rest+' 条）';
 const active=document.activeElement,inputId=active?.dataset?.copyEditor,start=active?.selectionStart,end=active?.selectionEnd;
 views.clear();releasePreviews($('rows'));
 $('rows').replaceChildren(...[...page,...beyond].map(row=>renderRow(row)),...orphans.map(d=>renderRow(d.original,true)));
 updateCollapse();
 const input=views.get(inputId)?.input;
 if(input){input.focus({preventScroll:true});if(Number.isInteger(start))input.setSelectionRange(start,end);}
}
function redraw(){shownKey=null;if(copies)render(copies);}
async function refresh(){render(await send('POST_COPIES_GET'));}

function closeEditor(){
 $('editor').reset();$('editor-details').hidden=true;$('library-add').setAttribute('aria-expanded','false');$('library-add').focus();
}
function bindEditor(){
 $('library-add').onclick=()=>{$('editor-details').hidden=false;$('library-add').setAttribute('aria-expanded','true');$('text').focus();};
 $('cancel').onclick=closeEditor;
 $('text').onkeydown=e=>{
  if(e.key==='Enter'&&(e.metaKey||e.ctrlKey)){e.preventDefault();$('editor').requestSubmit();}
  else if(e.key==='Escape'){e.preventDefault();closeEditor();}
 };
 $('editor').onsubmit=action(async()=>{
  const id='copy_'+crypto.randomUUID();
  const row={id,text:$('text').value,enabled:true,priority:$('new-copy-priority').checked===true};
  await applyOp({action:'upsert',id,expected:null,row});closeEditor();note(row.priority?'文案已保存、启用并设为优先':'文案已保存并启用');
 });
 $('bulk-add').onclick=action(async()=>{
  const texts=splitPostingPaste($('bulk-text').value,$('bulk-mode').value);
  if(!texts.length)throw Error('请先粘贴文案');if(!copies)throw Error('发帖文案库尚未加载');
  if(copies.rows.length+texts.length>5000)throw Error('发帖文案库最多 5000 条');
  const revision=copies.revision,rows=[...copies.rows,...texts.map(text=>({id:'copy_'+crypto.randomUUID(),text,enabled:true}))];
  await applyOp({action:'replace',rows},revision);$('bulk-text').value='';note('已添加并启用 '+texts.length+' 条文案');
 });
 $('clear').onclick=action(async()=>{
  if(!copies)throw Error('发帖文案库尚未加载');if(!copies.rows.length){note('发帖文案库已经是空的');return;}
  const original=copies;
  if(!await confirmChange('将清空当前 '+original.rows.length+' 条发帖文案。此操作不影响互动或回帖。请先导出 JSON 留底。','清空文案库'))return;
  await applyOp({action:'clear'},original.revision);closeEditor();note('发帖文案库已清空');
 });
}

function invalidateImport(message='导入内容已变化，请重新检查并预览。'){
 importPreview=null;$('import-apply').disabled=true;releasePreviews($('import-rows'));$('import-rows').replaceChildren();$('import-summary').textContent=message;
}
async function validateImportImages(rows){
 for(const image of new Set(rows.flatMap(postingImages))){
  if(image.startsWith('data:video/mp4;')){
   await new Promise((resolve,reject)=>{
    const video=document.createElement('video');video.preload='metadata';
    const finish=valid=>{clearTimeout(timer);video.onloadedmetadata=video.onerror=null;video.removeAttribute('src');valid?resolve():reject(Error('导入动图无法解码，文案库未更改'));};
    const timer=setTimeout(()=>finish(false),5000);
    video.onloadedmetadata=()=>finish(video.videoWidth>0&&video.videoHeight>0&&video.duration>0&&Number.isFinite(video.duration));
    video.onerror=()=>finish(false);video.src=image;
   });
   continue;
  }
  const response=await fetch(imageSource(image));if(!response.ok)throw Error('导入配图不可读取，文案库未更改');
  const bitmap=await createImageBitmap(await response.blob());const valid=bitmap.width>0&&bitmap.height>0;bitmap.close();
  if(!valid)throw Error('导入配图无法解码，文案库未更改');
 }
}
async function previewImport(){
 invalidateImport();if(!copies)throw Error('发帖文案库尚未加载');
 const input=$('import-text').value;if(!input.trim())throw Error('请先选择 JSON 文件或粘贴文案包');
 const revision=copies.revision,rows=parsePostingPackage(input),prepared=await preparePostingAssets(rows);
 const summary=classifyPostingImport(copies.rows,input,value=>prepared.get(value)?.ref||value);
 await validateImportImages(rows);
 if($('import-text').value!==input||copies.revision!==revision)throw Error('导入内容或文案库已变化，请重新预览');
 importPreview={...summary,rows,revision,source:input};
 $('import-summary').textContent='新增 '+summary.added+' 条 · 重复 '+summary.duplicate+' 条 · 冲突 '+summary.conflicts.length+' 条。'+(summary.conflicts.length?'同 ID 内容不同，已阻止导入。':'新增文案默认启用；已发布及结果未知的文案仍停用。');
 $('import-apply').disabled=!!summary.conflicts.length||!summary.added;
 $('import-rows').replaceChildren(...rows.slice(0,30).map(row=>{
  const box=h('div',{class:'import-row'},h('p',{},(summary.conflicts.includes(row.id)?'冲突':'导入项')+' · '+row.id+' · '+(row.enabled?'启用':'停用')+(row.priority?' · 优先':'')+'\n'+row.text));
  appendImages(box,row);return box;}));
 if(rows.length>30)$('import-rows').append(h('p',{},'预览前 30 条；本次共 '+rows.length+' 条，全部都会校验。'));
}
function bindImportExport(){
 $('import-preview').onclick=action(previewImport);
 $('import-text').oninput=()=>invalidateImport();
 $('import-file').onchange=action(async()=>{
  invalidateImport();const file=$('import-file').files?.[0];if(!file)return;
  if(file.size>POSTING_PACKAGE_MAX_BYTES)throw Error('单个 JSON 文件超过 33 MB，请按分卷导入');
  $('import-text').value=await file.text();await previewImport();
 });
 $('import-apply').onclick=action(async()=>{
  const preview=importPreview;if(!preview||preview.conflicts.length||!preview.added)throw Error('请先检查并预览无冲突的文案包');
  if(copies?.revision!==preview.revision){invalidateImport('文案库已更新，请重新预览。');throw Error('文案库已变化，请重新预览');}
  // Commit the original package, not normalized preview rows: terminal legacy
  // status must still be available when the backend applies creation defaults.
  await applyOp({action:'merge',rows:preview.source},preview.revision);invalidateImport('导入完成。');$('import-text').value='';$('import-file').value='';
  note('已合并导入 '+preview.added+' 条文案，跳过 '+preview.duplicate+' 条重复');
 });
 $('export').onclick=action(exportCopies);
}

async function portable(rows){
 const convert=async value=>{
  if(postingAssetInfo(value))return postingAssetDataUrl(value);
  if(value.startsWith('data:'))return value;
  const response=await fetch(chrome.runtime.getURL(value));if(!response.ok)throw Error('无法导出配图：'+value);
  const blob=await response.blob();if(!['image/png','image/jpeg','image/webp'].includes(blob.type)||blob.size>5*1024*1024||!blob.size)throw Error('配图文件无效：'+value);
  return new Promise((resolve,reject)=>{const reader=new FileReader();reader.onload=()=>resolve(reader.result);reader.onerror=()=>reject(Error('配图读取失败'));reader.readAsDataURL(blob);});
 };
 return Promise.all(rows.map(async row=>row.images?{...row,images:await Promise.all(row.images.map(convert))}:row.image?{...row,image:await convert(row.image)}:{...row}));
}
async function exportCopies(){
 if(!copies)throw Error('发帖文案库尚未加载');
 const parts=postingExportParts(copies.rows),picker=$('export-part');
 if(parts.length>1&&exportRevision!==copies.revision){
  exportRevision=copies.revision;
  picker.replaceChildren(...parts.map((rows,i)=>new Option('第 '+(i+1)+' / '+parts.length+' 卷（'+rows.length+' 条）',String(i))));
  picker.hidden=false;picker.focus();note('已分为 '+parts.length+' 卷。请选择分卷并点击「导出 JSON」，可依次导出并分别导回。');return;
 }
 const number=parts.length>1?Number(picker.value):0,rows=await portable(parts[number]);
 const blob=new Blob([JSON.stringify({schema:'sacred-plan-content-package',version:1,createdAt:new Date().toISOString(),rows})],{type:'application/json'});
 if(blob.size>POSTING_PACKAGE_MAX_BYTES)throw Error('导出分卷超过 33 MB，未生成文件');
 download('sacred-plan-posting-copies'+(parts.length>1?'-'+(number+1)+'-of-'+parts.length:'')+'.json',blob);
 if(number+1<parts.length)picker.selectedIndex=number+1;
 note(parts.length>1?'已导出第 '+(number+1)+' / '+parts.length+' 卷（不含 API 密钥）':'已导出文案库（不含 API 密钥）');
}

export function init(){
 bindEditor();bindImportExport();
 const reset=()=>{limit=PAGE;redraw();};
 $('library-search').oninput=()=>{clearTimeout(searchTimer);searchTimer=setTimeout(reset,150);};
 $('library-origin').onchange=reset;$('library-status').onchange=reset;
 $('library-more').onclick=()=>{limit+=PAGE;redraw();};
 $('library-collapse').onclick=()=>{openCopies.clear();redraw();};
 $('library-dedupe').onclick=()=>{$('library-search').value='';$('library-origin').value='';$('library-status').value='duplicate';reset();$('library-filter-count').scrollIntoView({block:'nearest'});};
 window.addEventListener('pagehide',()=>releasePreviews(document));
 onLocalChange([COPIES_KEY],changes=>{
  if(changes[COPIES_KEY].newValue)render(changes[COPIES_KEY].newValue);
  else refresh().catch(e=>note(e.message,'error'));
 });
}
export function show(){
 if(copies)redraw();else refresh().catch(e=>note(e.message,'error'));
}
