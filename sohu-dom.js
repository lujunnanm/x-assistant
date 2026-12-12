(()=>{
 const {page,canonicalKey,media}=globalThis.XAssistantSohuSource;
 const text=node=>(node?.innerText??node?.textContent??'').trim();
 const meta=name=>document.querySelector('meta[property="og:'+name+'"]')?.content;
 function detail(){
  const identity=page(location.href);if(!identity)return null;
  if(identity.type==='video'){
   const root=document.querySelector('#sohuplayer'),mount=document.querySelector('#playerBar .playleft')||root?.parentElement;
   return root&&mount?{identity,root,mount}:null;
  }
  const root=document.querySelector('#article-container'),title=root?.querySelector('.text-title h1'),body=root?.querySelector('article#mp-editor,article.article');
  return root&&title&&body?{identity,root,title,body,mount:title}:null;
 }
 function article(view){
  const {title,body}=view,head=title.cloneNode(true);
  for(const node of head.querySelectorAll('button,[role="button"],.sacred-sohu-copy'))node.remove();
  const attachments=[],seen=new Set();
  for(const image of body.querySelectorAll('img')){
   if(image.closest('.backword,[aria-hidden="true"]'))continue;
   const values=['data-src','data-original','src'].map(k=>image.getAttribute(k));
   const url=[...values,image.currentSrc].map(value=>media(value,'image',location.href)).find(Boolean);
   if(!url)throw Error('存在尚未加载或不支持的正文图片，请滚动加载后重试');
   const key=new URL(url).pathname.replace(/^\/(?:[a-z]_[^/]+\/)+/i,'');
   if(!seen.has(key)){seen.add(key);attachments.push({kind:'image',url});}
  }
  const videos=[...body.querySelectorAll('video')];
  if(!videos.length&&body.querySelector('iframe[src*="sohu.com"],[class*="sohu-player"]'))throw Error('请在搜狐视频详情页采集这段嵌入视频');
  for(const video of videos){
   const url=[video.currentSrc,video.getAttribute('src')].map(value=>media(value,'video',location.href)).find(Boolean);
   if(!url)throw Error('嵌入视频没有可直接保存的 MP4，请打开视频详情页重试');
   attachments.push({kind:'video',url});
  }
  const content=text(body).split('\n').filter(line=>!/^返回搜狐[，,]\s*查看更多$/.test(line.trim())).join('\n').trim();
  return {title:text(head),text:content,attachments};
 }
 function video(view){
  const main=view.root.querySelectorAll('.x-video > video');
  if(main.length!==1||main[0].readyState<1||!Number.isFinite(main[0].duration)||main[0].duration<=0)throw Error('请先等待正片开始播放，再点 +');
  const player=main[0];
  if(player.mediaKeys)throw Error('受保护的视频不可采集');
  const duration=player.duration;
  const direct=media(player.currentSrc,'video',location.href);
  const urls=direct?[direct]:player.currentSrc?.startsWith('blob:')?[...new Set(performance.getEntriesByType('resource').slice().reverse()
   .filter(entry=>['xmlhttprequest','fetch','video'].includes(entry.initiatorType)&&(entry.responseStatus===200||entry.responseStatus===206))
   .map(entry=>media(entry.name,'video')).filter(Boolean))].slice(0,6):[];
  if(!urls.length)throw Error('播放器未提供可核对的 MP4；不会以链接代替视频');
  return {title:(meta('title')||document.title).replace(/\s*[-_－]\s*搜狐视频\s*$/,'').trim(),text:'',attachments:[{kind:'video',url:urls[0],urls,duration}]};
 }
 function read(expected){
  const view=detail(),p=view?.identity;
  const canon=[document.querySelector('link[rel="canonical"]')?.href,meta('url')].map(url=>canonicalKey(url,p?.type)).filter(Boolean);
  if(!p||p.key!==expected?.key||!canon.length||canon.some(key=>key!==p.key))throw Error('搜狐详情未就绪或内容已切换，请刷新后重试');
  const value=p.type==='video'?video(view):article(view);
  if(!p.url||page(location.href)?.key!==p.key||!view.root.isConnected)throw Error('搜狐内容已切换，请重试');
  return {type:p.type,id:p.id,url:p.url,...value};
 }
 globalThis.XAssistantSohu={detail,read};
})();
