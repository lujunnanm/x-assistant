// Read-only X layout adapters. Run only in the extension's isolated world.
// No page mutation, selectors patched into the site, stored users or inferred logins.
(() => {
  if (globalThis.DengshenXRead || location.origin !== 'https://x.com') return;
  // This function is also used privately in thread-ownership.js (MAIN world).
  function readXProfile() {
    const excluded = 'article,aside,[role="dialog"],[role="alertdialog"],[aria-hidden="true"],[hidden],[inert],[contenteditable="true"]';
    const visible = el => !el.closest(excluded);
    const native = [...document.querySelectorAll('a[data-testid="AppTabBar_Profile_Link"]')].filter(visible);
    const links = [...document.querySelectorAll('nav a[aria-label="个人资料"],nav a[aria-label="個人資料"],nav a[aria-label="Profile" i],nav a[aria-label="プロフィール"]')]
      .filter(a => visible(a) && a.closest('nav').querySelector('a[href="/home"]'));
    // A page being viewed is never proof of the signed-in user. Require the site
    // account menu as a second signal when the dedicated profile marker is gone.
    if (!native.length && (!links.length || ![...document.querySelectorAll(
      '[data-testid="SideNav_AccountSwitcher_Button"],button[aria-label="账号菜单"],button[aria-label="账户菜单"],button[aria-label="帳號選單"],button[aria-label="Account menu" i],button[aria-label="アカウントメニュー"]'
    )].some(visible))) return null;
    if ([...document.querySelectorAll('[data-testid="loginButton"],nav a[href="/i/flow/login"]')].some(visible)) return null;
    const candidates = [...native, ...links];
    let owner = '';
    for (const link of candidates) {
      const path = (link.getAttribute('href') || '').toLowerCase();
      if (!/^\/[a-z0-9_]{1,15}$/.test(path) || /^\/(?:i|home|search|explore|notifications|messages|settings|login|logout|compose|bookmarks|connect_people|tos|privacy|signup)$/.test(path) ||
          link.origin !== 'https://x.com' || (owner && path !== owner)) return null;
      owner = path;
    }
    return candidates[0] || null;
  }
  const hidden = '[hidden],[inert],[aria-hidden="true"],[role="dialog"],[role="alertdialog"]';
  const embedded = '[data-testid="quoteTweet"],[data-testid="card.wrapper"],[role="link"]:not(a),aside';
  const own = (node, card) => node.closest('article') === card && !node.closest(embedded + ',' + hidden);
  const status = /^\/([a-zA-Z0-9_]{1,15})\/status\/([1-9]\d{0,19})\/?$/;
  const nativeCard = 'article[data-testid="tweet"]';
  function eligible(card) {
    return card?.matches?.('article') && !card.parentElement?.closest('article') &&
      !card.closest(embedded + ',' + hidden) && !card.closest('[data-testid="placementTracking"]');
  }
  function stamp(id) {
    if (!/^[1-9]\d{15,18}$/.test(id)) return null;
    const ms = Number(BigInt(id) >> 22n) + 1288834974657;
    return ms <= Date.now() + 120000 ? ms : null;
  }
  // Players and quoted cards also expose button groups. Accept exactly one
  // outer post footer. Never treat player controls as engagement measures.
  function postGroup(card) {
    const found = [...card.querySelectorAll('[role="group"]')].filter(g => {
      if (!own(g,card) || g.closest('div[lang],button,a,[data-testid="videoPlayer"]')) return false;
      const label = (g.getAttribute('aria-label') || '').trim();
      if (/^(视频|影片|音频|音訊|video|audio|播放器|動画|メディア)(?:$|[ ·:：])/i.test(label)) return false;
      if (/(回复|回覆|点赞|喜欢|喜歡|转帖|轉發|转发|收藏|书签|書籤|浏览|查看|次观看|返信|いいね|リポスト|repl(?:y|ies)|likes?|retweets?|reposts?|bookmarks?|views?)/i.test(label)) return true;
      return [...g.querySelectorAll('button[aria-label]:not([data-sacred-copy-post])')].some(n =>
        own(n,card) && n.closest('[role="group"]') === g && /(?:回复|回覆|点赞|轉發|转帖|转发|喜欢|いいね|返信|リポスト|reply|like|repost)$/i.test(n.getAttribute('aria-label').trim()));
    });
    if (found.length) return found.length === 1 ? found[0] : null;
    // An all-zero post may have individual reply/repost/like labels but no
    // group. Accept only a unique trio with a narrow, link-free common row.
    const buttons=[...card.querySelectorAll('button[aria-label]')].filter(b=>
      own(b,card) && !b.closest('div[lang],[role="group"],[data-sacred-copy-post]'));
    const trio=[/(?:回复|回覆|reply)$/i,/(?:转帖|轉發|转发|repost)$/i,/(?:点赞|喜歡|喜欢|like)$/i]
      .map(re=>buttons.filter(b=>re.test(b.getAttribute('aria-label').trim())));
    if(trio.some(list=>list.length!==1))return null;
    for(let row=trio[0][0].parentElement;row&&row!==card;row=row.parentElement){
      if(trio.every(([b])=>row.contains(b)))return row.querySelector('a[href],div[lang],video,article')?null:row;
    }
    return null;
  }
  function permalink(card) {
    if (!eligible(card)) return null;
    const links = [...card.querySelectorAll('a[href*="/status/"]')].filter(a =>
      a.origin === 'https://x.com' && status.test(a.getAttribute('href')) &&
      own(a,card) && !a.closest('div[lang],[data-testid="tweetText"],[role="group"],[contenteditable="true"]'));
    const timed = links.filter(a => a.querySelector('time'));
    if (timed.length) return timed.length === 1 ? timed[0] : null;
    // New markup has no <time> at all. Only accept a byline permalink, not
    // text mentions, quoted links, gallery URLs or a recycled card mid-update.
    if (links.length !== 1 || !card.closest('main,[role="main"],[data-testid="primaryColumn"]')) return null;
    const link = links[0], [,author,id] = status.exec(link.getAttribute('href'));
    if (stamp(id) == null || !link.hasAttribute('data-base-ui-tooltip-trigger') &&
        !/^(?:\d{1,3}\s*(?:秒|分钟|分鐘|小时|小時|天|[smhd])|刚刚|剛剛|now)$/i.test(link.textContent.trim())) return null;
    if (!postGroup(card)) return null;
    const byline = [...card.querySelectorAll('a[href]')].some(a => a.origin === 'https://x.com' &&
      a.getAttribute('href').toLowerCase() === '/' + author.toLowerCase() && own(a,card) &&
      !a.closest('div[lang],[data-testid="tweetText"],[role="group"]') && (a.compareDocumentPosition(link) & 4));
    return byline ? link : null;
  }
  function text(card) {
    if (!eligible(card)) return null;
    const body = [...card.querySelectorAll('[data-testid="tweetText"]')].filter(n => own(n,card));
    if (body.length) return body.length === 1 ? body[0] : null;
    const link = permalink(card);
    if (!link) return null;
    const candidates = [...card.querySelectorAll('div[lang][dir]')].filter(n => own(n,card) &&
      !n.closest('a,button,[role="group"],[role="button"],[contenteditable="true"]') &&
      (link.compareDocumentPosition(n) & 4) && !n.parentElement?.closest('div[lang][dir]'));
    return candidates.length === 1 ? candidates[0] : null;
  }
  function createdAt(card) {
    const link = permalink(card);
    if (!link) return null;
    const ms = Date.parse(link.querySelector('time')?.getAttribute('datetime') || '');
    if (Number.isFinite(ms)) return ms <= Date.now() + 120000 ? ms : null;
    return stamp(status.exec(link.getAttribute('href'))[2]);
  }
  const isPost = card => !!(eligible(card) && (card.matches(nativeCard) || permalink(card)));
  const posts = (root=document) => [...(root?.querySelectorAll('article') || [])].filter(isPost);
  globalThis.DengshenXRead = Object.freeze({profile:readXProfile, posts, isPost, permalink, text, createdAt, postGroup});
})();
