// 工作台的存储结构与纯函数：不碰 DOM，不发网络请求。
export const WB=Object.freeze({
 SETTINGS:'dsWbSettingsV1',
 GROK_KEY:'dsWbGrokKeyV1',
 POSTS:'dsWbPostsV1',
 NEWS:'dsWbNewsV1',
 TOPICS:'dsWbTopicsV1',
 DRAFTS:'dsWbDraftsV1',
 PROFILES:'dsWbProfilesV1'
});
export const LIMITS=Object.freeze({posts:600,news:400,topics:150,drafts:300,replies:40});
export const METRIC_KEYS=Object.freeze(['replies','reposts','likes','bookmarks','views']);

export const DEFAULT_KEYWORDS=Object.freeze(['AI','AGI','GPT','ChatGPT','Claude','Gemini','Grok','LLM','OpenAI','Anthropic','DeepSeek','Qwen','Kimi','MiniMax','Llama','Mistral','Cursor','Codex','Copilot','Agent','Agents','MCP','vibecoding','大模型','模型','智能体','人工智能','提示词','算力']);
export const DEFAULT_SOURCES=Object.freeze([
 {id:'hn',name:'Hacker News · AI 热帖',type:'hn',url:'https://hn.algolia.com/api/v1/search_by_date?query=AI&tags=story&numericFilters=points%3E50&hitsPerPage=40',enabled:true},
 {id:'qbitai',name:'量子位',type:'rss',url:'https://www.qbitai.com/feed',enabled:true},
 {id:'openai',name:'OpenAI 官方',type:'rss',url:'https://openai.com/news/rss.xml',enabled:true},
 {id:'techcrunch',name:'TechCrunch AI',type:'rss',url:'https://techcrunch.com/category/artificial-intelligence/feed/',enabled:true}
]);

// 按长度截断但不把 emoji 这类代理对切成两半。
export const cut=(value,max)=>{const text=String(value??'');return text.length<=max?text:text.slice(0,/[\ud800-\udbff]/.test(text[max-1])?max-1:max);};
export const clip=(value,max)=>typeof value==='string'?cut(value.replace(/\r\n?/g,'\n').trim(),max):'';
import {httpsUrl} from '../https-url.mjs';
export {httpsUrl};
export function parseStatusUrl(value){
 let url;try{url=new URL(String(value).trim());}catch{return null;}
 if(url.protocol!=='https:'||url.username||url.password||!/^(?:www\.|mobile\.)?(?:x|twitter)\.com$/.test(url.hostname))return null;
 const match=url.pathname.match(/^\/([A-Za-z0-9_]{1,15})\/status\/(\d{5,20})(?:\/.*)?$/);
 return match?{id:match[2],author:match[1],url:`https://x.com/${match[1]}/status/${match[2]}`}:null;
}
// X 帖子 ID 自带发帖时间，可用来识别编造的链接。
export function snowflakeTime(id){
 if(!/^\d{15,20}$/.test(id||''))return null;
 return Number(BigInt(id)>>22n)+1288834974657;
}
export function toCount(value){
 if(typeof value==='number')return Number.isFinite(value)&&value>=0?Math.round(value):null;
 if(typeof value!=='string')return null;
 const match=value.replace(/[,\s]/g,'').match(/^(\d+(?:\.\d+)?)(万|亿|[KkMmBb])?\+?$/);
 if(!match)return null;
 const unit={'万':1e4,'亿':1e8,k:1e3,m:1e6,b:1e9}[match[2]?.toLowerCase()]??1;
 return Math.round(Number(match[1])*unit);
}
const METRIC_WORDS=[
 ['replies',/回复|回覆|返信|repl(?:y|ies)/i],
 ['reposts',/转帖|轉發|转发|リポスト|reposts?|retweets?/i],
 ['likes',/喜欢|喜歡|点赞|いいね|likes?/i],
 ['bookmarks',/书签|書籤|ブックマーク|bookmarks?/i],
 ['views',/观看|觀看|查看|表示|views?/i]
];
// 解析帖子操作栏的无障碍标签，例如“84 回复、227 转帖、2750 喜欢、952487 次观看”。为 0 的项目 X 不会写出来。
export function parseMetricsLabel(label){
 const result=Object.fromEntries(METRIC_KEYS.map(key=>[key,null]));
 if(typeof label!=='string')return result;
 for(const match of label.matchAll(/(\d(?:[\d,.]*\d)?\s*(?:万|亿|[KMB](?![a-z]))?)\s*([^\d、，,]{1,24})/g)){
  const found=METRIC_WORDS.find(([,pattern])=>pattern.test(match[2]));
  if(found&&result[found[0]]===null)result[found[0]]=toCount(match[1]);
 }
 return result;
}

const escapeRegExp=text=>text.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
export function matchesKeywords(text,keywords=DEFAULT_KEYWORDS){
 const value=String(text||'');
 return keywords.some(word=>/^[\x20-\x7e]+$/.test(word)
  ?new RegExp('(?<![A-Za-z])'+escapeRegExp(word)+'(?![A-Za-z])','i').test(value)
  :value.includes(word));
}
export const engagement=post=>{
 const m=post?.metrics||{};
 return (m.likes||0)+2*(m.reposts||0)+3*(m.replies||0)+2*(m.bookmarks||0)+(m.views||0)/500;
};
export const postTime=post=>Date.parse(post?.postedAt||'')||snowflakeTime(post?.id)||Date.parse(post?.capturedAt||'')||0;

const list=(value,max,map)=>Array.isArray(value)?value.map(map).filter(Boolean).slice(0,max):null;
const integer=(value,fallback,min,max)=>Number.isFinite(Number(value))&&value!==''&&value!==null&&value!==undefined?Math.min(max,Math.max(min,Math.round(Number(value)))):fallback;
export const cleanHandle=value=>{const name=String(value||'').trim().replace(/^https:\/\/(?:x|twitter)\.com\//i,'').replace(/^@/,'').split(/[/?#]/)[0];return /^[A-Za-z0-9_]{1,15}$/.test(name)?name:null;};

export function normalizeSettings(raw){
 const value=raw&&typeof raw==='object'?raw:{};
 const sources=DEFAULT_SOURCES.map(source=>({...source,enabled:value.sources?.find?.(s=>s.id===source.id)?.enabled??source.enabled}));
 for(const item of Array.isArray(value.sources)?value.sources:[]){
  const url=httpsUrl(item?.url);
  if(url&&!sources.some(s=>s.id===item.id||s.url===url)&&/^custom_[a-z0-9]{1,20}$/.test(item.id||''))
   sources.push({id:item.id,name:clip(item.name,40)||new URL(url).hostname,type:'rss',url,enabled:item.enabled!==false});
 }
 return {
  captureEnabled:value.captureEnabled===true,
  benchmarks:[...new Set(list(value.benchmarks,30,cleanHandle)??['YxzRainy','j4kcdq'])],
  keywords:list(value.keywords,200,word=>clip(word,40)||null)??[...DEFAULT_KEYWORDS],
  minLikes:integer(value.minLikes,200,0,1e9),
  minViews:integer(value.minViews,20000,0,1e12),
  sinceHours:integer(value.sinceHours,48,1,720),
  autoNews:value.autoNews===true,
  newsIntervalHours:integer(value.newsIntervalHours,3,1,48),
  importEnabled:value.importEnabled!==false,
  model:/^[A-Za-z0-9._-]{1,60}$/.test(value.model||'')?value.model:'deepseek-flash',
  grokWebhookUrl:httpsUrl(value.grokWebhookUrl)||'',
  sources
 };
}

export const isBenchmark=(author,settings)=>settings.benchmarks.some(name=>name.toLowerCase()===String(author).toLowerCase());
export function qualifies(post,settings){
 if(isBenchmark(post.author,settings))return true;
 if(!matchesKeywords(post.text+'\n'+(post.quote||''),settings.keywords))return false;
 return (post.metrics.likes||0)>=settings.minLikes||(post.metrics.views||0)>=settings.minViews;
}

export function mergeReplies(old=[],incoming=[]){
 const seen=new Map();
 for(const reply of [...old,...incoming])seen.set(reply.id||reply.text,reply);
 return [...seen.values()].sort((a,b)=>(b.likes||0)-(a.likes||0)).slice(0,LIMITS.replies);
}
// 页面实读的数据永远优先于 Grok 转述的数据。
export function mergePost(old,incoming){
 if(!old)return incoming;
 const primary=incoming.verified||!old.verified?incoming:old,secondary=primary===incoming?old:incoming;
 const metrics=Object.fromEntries(METRIC_KEYS.map(key=>[key,primary.metrics?.[key]??secondary.metrics?.[key]??null]));
 const keepFull=primary.truncated&&secondary.verified&&!secondary.truncated&&secondary.text;
 return {...secondary,...primary,
  text:keepFull?secondary.text:primary.text||secondary.text,
  truncated:keepFull?false:!!primary.truncated,
  name:primary.name||secondary.name||'',
  whyHot:primary.whyHot||secondary.whyHot||'',
  quote:primary.quote||secondary.quote||'',
  postedAt:primary.postedAt||secondary.postedAt||'',
  verified:!!(old.verified||incoming.verified),
  source:old.verified||incoming.verified?'x':primary.source,
  starred:!!(old.starred||incoming.starred),
  metrics,
  replies:mergeReplies(old.replies,incoming.replies),
  capturedAt:old.capturedAt||incoming.capturedAt,
  updatedAt:incoming.updatedAt||old.updatedAt
 };
}
export function upsertPosts(existing,incoming){
 const map=new Map(existing.map(post=>[post.id,post]));let added=0;
 for(const post of incoming){if(!map.has(post.id))added++;map.set(post.id,mergePost(map.get(post.id),post));}
 let posts=[...map.values()];
 if(posts.length>LIMITS.posts){
  const rank=post=>(post.starred?1e15:0)+(Date.parse(post.updatedAt)||0);
  const keep=new Set(posts.slice().sort((a,b)=>rank(b)-rank(a)).slice(0,LIMITS.posts).map(post=>post.id));
  posts=posts.filter(post=>keep.has(post.id));
 }
 return {posts,added};
}

export function newsKey(item){
 try{
  const url=new URL(item.url);
  for(const key of [...url.searchParams.keys()])if(/^utm_|^ref$|^source$/i.test(key))url.searchParams.delete(key);
  url.hash='';return url.href.replace(/\/$/,'');
 }catch{return item.title;}
}
export function upsertNews(existing,incoming,now=Date.now()){
 const map=new Map(existing.map(item=>[newsKey(item),item]));let added=0;
 for(const item of incoming){
  const key=newsKey(item),old=map.get(key);
  if(!old){added++;map.set(key,item);}
  else map.set(key,{...old,...item,id:old.id,fetchedAt:old.fetchedAt,via:old.via==='grok'?item.via:old.via,summary:item.summary||old.summary});
 }
 const when=item=>Date.parse(item.publishedAt||item.fetchedAt)||0;
 const items=[...map.values()].filter(item=>now-when(item)<21*864e5).sort((a,b)=>when(b)-when(a)).slice(0,LIMITS.news);
 return {items,added};
}
export const makeId=(prefix,now=Date.now())=>prefix+'_'+now.toString(36)+'_'+Array.from(crypto.getRandomValues(new Uint8Array(4)),b=>b.toString(16).padStart(2,'0')).join('');
export function hashText(text){let h=2166136261;for(const c of String(text)){h^=c.codePointAt(0);h=Math.imul(h,16777619)>>>0;}return h.toString(36);}
