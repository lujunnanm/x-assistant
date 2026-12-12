// Pure selection logic for the deletion page. It only decides what to show and
// pre-check; deletion still goes through the confirmed plan and engine.
import {classifyFriendship} from './deletion-topic.mjs';

const TAGS=new Set('蓝v交友 蓝v浇友 蓝v浇朋友 蓝v交友浇友串门互关 认识新朋友 交朋友 有关必回 关注必回 蓝v互关 蓝v扩列 蓝友互关 真诚交友 诚信交友 交个朋友 浇朋友 浇个朋友 浇友 互浇 互关 互粉 长期互粉 诚信互关 交友 真诚互粉 交友扩列 相互フォロー 友達募集 followforfollow followback makefriends lookingformutuals'.split(' '));
const tagHit=text=>Array.from(text.normalize('NFKC').toLowerCase().matchAll(/[#＃]([\p{L}\p{N}_]+)/gu),x=>x[1]).some(x=>TAGS.has(x));

// 'match' = clearly asks for friends/mutuals, 'tag' = only a friendship hashtag,
// 'review' = mentions it but may be commentary, 'other' = unrelated.
export function friendship(text){
 const c=classifyFriendship(text);
 return c==='match'?'match':tagHit(text)?'tag':c;
}

export const parseWords=value=>[...new Set(String(value||'').normalize('NFKC').toLowerCase().split(/[\s,，、;；]+/u).map(s=>s.trim()).filter(Boolean))];

export function duplicateKey(text,loose=false){
 let v=String(text||'').normalize('NFKC').toLowerCase();
 if(loose)v=v.replace(/https?:\/\/\S+/gu,' ').replace(/\b[a-z0-9.-]+\.[a-z]{2,}\/\S*/gu,' ').replace(/[#＃][\p{L}\p{N}_]+/gu,' ')
  .replace(/[\p{Extended_Pictographic}\u{1F3FB}-\u{1F3FF}️‍]/gu,'');
 return v.replace(/\s+/gu,' ').trim();
}

const older=(a,b)=>BigInt(a.id)<BigInt(b.id)?-1:BigInt(a.id)>BigInt(b.id)?1:0;
// Groups of 2+ identical originals. The kept post is never offered for deletion by the duplicate filter.
export function duplicateGroups(rows,{loose=false,keep='oldest'}={}){
 const groups=new Map();
 for(const row of rows){const key=duplicateKey(row.text,loose);if(!key)continue;if(!groups.has(key))groups.set(key,[]);groups.get(key).push(row);}
 const info=new Map();
 for(const list of groups.values()){
  if(list.length<2)continue;
  list.sort(older);
  const keeper=keep==='newest'?list[list.length-1]:keep==='views'?
   list.reduce((best,r)=>(r.views??-1)>(best.views??-1)?r:best,list[0]):list[0];
  for(const r of list)info.set(r.id,{size:list.length,keeper:r.id===keeper.id,keeperId:keeper.id});
 }
 return info;
}

export function applyFilters(rows,f){
 const include=parseWords(f.include),exclude=parseWords(f.exclude);
 const max=f.maxViews===''||f.maxViews==null?null:Number(f.maxViews);
 const dups=duplicateGroups(rows,{loose:!!f.loose,keep:f.keep||'oldest'});
 const out=[];
 for(const row of rows){
  const text=String(row.text||'').normalize('NFKC').toLowerCase();
  if(include.length&&!include.some(w=>text.includes(w)))continue;
  if(exclude.some(w=>text.includes(w)))continue;
  if(max!==null&&!(Number.isFinite(row.views)&&row.views<=max))continue;
  const kind=friendship(row.text);
  if(f.friend&&!['match','tag'].includes(kind))continue;
  const dup=dups.get(row.id)||null;
  if(f.duplicates&&(!dup||dup.keeper))continue;
  out.push({row,kind,dup});
 }
 return {items:out.sort((a,b)=>older(b.row,a.row)),dups};
}

export const postedAt=id=>{try{return new Date(Number(BigInt(id)>>22n)+1288834974657);}catch{return null;}};
