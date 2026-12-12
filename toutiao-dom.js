// Read only the canonical detail, never the feed excerpt, comments, or recommendations.
(()=>{
 const {page,same,media}=globalThis.XAssistantToutiaoSource;
 const configs={
  article:{root:'.article-content',body:'article.tt-article-content',title:'h1'},
  w:{root:'.wtt-detail-container article',body:'.weitoutiao-html'},
  video:{root:'.ttp-video-extras-bar',title:'.ttp-video-extras-title h1'}
 };
 const text=node=>(node?.innerText??node?.textContent??'').trim();
 function detail(){
  const identity=page(location.href);if(!identity)return null;
  const config=configs[identity.type],root=document.querySelector(config.root);
  if(!root)return null;
  const body=config.body?root.querySelector(config.body):null,title=config.title?root.querySelector(config.title):null;
  if(identity.type==='article'&&(!body||!title)||identity.type==='w'&&!body&&!root.querySelector('.image-list,.xgplayer,video')||identity.type==='video'&&!title)return null;
  return {identity,root,body,title};
 }
 const currentCanon=()=>page(document.querySelector('meta[property="og:url"]')?.content);
 const imageUrl=image=>[image.getAttribute('data-original'),image.getAttribute('data-src'),image.currentSrc,image.getAttribute('src')].map(url=>media(url,'image',location.href)).find(Boolean);
 const videoUrl=video=>[video.currentSrc,video.getAttribute('src'),...[...video.querySelectorAll('source[src]')].map(s=>s.getAttribute('src'))].map(url=>media(url,'video',location.href)).find(Boolean);
 function read(expected){
  const view=detail(),p=view?.identity;
  if(!same(expected,p)||!same(p,currentCanon()))throw Error('头条内容已切换或详情未加载，请刷新当前详情后再点 +');
  const {root,body,title}=view;
  let titleText='';
  if(title){
   const copy=title.cloneNode(true);for(const control of copy.querySelectorAll('button,[role="button"]'))control.remove();
   titleText=text(copy);
  }
  const content=text(body);
  if(p.type==='article'&&(!titleText||!content&&!body.querySelector('img,video')))throw Error('头条文章正文尚未加载，请稍后重试');
  const attachments=[],imagePaths=new Set();
  const scope=p.type==='article'?body:root;
  if(p.type!=='video'){
   const selector=p.type==='w'?'.image-list img, .weitoutiao-html img:not(.emoji)':'img:not(.emoji)';
   for(const image of scope.querySelectorAll(selector)){
    if(image.closest('.emoji,.avatar,[aria-hidden="true"]'))continue;
    const url=imageUrl(image);if(!url)throw Error('存在尚未加载或不支持的正文图片，请滚动加载后重试');
    const path=new URL(url).pathname.replace(/~tplv-.*$/,'');if(imagePaths.has(path))continue;
    imagePaths.add(path);attachments.push({kind:'image',url});
   }
  }
  const videos=[...(p.type==='video'?document:scope).querySelectorAll(p.type==='video'?'.ttp-xgplayer video':'video')];
  if(p.type==='video'&&videos.length!==1)throw Error('视频尚未就绪，请打开当前视频详情并播放后重试');
  if(p.type!=='video'&&!videos.length&&scope.querySelector('.xgplayer,.ttp-xgplayer,iframe[src*="video"]'))throw Error('正文内的视频尚未就绪，请先播放再重试');
  for(const video of videos){
   const url=videoUrl(video);
   if(!url)throw Error('没有可保存的 MP4 文件。请先播放；仅流式播放或受限的视频不会以链接代替');
   if(!attachments.some(a=>a.kind==='video'&&a.url===url))attachments.push({kind:'video',url});
  }
  if(!content&&!titleText&&!attachments.length)throw Error('未读取到头条正文或附件');
  if(!same(p,page(location.href))||!root.isConnected)throw Error('头条内容已切换，请重试');
  return {type:p.type,id:p.id,url:p.url,title:titleText,text:content,attachments};
 }
 globalThis.XAssistantToutiao={detail,read};
})();
