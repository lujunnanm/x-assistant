// 成稿检查：只做能用规则判断的事，结论是提示而不是担保。
export function weightedLength(text){
 const value=String(text||'').replace(/https?:\/\/\S+/g,'x'.repeat(23));
 return [...value].reduce((n,c)=>n+(c.codePointAt(0)>0x10ff?2:1),0);
}
const squash=text=>String(text||'').toLowerCase().replace(/https?:\/\/\S+/g,'').replace(/[\s\p{P}\p{S}]/gu,'');
const cjkShare=text=>text.length?(text.match(/[぀-ヿ㐀-鿿]/g)?.length||0)/text.length:0;
export function overlap(draft,source){
 const a=squash(draft).slice(0,4000),b=squash(source).slice(0,6000);
 if(!a||!b)return {ratio:0,longest:0,size:8};
 const size=cjkShare(a)>0.3?8:18;
 let longest=0,previous=new Int32Array(b.length+1),current=new Int32Array(b.length+1);
 const covered=new Uint8Array(a.length);
 for(let i=1;i<=a.length;i++){
  for(let j=1;j<=b.length;j++){
   const run=a[i-1]===b[j-1]?previous[j-1]+1:0;current[j]=run;
   if(run>longest)longest=run;
   if(run>=size)covered.fill(1,i-run,i);
  }
  [previous,current]=[current,previous];
 }
 return {ratio:covered.reduce((n,v)=>n+v,0)/a.length,longest,size};
}
const BAIT=/(?:点赞|转发|收藏|关注|评论)[^。！？!?\n]{0,10}(?:领取|领走|看下一|解锁|抽奖|抽\d|送你|发你|私信)|(?:求|记得|别忘了?|麻烦|一键)[^。！？!?\n]{0,4}(?:点赞|转发|关注|收藏|三连)|(?:点个?|给个)(?:赞|关注)|关注我|评论区(?:扣|打)|扣\s*[1１]|follow\s+me|like\s+(?:and|&)\s+(?:retweet|repost)/i;
const FIRST_HAND=/(?:我|本人|俺)(?:自己|也)?(?:刚刚?|今天|昨天|昨晚|这两天|上周|亲自)?(?:亲测|实测|试了|试过|测了|测过|用了|跑了|跑过|买了|花了|订了|订阅了|体验了|玩了|烧了)|(?:^|[，。！\n])\s*(?:亲测|实测下来|刚测完|刚跑完)/m;

export function numbersIn(text){
 const lines=String(text||'').replace(/https?:\/\/\S+/g,' ').split('\n').map(line=>line.replace(/^\s*(?:\d{1,2}\s*[.、)）](?!\d)|[①-⑳])\s*/,''));
 return [...lines.join('\n').matchAll(/(?<![\d.])(\d+(?:,\d{3})*(?:\.\d+)?)\s*(%|万|亿|[KMBT](?![A-Za-z]))?/g)]
  .filter(match=>match[2]||match[1].includes('.')||Number(match[1].replace(/,/g,''))>10)
  .map(match=>match[1].replace(/,/g,'')+(match[2]||''));
}
export function unsupportedNumbers(draft,references){
 const known=new Set(numbersIn(references.join('\n')));
 const bare=new Set([...known].map(n=>n.replace(/[^\d.]/g,'')));
 return [...new Set(numbersIn(draft))].filter(n=>!known.has(n)&&!(/^[\d.]+$/.test(n)&&bare.has(n)));
}

export function checkDraft(text,{sources=[],note='',topic='',unverified=0,factChecks=[],factCheckedText}={}){
 const issues=[],add=(level,code,message)=>issues.push({level,code,message});
 const value=String(text||'').trim();
 if(!value){add('red','empty','正文为空');return issues;}
 const length=weightedLength(value);
 if(length>25000)add('red','too_long','超过 X 长帖上限');
 else if(length>280)add('yellow','long_post','加权长度 '+length+'，超过 280：账号没开 Premium 长帖会发不出去');
 let worst={ratio:0,longest:0,size:8};
 for(const source of sources){const o=overlap(value,source);if(o.ratio>worst.ratio||o.longest>worst.longest)worst=o.ratio>worst.ratio?o:{...worst,longest:o.longest};}
 if(worst.ratio>=0.35||worst.longest>=worst.size*5)add('red','copying','和某条素材原文重合约 '+Math.round(worst.ratio*100)+'%（最长连续 '+worst.longest+' 字），属于轻改写，X 原创分成不认');
 else if(worst.ratio>=0.15||worst.longest>=worst.size*2.5)add('yellow','overlap','有一段和素材原文相同（最长连续 '+worst.longest+' 字），建议换成自己的说法');
 if(BAIT.test(value))add('red','bait','有诱导点赞、转发、关注或评论的话术');
 if(FIRST_HAND.test(value))add(note.trim()?'info':'red','first_hand',note.trim()?'有亲历表述：确认和你填写的实测一致':'出现“我试了/实测”类亲历表述，但你没有提供实测内容');
 const missing=unsupportedNumbers(value,[...sources,note,topic]);
 if(missing.length)add('yellow','numbers','这些数字在素材和你的实测里找不到：'+missing.slice(0,8).join('、'));
 if(/https?:\/\//.test(value))add('yellow','link','正文带链接，通常会影响分发');
 if((value.match(/(?:^|\s)#[^\s#]+/g)||[]).length>2)add('yellow','hashtags','话题标签超过 2 个');
 if(unverified)add('yellow','unverified','引用了 '+unverified+' 条 Grok 转述、尚未打开原帖核验的素材');
 if(factChecks.length){
  const disputed=factChecks.filter(c=>c.verdict==='disputed'),unsure=factChecks.filter(c=>c.verdict==='unverified');
  if(factCheckedText!==undefined&&factCheckedText!==value)add('yellow','fact_stale','正文在 Grok 核查之后改过，核查结果可能过期');
  if(disputed.length)add('red','disputed','Grok 核查认为有争议：'+disputed.map(c=>c.claim).join('；').slice(0,200));
  if(unsure.length)add('yellow','unconfirmed','Grok 没能证实：'+unsure.map(c=>c.claim).join('；').slice(0,200));
  if(!disputed.length&&!unsure.length)add('info','fact_ok','Grok 核查的 '+factChecks.length+' 条断言都找到了依据');
 }
 return issues;
}
