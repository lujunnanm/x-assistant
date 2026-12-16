// Unfinished receipts belong to the extension origin only, not sync or content-script storage.
// The tab handle is deliberately session-only: Chromium may reuse tab IDs on restart.
export function receiptStore(session) {
 let db;
 function open(){
  if(!db)db=new Promise((resolve,reject)=>{
   const r=indexedDB.open('dengshen-waffo-30d-v1',1);
   r.onupgradeneeded=()=>r.result.createObjectStore('payment');
   r.onerror=()=>reject(r.error);
   r.onsuccess=()=>resolve(r.result);
  }).catch(e=>{db=null;throw e;});
  return db;
 }
 async function run(op){
  const conn=await open();
  return new Promise((resolve,reject)=>{
   const tx=conn.transaction('payment','readwrite');
   const r=op(tx.objectStore('payment'));
   tx.oncomplete=()=>resolve(r.result);
   tx.onabort=()=>reject(tx.error);
  });
 }
 return {
  async get(key){
   const entry=await run(s=>s.get(key));
   if(entry?.ticket){
    const tab=(await session.get(key))[key];
    if(tab?.ref===entry.ticket.ref)entry.tabId=tab.tabId;
   }
   return {[key]:entry};
  },
  async set(data){
   const [key,entry]=Object.entries(data)[0],{tabId,...safe}=entry;
   await run(s=>s.put(safe,key));
   if(Number.isInteger(tabId)&&entry.ticket)await session.set({[key]:{ref:entry.ticket.ref,tabId}});
   else await session.remove(key);
  },
  async remove(key){await run(s=>s.delete(key));await session.remove(key);}
 };
}
