// Never load the private UI in an arbitrary embed or from a page-supplied URL.
(async()=>{
 if(self===top||parent!==top)return;
 const proof=location.hash.slice(1);
 if(!/^[0-9a-f-]{36}$/.test(proof))return;
 const target=await chrome.runtime.sendMessage({kind:'DS_CARD',op:'bind',proof});
 if(!target?.ok||!target.state?.accepted)return;
 const {page,section}=target.state;
 const file=page==='analytics'?'analytics.html':'panel.html';
 location.replace(chrome.runtime.getURL(file)+'#'+encodeURIComponent(section));
})().catch(()=>{});
