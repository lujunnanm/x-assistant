// One slot per distinct comment on an original, including uncertain submissions.
(()=>{
 const LIMIT=10, slots=new Set(['confirmed','previously_processed','in_flight','unknown']);
 const id=x=>typeof x==='string'&&/^\d{1,20}$/.test(x);
 function used(root,records={},claims={},observed=[]){
  records=records||{};claims=claims||{};
  const result=new Set();
  const add=k=>{if(id(k)&&k!==root&&!(claims[k]?.rootId===root&&claims[k]?.followerExempt===true))result.add(k);};
  for(const k of Array.isArray(observed)?observed:[])add(k);
  for(const [k,r] of Object.entries(records))if(r?.rootId===root&&slots.has(r.status))add(k);
  for(const [k,r] of Object.entries(claims))if((r?.rootId||r?.deferred?.root)===root&&slots.has(r.status))add(k);
  return result;
 }
 globalThis.XAssistantReplyQuota={LIMIT,used,id};
})();
