// Manual X search is deliberately separate from automation and its keyword lists.
import '../search-filters.js';
import {$} from './ui.js';
const F=globalThis.DengshenSearchFilters, KEY='dsSearchPresetV1';
const filters=['minLikes','minReposts','minReplies','minBookmarks','media','lang','sort','noImages','noVideos','noReplies'];
const form=$('x-filter');
const control=key=>form.elements.namedItem(key);
const picks=attr=>form.querySelectorAll('[data-'+attr+']');
const status=(message='',error=false)=>{
 $('xf-status').textContent=message;
 $('xf-status').dataset.error=String(error);
};
let days='',preset=null,busy=false;
function render(){
 $('xf-bookmarks-note').hidden=!(Number(control('minBookmarks').value)>0);
 for(const b of picks('days'))b.setAttribute('aria-pressed',String(b.dataset.days===days));
 $('xf-dates').hidden=days!=='custom';
 form.querySelector('[data-days=custom]').setAttribute('aria-expanded',String(days==='custom'));
 $('xf-apply').hidden=$('xf-remove').hidden=!preset;
 $('xf-save').textContent=preset?'更新常用':'存为常用';
}
function populate(fields){
 for(const key of [...filters,'since','until']){
  const input=control(key);
  if(input.type==='checkbox')input.checked=fields[key]===true;
  else input.value=fields[key]||(key==='sort'?'top':'');
 }
 days=fields.days||(fields.since||fields.until?'custom':'');
 render();
}
function values(){
 const data={days};
 for(const key of filters){
  const input=control(key);
  data[key]=input.type==='checkbox'?input.checked:input.value.trim();
 }
 if(days==='custom'){
  data.since=control('since').value;data.until=control('until').value;
  if(!data.since&&!data.until)throw Error('请选择日期，或将发布时间改为不限');
 }
 return data;
}
function query(data,filtersOnly=false){
 const result={...data};
 if(!filtersOnly){
  result.keywords=control('keywords').value;
  result.from=control('from').value;
 }
 if(['1','7','30'].includes(data.days)){
  // Store relative presets, not stale dates. X since: includes the UTC start day.
  result.since=new Date(Date.now()-(Number(data.days)-1)*86400000).toISOString().slice(0,10);
 }
 return result;
}
export function init(){
 const seed=globalThis.dsInitialSearch||{};delete globalThis.dsInitialSearch;
 const initial=F.parse(seed.query||'');
 control('keywords').value=initial.keywords;
 control('from').value=initial.from;
 if(seed.minBookmarks){
  initial.minBookmarks=seed.minBookmarks;
  if(seed.query==='min_faves:0')initial.minLikes='';
 }
 // An exclusions-only URL carries a neutral positive anchor, not a saved minimum.
 if(/^min_faves:0(?: -filter:(?:images|videos|replies))+$/.test(seed.query))initial.minLikes='';
 populate({...initial,sort:seed.sort});
 for(const b of picks('days'))b.onclick=()=>{days=b.dataset.days;status();render();};
 form.oninput=e=>{
  const key=e.target.name;
  if(['media','noImages','noVideos'].includes(key)){
   const media=control('media'),images=control('noImages'),videos=control('noVideos');
   // Last explicit choice wins. Links and the other medium stay independent.
   if(F.mediaConflict(media.value,images.checked,videos.checked)){
    if(key==='media'){
     if(media.value!=='videos')images.checked=false;
     if(media.value!=='images')videos.checked=false;
    }else media.value='';
   }
  }
  status();render();
 };
 $('xf-reset').onclick=()=>{
  control('from').value='';populate({});status();
 };
 // Never store a search term, account, author, result or raw X URL.
 const local=chrome.storage.local;
 const ready=local.get(KEY).then(r=>{
  if(r[KEY]&&typeof r[KEY]==='object'){preset=r[KEY];render();}
 }).catch(()=>status('未能读取常用筛选',true));
 $('xf-apply').onclick=()=>{if(preset){populate(preset);status('已套用常用筛选');}};
 $('xf-save').onclick=async()=>{
  try{
   const data=values();
   // Validate only the reusable conditions, not a particular search.
   F.build(query(data,true));
   await ready;await local.set({[KEY]:data});preset=data;
   render();status('已保存，不含关键词和作者');
  }catch(e){status(e.message||'保存失败',true);}
 };
 $('xf-remove').onclick=async()=>{
  try{await local.remove(KEY);preset=null;render();status('已移除常用筛选');}
  catch{status('未能移除常用筛选',true);}
 };
 form.onsubmit=async e=>{
  e.preventDefault();
  if(!e.isTrusted||busy||form.closest('.page').hidden)return;
  const open=$('xf-go');
  try{
   const data=values(),url=F.url(query(data),data.sort);
   if(new URL(url).searchParams.get('q').length>512)throw Error('搜索式过长，请缩短关键词');
   busy=open.disabled=true;
   await chrome.tabs.create({url,active:true});
   status('已在新标签页打开');
  }catch(err){status(err.message||'无法打开搜索结果',true);}
  finally{busy=open.disabled=false;}
 };
}
export function show(){
 requestAnimationFrame(()=>{
  if(!form.closest('.page').hidden)control('keywords').focus({preventScroll:true});
 });
}
