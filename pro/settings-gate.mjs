// card.mjs validates the embedding session before importing this module.
// The free shell never waits for a license or checkout response.
import {initPanelTier} from '../panel/tier.mjs';
const shell=document.querySelector('.workspace');
try{
 await import('../panel/main.js');
 shell.hidden=false;shell.inert=false;
 initPanelTier();
 // The guide also reads data-tier on load if the status returned first.
 import('./api-guide.mjs').catch(()=>console.warn('AI 设置引导暂不可用'));
}catch(error){
 document.getElementById('device-gate').hidden=false;
 document.getElementById('device-refresh').onclick=()=>location.reload();
 console.error(error);
}
