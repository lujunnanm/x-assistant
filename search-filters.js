// Manual X search only. No access to tabs, the managed timeline or saved tasks.
(()=>{
 const operators={from:'from',minLikes:'min_faves',minReplies:'min_replies',minReposts:'min_retweets',minBookmarks:'min_bookmarks',
  since:'since',until:'until',media:'filter',lang:'lang'};
 const fields=new Map(Object.entries(operators).map(([key,op])=>[op,key]));
 const exclude={noImages:'images',noVideos:'videos',noReplies:'replies'};
 const excludedFields=new Map(Object.entries(exclude).map(([key,value])=>[value,key]));
 const mediaConflict=(media,noImages,noVideos)=>
  media==='images'&&noImages||media==='videos'&&noVideos||media==='media'&&noImages&&noVideos;
 const counts={minLikes:'点赞',minReplies:'回复',minReposts:'转发',minBookmarks:'收藏'};
 const text=value=>String(value??'').trim();
 const validCount=value=>/^\d+$/.test(value)&&Number.isSafeInteger(Number(value));
 const validHandle=value=>/^@?[a-zA-Z0-9_]{1,15}$/.test(value);
 function validDate(value){
  if(!/^\d{4}-\d{2}-\d{2}$/.test(value)||value.startsWith('0000'))return false;
  const time=Date.parse(value+'T00:00:00Z');
  return Number.isFinite(time)&&new Date(time).toISOString().slice(0,10)===value;
 }
 const accepts={from:validHandle,minLikes:validCount,minReplies:validCount,minReposts:validCount,minBookmarks:validCount,
  since:validDate,until:validDate,media:v=>['images','videos','links','media'].includes(v),
  lang:v=>['zh','en','ja'].includes(v)};

 // Tokenize at top-level spaces only. Never pull a branch-specific filter
 // out of a group, a quoted phrase or an unparenthesized OR expression.
 function split(query){
  const tokens=[];
  let start=0,depth=0,quote='';
  for(let i=0;i<query.length;i++){
   const ch=query[i];
   if(ch==='\\'){i++;continue;}
   if(quote){if(ch===quote)quote='';continue;}
   if(ch==='"'||ch==='“'){quote=ch==='“'?'”':ch;continue;}
   if(ch==='(')depth++;
   if(ch===')'&&--depth<0)return null;
   if(!depth&&/\s/u.test(ch)){
    if(i>start)tokens.push(query.slice(start,i));
    start=i+1;
   }
  }
  if(depth||quote)return null;
  if(start<query.length)tokens.push(query.slice(start));
  return tokens;
 }
 function read(query){
  const result={keywords:query,from:'',minLikes:'',minReplies:'',minReposts:'',minBookmarks:'',since:'',until:'',media:'',noImages:false,noVideos:false,noReplies:false,lang:''};
  const tokens=split(query),opaque=!tokens||tokens.includes('OR');
  const conflicts=new Set();
  if(opaque)return {result,opaque,conflicts,unbalanced:!tokens};
  const terms=tokens.map(raw=>{
   const i=raw.indexOf(':'),op=i>0&&raw.slice(0,i).toLowerCase();
   const value=op==='filter'?raw.slice(i+1).toLowerCase():raw.slice(i+1);
   if(op==='-filter'){
    const key=excludedFields.get(value.toLowerCase());
    if(!key)return {raw};
    result[key]=true;
    return {raw,key};
   }
   const key=fields.get(op);
   if(!key)return {raw};
   if(!accepts[key](value)){
    // A language outside the picker, or an extended date syntax, belongs
    // to the original text. Don't append a second contradictory operator.
    // Other filter: and -filter: flags are independent and may coexist.
    if(key!=='media')conflicts.add(key);
    return {raw};
   }
   const normalized=key==='from'?value.replace(/^@/,''):value;
   // Distinct repeated filters may be intentional, e.g. images AND links.
   // Preserve them verbatim rather than silently discarding a condition.
   if(result[key]&&result[key]!==normalized)conflicts.add(key);
   result[key]=normalized;
   return {raw,key};
  });
  const remaining=terms.filter(t=>!t.key||conflicts.has(t.key));
  if(remaining.length!==terms.length)result.keywords=remaining.map(t=>t.raw).join(' ');
  for(const key of conflicts)result[key]='';
  return {result,opaque,conflicts};
 }
 const parse=query=>read(text(query)).result;

 function compile(input={}){
  // A pasted query can contain operators even after the form was opened.
  // Non-empty controls replace their matching inline operator exactly once.
  const {result,opaque,conflicts,unbalanced}=read(text(input.keywords));
  const parts=[];
  for(const key of Object.keys(exclude))result[key] ||= input[key]===true;
  // Prefer an explicit form choice over an opposite operator pasted in text.
  // Never silently turn two mutually exclusive controls into an empty search.
  const media=text(input.media)||result.media;
  if(mediaConflict(media,result.noImages,result.noVideos)){
   if(input.media&&!mediaConflict(media,input.noImages,input.noVideos)){
    if(media!=='videos'&&input.noImages!==true)result.noImages=false;
    if(media!=='images'&&input.noVideos!==true)result.noVideos=false;
   }else if(!input.media&&mediaConflict(media,input.noImages,input.noVideos)){
    result.media='';
   }else throw Error('内容类型与排除条件冲突，请调整后再搜索');
  }
  for(const [key,op] of Object.entries(operators)){
   let value=text(input[key])||result[key];
   if(!value)continue;
   if(conflicts.has(key))throw Error('请先调整关键词中的 '+op+' 条件');
   if(!accepts[key](value)){
    if(counts[key])throw Error(counts[key]+'数请输入非负整数');
    if(key==='from')throw Error('作者请输入有效的 X 用户名');
    if(key==='since'||key==='until')throw Error('请输入有效日期');
    throw Error(key==='media'?'请选择有效的媒体类型':'请选择有效的语言');
   }
   if(key==='from')value=value.replace(/^@/,'');
   if(counts[key])value=String(Number(value));
   result[key]=value;
   // X does not reliably index bookmark counts. Never send this as a search word.
   if(key!=='minBookmarks')parts.push(op+':'+value);
  }
  for(const [key,value] of Object.entries(exclude))if(result[key])parts.push('-filter:'+value);
  if(result.since&&result.until&&result.since>=result.until)throw Error('截止日期须晚于起始日期');
  if(unbalanced&&parts.length)throw Error('请补全关键词的引号或括号');
  if(result.keywords)parts.unshift(opaque&&parts.length?'('+result.keywords+')':result.keywords);
  if(!parts.length&&result.minBookmarks)parts.push('min_faves:0');
  if(!parts.length)throw Error('请输入关键词或选择筛选条件');
  return {q:parts.join(' '),bookmarks:Number(result.minBookmarks)};
 }
 const build=input=>compile(input).q;
 function url(input,sort='top'){
  const page=new URL('https://x.com/search');
  const {q,bookmarks}=compile(input);
  const negativeOnly=/^-filter:(?:images|videos|replies)(?: -filter:(?:images|videos|replies))*$/.test(q);
  page.searchParams.set('q',negativeOnly?'min_faves:0 '+q:q);
  if(bookmarks>0)page.hash='ds-bookmarks='+bookmarks;
  page.searchParams.set('src','typed_query');
  if(sort==='latest')page.searchParams.set('f','live');
  return page.href;
 }
 globalThis.DengshenSearchFilters=Object.freeze({parse,build,url,mediaConflict});
})();
