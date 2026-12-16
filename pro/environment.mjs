export const LICENSE_API="https://ds801-waffo-live-43nur.lujunnanm.workers.dev";
export const PAY_HOSTS=Object.freeze(["checkout.waffo.ai","pancake.waffo.ai"]);

export const PRODUCT_ID="PROD_2O7QAJeSkRHcNTkwBhkzH5";
export const TRIAL_PRODUCT='PROD_1TsFix5Xv7O4oT2Czoowcp';
export const SUB_PRODUCT='PROD_4DaCzctbrFDhdpBrTgUe3w';
// A provider response cannot invent a price, silently convert currencies,
// substitute a subscription or replace the merchant's product.
const offers=Object.freeze([
 {id:'pro-30d-cny',currency:'CNY',cents:9900,days:30},
 {id:'pro-30d-usd',currency:'USD',cents:1499,days:30},
 {id:'test-usd-1',currency:'USD',cents:100,days:1},
 {id:'pro-monthly',currency:'USD',cents:1299,days:30,billing:'monthly'},
].map(Object.freeze));
export const planFor=id=>offers.find(item=>item.id===id);
export const skuFor=p=>p?.billing==='monthly'?SUB_PRODUCT:p?.days===1?TRIAL_PRODUCT:PRODUCT_ID;
export const expectedPlan=p=>{
 const plan=planFor(p?.id);
 return !!plan&&p.currency===plan.currency&&p.cents===plan.cents&&p.days===plan.days&&
  p.billing===plan.billing&&p.url===undefined&&(p.productId===undefined||p.productId===skuFor(plan));
};
export const expectedCatalog=plans=>Array.isArray(plans)&&plans.length===offers.length&&
 offers.every((offer,i)=>expectedPlan(plans[i])&&offer.id===plans[i].id);
export const MEMBER_API='https://dengshen-browser-license.lujunnanm.workers.dev';
