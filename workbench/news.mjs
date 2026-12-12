// 资讯抓取与解析。后台 service worker 里没有 DOMParser，所以 RSS/Atom 用轻量解析。
import {clip,cut,httpsUrl,matchesKeywords,upsertNews,hashText,DEFAULT_KEYWORDS} from './store.mjs';

const ENTITIES={amp:'&',lt:'<',gt:'>',quot:'"',apos:"'",nbsp:' ',hellip:'…',mdash:'—',ndash:'–',rsquo:'’',lsquo:'‘',rdquo:'”',ldquo:'“'};
const decode=text=>text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi,(all,code)=>{
 if(code[0]!=='#')return ENTITIES[code.toLowerCase()]??all;
 const point=code[1]==='x'||code[1]==='X'?parseInt(code.slice(2),16):Number(code.slice(1));
 return point>0&&point<=0x10ffff?String.fromCodePoint(point):all;
});
const plain=raw=>decode(decode(String(raw||'').replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g,'$1')).replace(/<[^>]*>/g,' ')).replace(/\s+/g,' ').trim();
const tag=(block,name)=>block.match(new RegExp('<'+name+'(?:\\s[^>]*)?>([\\s\\S]*?)</'+name+'>','i'))?.[1]??'';
const isoDate=value=>{const time=Date.parse(String(value||'').trim());return Number.isFinite(time)?new Date(time).toISOString():'';};

export function parseFeed(xml,source,fetchedAt){
 const items=[];
 for(const match of String(xml).matchAll(/<(item|entry)(?:\s[^>]*)?>([\s\S]*?)<\/\1>/g)){
  const block=match[2];
  const atom=[...block.matchAll(/<link\s([^>]*?)\/?>/g)].map(m=>m[1]).find(attrs=>!/rel=["'](?!alternate)/.test(attrs))?.match(/href=["']([^"']+)["']/)?.[1];
  const url=httpsUrl(plain(tag(block,'link'))||decode(atom||''));
  const title=cut(plain(tag(block,'title')),300);
  if(!url||!title)continue;
  items.push({id:'n_'+hashText(url),title,url,source:source.name,sourceId:source.id,via:'rss',
   publishedAt:isoDate(plain(tag(block,'pubDate')||tag(block,'published')||tag(block,'updated')||tag(block,'dc:date'))),
   summary:clip(plain(tag(block,'description')||tag(block,'summary')),400),fetchedAt});
 }
 return items;
}
export function parseHN(data,source,fetchedAt,keywords=DEFAULT_KEYWORDS){
 if(!Array.isArray(data?.hits))throw Error('返回格式不对');
 return data.hits.flatMap(hit=>{
  const discussion=/^\d+$/.test(hit?.objectID||'')?'https://news.ycombinator.com/item?id='+hit.objectID:null;
  const url=httpsUrl(hit?.url)||discussion,title=clip(hit?.title,300);
  if(!url||!title||!matchesKeywords(title,keywords))return [];
  return [{id:'n_'+hashText(url),title,url,discussion,source:source.name,sourceId:source.id,via:'hn',
   points:Number(hit.points)||0,comments:Number(hit.num_comments)||0,publishedAt:isoDate(hit.created_at),summary:'',fetchedAt}];
 });
}
export async function fetchSource(source,{fetcher=fetch,now=Date.now(),timeoutMs=20000}={}){
 const response=await fetcher(source.url,{credentials:'omit',cache:'no-store',signal:AbortSignal.timeout(timeoutMs)});
 if(!response.ok)throw Error('HTTP '+response.status);
 const text=await response.text();
 if(text.length>8e6)throw Error('内容过大');
 const fetchedAt=new Date(now).toISOString();
 const items=source.type==='hn'?parseHN(JSON.parse(text),source,fetchedAt):parseFeed(text,source,fetchedAt);
 if(!items.length&&source.type!=='hn')throw Error('没有解析到任何条目');
 return items.sort((a,b)=>(Date.parse(b.publishedAt)||0)-(Date.parse(a.publishedAt)||0)).slice(0,40);
}
export async function collectNews(settings,options={}){
 const now=options.now??Date.now();
 const enabled=settings.sources.filter(source=>source.enabled);
 const results=await Promise.all(enabled.map(async source=>{
  try{const items=await fetchSource(source,{...options,now});return {id:source.id,ok:true,count:items.length,items};}
  catch(error){return {id:source.id,ok:false,count:0,items:[],error:error.name==='TimeoutError'?'超时':String(error.message).slice(0,120)};}
 }));
 const at=new Date(now).toISOString();
 return {items:results.flatMap(r=>r.items),status:Object.fromEntries(results.map(r=>[r.id,{ok:r.ok,count:r.count,at,...(r.error?{error:r.error}:{})}]))};
}
export function applyNews(stored,collected,now=Date.now()){
 const merged=upsertNews(stored?.items||[],collected.items,now);
 return {value:{items:merged.items,status:{...stored?.status,...collected.status},refreshedAt:new Date(now).toISOString()},added:merged.added};
}
