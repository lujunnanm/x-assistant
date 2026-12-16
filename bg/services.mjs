// Long-lived collaborators: the work-tab supervisor and the outward action gate.
import {createManagedService} from '../managed-service.mjs';
import {createActionGate,ACTION_GATE_KEY} from '../action-gate.mjs';
import {prepareWorkerRepair} from '../worker-repair.mjs';
import {KEYS} from '../state.mjs';
import {K,read,write} from './context.mjs';
import {getEligiblePostingRows} from './copies.mjs';
import {retireMissingRun,expireFollowbackReview,expireInteractionReview,quarantineStoppedMention} from './ledgers.mjs';

export const managed=createManagedService({
 read,write,tabs:chrome.tabs,alarms:chrome.alarms,runtimeFor:module=>read(KEYS[module]),retireMissingRun,prepareWorkerRepair,expireFollowbackReview,expireInteractionReview,quarantineStoppedMention,
 beforeWorkerRestart:async(tab,account,{module})=>{
  let snapshot={at:Date.now(),module,account,tabId:tab.id,url:tab.url};
  try{
   const result=await Promise.race([chrome.scripting.executeScript({target:{tabId:tab.id},func:()=>({
    drafts:[...document.querySelectorAll('[contenteditable="true"]')].map(e=>e.innerText||e.textContent||'').filter(Boolean),
    hasAttachments:!!document.querySelector('[data-testid="attachments"],[data-testid="pollCreator"]')
   })}),new Promise((_,reject)=>setTimeout(()=>reject(Error('工作页快照超时')),5000))]);snapshot={...snapshot,...result[0]?.result};
  }catch(e){snapshot.readError=e.message;}
  const key='xAssistantRestartSnapshotsV1',saved=await read(key)||[];
  await write(key,[...saved,snapshot].slice(-20));
 },
 canRecoverPosting:async run=>{const gate=await read(ACTION_GATE_KEY);return !gate?.holder&&(!run.submittedAt||run.receipt?.kind==='confirmed');},
 postingReady:async()=>!!(await getEligiblePostingRows()).length
});

export const actionGate=createActionGate({
 read:async()=>{
  const state=await read(ACTION_GATE_KEY)||{};
  if(state.version===1)return state;
  // One-time migration input from pre-v1 gates.
  const runtimes=await Promise.all(['posting','interaction','notifications'].map(async module=>[module,await read(KEYS[module])]));
  return {...state,legacyFollowCooldown:await read(K.LEGACY_FOLLOW_COOLDOWN)||{},runtimes:Object.fromEntries(runtimes)};
 },
 write:state=>write(ACTION_GATE_KEY,state)
});
