// Native Quora card markers. A card without a unique, bound permalink is not collected.
(()=>{
 const S=globalThis.XAssistantQuoraSource;
 const ANSWER='.puppeteer_test_answer_content,[data-testid="answer-content"]';
 const POST='.puppeteer_test_tribe_post_item_feed_story,[data-testid="space-post"],[data-testid="profile-post"]';
 const TITLE='.puppeteer_test_question_title,[data-testid="question-title"]';
 const MAIN_QUESTION='.puppeteer_test_question_main,[data-testid="question-detail"]';
 const ANSWER_ACTION='.dom_annotate_answer_action_bar_upvote';
 const STAMP='a.post_timestamp[href]';
 const BAR='.qu-zIndex--action_bar';
 const TRUNCATED='[class*="qu-truncateLines--"].qu-wordBreak--break-word';
 const BODY='.qu-userSelect--text,'+TRUNCATED+',[data-testid="post-content"],[itemprop="text"]';
 const FOREIGN_MEDIA='.comment_and_ad_container,[data-testid="comment"],[data-testid="comments"],[data-testid="quoted-post"],[data-testid="link-preview"],[data-testid="user-avatar"]';
 const EXCLUDED='[hidden],[inert],[aria-hidden="true"],[role="dialog"],nav,header,footer,aside,[contenteditable="true"],'+FOREIGN_MEDIA;
 const PLAYER='video,iframe[src*="youtube"],iframe[src*="youtu.be"],iframe[src*="vimeo"]';
 const BUTTON='[data-sacred-quora-copy]';
 const list=(node,selector)=>[...node.querySelectorAll(selector)];
 const clean=t=>String(t??'').replace(/\u00a0/g,' ').replace(/[\u200b\ufeff]/g,'').replace(/[ \t]+\n/g,'\n').replace(/\n{3,}/g,'\n\n').trim();
 const text=n=>{
  if(!n?.querySelector(BUTTON+','+FOREIGN_MEDIA))return clean(n?.innerText??n?.textContent);
  const copy=n.cloneNode(true);
  list(copy,BUTTON+','+FOREIGN_MEDIA+',script,style,[hidden],[aria-hidden="true"]').forEach(x=>x.remove());
  list(copy,'p,br,li,div').forEach(x=>x.after('\n'));
  return clean(copy.textContent);
 };
 const live=n=>n?.isConnected&&!n.closest(EXCLUDED)&&n.getClientRects().length>0;
 const href=a=>{
  if(!a?.getAttribute('href'))return null;
  try{
   const u=new URL(a.getAttribute('href'),location.href);
   return u.searchParams.has('comment_id')||u.searchParams.has('reply_id')?null:S.page(u.href);
  }catch{return null;}
 };
 const visible=(root,sel)=>list(root,sel).filter(live);
 const distinct=items=>[...new Map(items.map(x=>[x.id.key,x])).values()];
 const known=()=>S.page(location.href);
 const ctx=id=>S.contextAllows(location.href,id.key);
 const plainMore=/^(?:\.{2,}\s*)?\(?\s*(?:more|más|plus|mehr|altro|mais|read more|continue reading|see more|leer más|lire la suite|weiterlesen|leggi di più|ler mais|もっと見る|更多|展开|展开全文|查看全文|阅读更多|查看更多|显示更多|展開|顯示更多|閱讀更多)\s*\)?[.]*$/iu;
 const expanders=root=>visible(root,'button,span,div,a,font,[role="button"]').filter(n=>{
  if(n.children.length||n.closest('form,'+BUTTON))return false;
  const label=text(n).normalize('NFKC');
  return plainMore.test(label)&&(/^\s*(?:\.{2,}\s*)?\(/u.test(label)||n.closest('a,button,[role="button"],.qu-cursor--pointer,'+TRUNCATED));
 });
 const matchesWithin=(root,sel,skip)=>visible(root,sel).filter(n=>!skip?.contains(n));
 // 帖子标题兜底：卡片里正文之外、唯一一处加粗/标题字号的文字（Quora 帖子标题常是加粗块，不一定是链接）。
 const TITLE_STYLE='h1,h2,.qu-dynamicFontSize--regular_title,.qu-dynamicFontSize--large,.qu-fontWeight--bold';
 const styledTitle=(root,body,skip)=>{
  if(!root)return null;
  const nodes=visible(root,TITLE_STYLE).filter(n=>!body?.contains(n)&&!n.contains(body)&&!skip?.(n)&&
   !n.closest('button,'+BUTTON+','+FOREIGN_MEDIA)&&text(n)&&text(n).length<=300&&!visible(n,TITLE_STYLE).length);
  const headings=nodes.filter(n=>n.closest('h1,h2,.qu-dynamicFontSize--regular_title'));
  const unique=[...new Map((headings.length?headings:nodes).map(n=>[text(n),n])).values()];
  return unique.length===1?unique[0]:null;
 };
 const titleFor=(root,id,allowUnlinked=false)=>{
  const exact=title=>{
   const a=title.closest('a[href]')||title.querySelector('a[href]'),link=href(a);
   return link?.type==='question'&&link.url.toLowerCase()===id.question?.toLowerCase()||
     link?.type==='answer'&&link.key===id.key;
  };
  const headers=visible(root,TITLE);
  const local=headers.find(exact)||(allowUnlinked&&headers.length===1&&
    !(headers[0].closest('a[href]')||headers[0].querySelector('a[href]'))?headers[0]:null);
  const page=known();
  const shared=!local&&page&&(page.type==='question'?page.url:page.question)?.toLowerCase()===id.question?.toLowerCase()
   ?visible(document,TITLE).find(n=>exact(n)||page.type==='question'&&!!n.closest(MAIN_QUESTION)):null;
  return local||shared||null;
 };
 function nearestBy(body,selector,check){
  for(let node=body.parentElement,i=0;node&&node!==document.body&&i<12;i++,node=node.parentElement){
   if(list(node,selector).length!==1)break;
   const record=check(node);
   if(record)return record;
  }
  return null;
 }
 function linkRows(card,body,types){
  return distinct(matchesWithin(card,'a[href]',body).map(a=>({a,id:href(a)}))
   .filter(({id,a})=>id&&types.includes(id.type)&&ctx(id)&&!a.closest(BUTTON)));
 }
 function answer(card,body,one){
  if(!live(body))return null;
  const links=linkRows(card,body,['answer','post']);
  const here=known();
  const exact=links.length===1?links[0]:null;
  if(links.length>1)return null;
  const id=exact?.id||(one&&here?.type==='answer'&&titleFor(card,here)&&visible(card,TITLE).length===1?here:null);
  if(!id||!ctx(id))return null;
  const q=id.type==='answer'?titleFor(card,id,!!exact):null;
  if(id.type==='answer'&&!q)return null;
  const anchor=visible(card,ANSWER_ACTION)[0]||exact?.a||q;
  return anchor?{card,body,id,anchor,title:q?text(q):'',mediaRoot:body}:null;
 }
 // A profile/Space post can have a title and a timestamp linking to the same
 // permalink. Links in the rich text are references, not a second identity.
 function postBody(section,stamp){
  const candidates=new Set();
  const header=stamp&&[...section.children].find(n=>n.contains(stamp));
  for(const node of visible(section,BODY)){
   if(header?.contains(node)&&node.matches(TRUNCATED))continue;
   if(node.closest('a[href],button,'+ANSWER+','+TITLE+','+BAR)||node.contains(stamp))continue;
   const block=node.closest(TRUNCATED)||node.closest('.q-text');
   candidates.add(block&&section.contains(block)&&!block.contains(stamp)&&!block.querySelector(TITLE)?block:node);
  }
  // Some translators use display:contents, or replace the rich-text span
  // with translated paragraphs. The enclosing text block still owns the media.
  if(!candidates.size&&stamp){
   for(const node of section.children){
    if(node===header||!node.matches('.q-text')||!live(node)||node.contains(stamp))continue;
    if(visible(node,'p').length&&text(node))candidates.add(node);
   }
  }
  return [...candidates].filter(n=>![...candidates].some(parent=>parent!==n&&parent.contains(n)));
 }
 function matchesDetail(id){
  const here=known();
  if(!ctx(id))return false;
  if(here?.type!=='post')return true;
  const canonical=document.querySelector('link[rel~="canonical"][href]');
  // Quora often omits the canonical tag. Never override a conflicting one.
  return here.key===id.key&&(!canonical||S.page(canonical.href)?.key===id.key);
 }
 function post(card,section=card,native=false,bodies=null){
  if(!live(card)||card.parentElement?.closest(POST))return null;
  const stamps=visible(section,STAMP).filter(a=>!a.closest('[data-testid="post-content"],[itemprop="text"]'));
  const stamp=stamps[0]||null;
  if(stamps.length>1||native&&!stamp)return null;
  const bits=bodies||postBody(section,stamp);
  if(bits.length>1)return null; // Ambiguous card: don't silently save just the image.
  const body=bits[0]||null;
  const links=stamp?[]:linkRows(section,body,['post']);
  if(links.length>1)return null;
  const here=known();
  const id=stamp?href(stamp):links[0]?.id||(here?.type==='post'&&visible(document,POST).length===1?here:null);
  if(!id||!matchesDetail(id))return null;
  const authorish=n=>!!n.closest('a.post_timestamp,a[href*="/profile/"],.qu-color--gray,[data-testid="author"],'+BAR)||n.contains(stamp);
  const titleLink=matchesWithin(section,'a[href]',body).find(a=>a!==stamp&&href(a)?.key===id.key&&text(a)&&
   (native||a.closest('h1,h2,.qu-dynamicFontSize--regular_title,.qu-fontWeight--bold')));
  const heading=titleLink||styledTitle(section,body,authorish);
  const anchor=stamp||card.querySelector(ANSWER_ACTION)||card.querySelector('.puppeteer_test_votable_upvote_button')?.parentElement||titleLink||links[0]?.a;
  if(!anchor)return null;
  if(id.type==='answer'&&native&&body){
   const q=titleFor(card,id,true)||heading;
   return q?{card,body,id,anchor,title:text(q),mediaRoot:body}:null;
  }
  if(id.type!=='post'||!body&&!heading&&!mediaNodes(section,card).some(n=>n.tagName!=='IMG'||mediaFor(n)))return null;
  return {card,body,id,anchor,title:text(heading),mediaRoot:section};
 }
 // Translation extensions can replace a linked byline with plain text, or
 // hide the original timestamp and render a second copy. Do not treat its
 // visibility as proof of the post identity. Never bind a different permalink.
 const boundDetails=new WeakMap();
 function translatedDetail(card,bar){
  const here=known();
  if(here?.type!=='post'||!matchesDetail(here))return null;
  const stamps=list(card,STAMP).filter(n=>!n.closest(FOREIGN_MEDIA));
  if(stamps.some(a=>href(a)?.key!==here.key))return null;
  const sections=[...card.children].filter(n=>live(n)&&!n.contains(bar)&&n.querySelector(BODY+',.q-text p'));
  if(sections.length!==1)return null;
  const section=sections[0],header=section.firstElementChild;
  if(!header||!stamps.every(a=>section.contains(a)))return null;
  const bits=postBody(section,stamps[0]||header);
  if(bits.length!==1||header.contains(bits[0]))return null;
  const body=bits[0];
  const heading=styledTitle(section,body,n=>header.contains(n)||n.contains(header));
  if(!stamps.length){
   const links=list(header,'a[href]');
   if(links.some(a=>href(a)&&href(a).key!==here.key))return null;
   const profile=new URL(here.url).pathname.match(/^(\/profile\/[^/]+)\//i)?.[1];
   const owner=profile&&links.some(a=>S.site(a.href)&&a.pathname.replace(/\/$/,'')===profile);
   const translated=document.documentElement.matches('.translated-ltr,.translated-rtl,[lang^="zh"]')||section.querySelector('font[style*="vertical-align"]');
   if(boundDetails.get(card)!==here.key&&!(translated&&owner&&heading&&visible(document,BAR).length===1))return null;
  }
  return {card,body,id:here,anchor:header,title:text(heading),mediaRoot:section};
 }
 // Unmarked feeds and profile detail pages share an action bar. Scope each
 // timestamp to its own card; never pair a sidebar, comment or neighbouring post.
 function nativePost(bar){
  const card=bar.parentElement?.closest('.q-click-wrapper,article,[role="article"]');
  if(!card||card.closest(POST+','+ANSWER)||visible(card,ANSWER+','+POST).length)return null;
  const stamps=visible(card,STAMP);
  if(visible(card,BAR).length!==1)return null;
  if(href(stamps[0])?.type==='answer'&&visible(card,ANSWER_ACTION).length)return null;
  const intro=stamps.length===1&&[...card.children].find(n=>n.contains(stamps[0])&&!n.contains(bar));
  let row=null;
  if(intro){
   const bodies=postBody(intro,stamps[0]);
   row=bodies.length?post(card,intro,true,bodies):post(card,card,true);
  }
  if(!row)row=translatedDetail(card,bar);
  if(row?.id.type==='post'&&known()?.key===row.id.key){
   boundDetails.set(card,row.id.key);
   // On the native detail layout the inner date is rewritten by translation.
   // Put the button beside the author block, not inside the rewritten sentence.
   const head=row.mediaRoot.firstElementChild;
   if(head?.matches('.q-flex')&&head.contains(row.anchor)&&head.firstElementChild?.matches('div.q-box')){
    row.anchor=head.firstElementChild;
   }
   // Keep a second entry point on long detail pages, outside the translated
   // byline. Insert next to the whole voting group, never inside its buttons.
   const vote=bar.querySelector('.puppeteer_test_votable_upvote_button');
   const group=vote?.closest('.q-flex.qu-alignItems--center');
   const lane=group&&bar.contains(group)?[...group.children].find(n=>n.contains(vote)):null;
   row.footer=lane||vote;
  }
  return row;
 }
 function question(title){
  if(!live(title)||title.closest(ANSWER+','+POST+',[data-testid="post-content"]'))return null;
  const page=known(),a=title.closest('a[href]')||title.querySelector('a[href]'),target=href(a);
  const id=target?.type==='answer'?S.page(target.question):target||(page?.type==='question'&&title.closest(MAIN_QUESTION)?page:null);
  if(id?.type!=='question'||!ctx(id)||!text(title))return null;
  const card=title.closest(MAIN_QUESTION+', [data-testid="question-card"],[itemtype$="/Question"]')||null;
  const body=card?.querySelector('[data-testid="question-description"],[itemprop="description"],.puppeteer_test_question_description')||null;
  return {id,card:card||title,body,anchor:a||title,title:text(title),mediaRoot:body};
 }
 function find(){
  const out=[],anchors=new Set(),take=row=>{
   if(row?.anchor?.isConnected&&!anchors.has(row.anchor)){out.push(row);anchors.add(row.anchor);}
  };
  if(!S.site(location.href))return out;
  for(const node of visible(document,POST))take(post(node));
  for(const bar of visible(document,BAR))take(nativePost(bar));
  for(const body of visible(document,ANSWER)){
   if(body.closest(POST)||body.parentElement?.closest(ANSWER))continue;
   take(nearestBy(body,ANSWER,card=>answer(card,body,false)));
  }
  // Full answer pages use a plain direct rich-text block next to their native action bar.
  for(const action of visible(document,ANSWER_ACTION)){
   if(action.closest(POST)||anchors.has(action))continue;
   take(nearestBy(action,ANSWER_ACTION,card=>{
    const blocks=[...card.children].filter(n=>live(n)&&n.matches('.q-text,[itemprop="text"]')&&
      !n.matches(TITLE)&&!n.querySelector(TITLE)&&visible(n,'.qu-userSelect--text,[itemprop="text"]').length===1);
    return blocks.length===1?answer(card,blocks[0],true):null;
   }));
  }
  for(const heading of visible(document,TITLE))take(question(heading));
  return out;
 }
 function mediaFor(img){
  const variants=['srcset','data-srcset'].flatMap(name=>(img.getAttribute(name)||'').split(',')).map(raw=>{
   const [url,quality]=raw.trim().split(/\s+/);
   return {url,quality:Number.parseFloat(quality)||0};
  }).sort((a,b)=>b.quality-a.quality);
  const ready=[...variants.map(v=>v.url),img.getAttribute('data-src'),img.currentSrc,img.getAttribute('src')]
   .map(url=>S.media(url,'image',location.href)).filter(Boolean);
  return ready.find(url=>/\.gif$/i.test(new URL(url).pathname))||ready[0];
 }
 function mediaNodes(root,card){
  if(!root)return [];
  return visible(root,'img,'+PLAYER).filter(n=>{
   if(n.closest(BAR)||n.closest('a[href*="/profile/"]')&&!n.closest(BODY))return false;
   return [n.closest(POST),n.closest(ANSWER)].every(nested=>!nested||nested===card||nested===root||nested.contains(root));
  });
 }
 function videoFor(video){
  const candidates=[video.currentSrc,video.getAttribute('src'),video.getAttribute('data-src'),...list(video,'source').flatMap(n=>[n.getAttribute('src'),n.getAttribute('data-src')])];
  return [...new Set(candidates.map(src=>S.media(src,'video',location.href)).filter(Boolean))].slice(0,6);
 }
 function attachmentRows(row){
  const nodes=mediaNodes(row.mediaRoot,row.card),out=[],posters=new Set();
  for(const video of nodes.filter(n=>n.tagName==='VIDEO')){
   const poster=S.media(video.getAttribute('poster'),'image',location.href);
   if(poster)posters.add(S.imageKey(new URL(poster)));
  }
  for(const node of nodes){
   if(node.tagName==='VIDEO'){
    const urls=videoFor(node);
    if(!urls.length)throw Error('没有可读取的 Quora 原生 MP4；请在原帖加载视频后重试。暂不采集外链或流媒体');
    out.push({kind:'video',url:urls[0],urls});
   }else if(node.tagName==='IFRAME')throw Error('该视频由第三方嵌入，不属于可保存的 Quora 原生视频');
   else{
    const url=mediaFor(node);
    if(url&&!posters.has(S.imageKey(new URL(url))))out.push({kind:'image',url});
   }
  }
  if(out.length>50)throw Error('该帖附件过多，未加入文案库');
  return out;
 }
 const current=row=>{
  const matches=find().filter(x=>x.id.key===row.id.key);
  return matches.find(x=>x.anchor===row.anchor||x.card===row.card)||(matches.length===1?matches[0]:null);
 };
 const clipped=body=>body?.matches(TRUNCATED)&&
   (body.scrollHeight>body.clientHeight+1||/(?:…|\.{3})\s*$/.test(text(body)));
 function read(row){
  const latest=current(row);if(!latest)throw Error('Quora 卡片已变化，请重新点击');
  const body=latest.body;
  if(body&&(expanders(body).length||clipped(body)))throw Error('正文仍折叠，请先打开原帖完整内容');
  let value=text(body);
  if(value===latest.title)value='';
  const attachments=attachmentRows(latest);
  if(!value&&!latest.title&&!attachments.length)throw Error('没读到 Quora 正文或媒体附件');
  return {key:latest.id.key,type:latest.id.type,url:latest.id.url,title:latest.title,text:value,attachments};
 }
 async function expand(initial){
  let row=initial;
  for(let step=0;step<3;step++){
   row=current(row);if(!row)throw Error('Quora 目标内容已变化');
   const opts=row.body?expanders(row.body):[];
   if(!opts.length)return row;
   if(opts.length!==1)throw Error('正文有多个折叠操作，请先手动展开目标');
   const button=opts[0],a=button.closest('a[href]'),before=location.href;
   if(a&&a.getAttribute('href')!=='#')throw Error('该正文需要打开详情页，请在详情页点击「+」');
   const control=button.closest('button,[role="button"],.qu-cursor--pointer,a[href="#"]');
   if(!control||!row.body.contains(control))throw Error('请先在原帖展开正文再加入文案库');
   const beforeText=text(row.body),label=text(button);
   const preview=(beforeText.endsWith(label)?beforeText.slice(0,-label.length):beforeText).replace(/[\s.…]+$/u,'');
   button.click();
   const end=Date.now()+2750;
   let changed=false;
   while(Date.now()<end){
    if(location.href!==before)throw Error('已离开原页，请在详情页重新点击「+」');
    const next=current(row);
    const value=text(next?.body);
    if(value&&value!==beforeText&&value.replace(/[\s.…]+$/u,'')!==preview){
     const more=expanders(next.body);
     if(!more.length&&!clipped(next.body))return next;
     if(more.length&&!button.isConnected){row=next;changed=true;break;}
    }
    await new Promise(resolve=>setTimeout(resolve,100));
   }
   if(!changed)throw Error('未确认展开成功，请打开详情页重试');
  }
  throw Error('正文仍折叠，请在详情页重试');
 }
 globalThis.XAssistantQuora=Object.freeze({find,read,expand});
})();
