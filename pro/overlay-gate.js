// Keep the X dashboard and free tools visible independently of PRO status.
(()=>{
 const root=document.getElementById('x-assistant-float');
 if(!root)return;
 const memberUI=globalThis.XAssistantRuntime.memberUI;
 memberUI.subscribe(()=>{
  const tier=memberUI.paid()?'active':'locked';
  if(root.dataset.license!==tier)root.dataset.license=tier;
  globalThis.XAssistantConsole?.render();
 });
})();
