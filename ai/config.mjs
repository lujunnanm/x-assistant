// 每个任务单独选择 DeepSeek 模型与思考模式，按浏览器保存。
// 模型与参数依据 https://api-docs.deepseek.com （2026-12 核对）：
//   模型 deepseek-flash / deepseek-v4-pro；thinking.type 开关；reasoning_effort 取 low / high / max。
export const AI_CONFIG_KEY='dengshenAiConfigV2';
export const AI_MODELS_KEY='dengshenAiModelsV1';          // 验证密钥时从 /models 读到的模型列表
export const AI_LAST_CALL_PREFIX='dengshenAiLastCallV1:'; // 每个任务最近一次调用的结果
export const LEGACY_THINKING_KEY='dengshenAiThinkingV1';  // 5.0 的思考设置，只读，用于升级迁移

export const DEFAULT_MODEL='deepseek-flash';
export const MODELS=Object.freeze({
 'deepseek-flash':Object.freeze({name:'Flash（V4.1）',note:'快、便宜，能看图',vision:true}),
 'deepseek-v4-pro':Object.freeze({name:'V4 Pro',note:'推理更强，价格约 3–4 倍，不能看图',vision:false}),
});
// 已下线但接口仍接受的旧名称，不在下拉框里提供。
const RETIRED=new Set(['deepseek-v4-flash','deepseek-v4-flash-vision-exp','deepseek-chat','deepseek-reasoner']);

export const THINKING=Object.freeze({
 off:Object.freeze({label:'关闭',note:'最快最省',timeout:null}),
 low:Object.freeze({label:'低',note:'稍慢',timeout:120000}),
 high:Object.freeze({label:'高',note:'明显变慢',timeout:180000}),
 max:Object.freeze({label:'最高',note:'1–4 分钟',timeout:240000}),
});

export const TASKS=Object.freeze({
 posting:Object.freeze({label:'「+」改写和翻译',note:'点「+」把内容改写后存进文案库。自动发帖直接发原文，不调用 AI。',thinking:'max'}),
 interaction:Object.freeze({label:'互动',note:'主动在别人的帖子下回复。',thinking:'off'}),
 notifications:Object.freeze({label:'回帖',note:'回复别人给你的评论。',thinking:'off'}),
 workbench:Object.freeze({label:'AI 工作台',note:'选题、写稿、风格蒸馏。',thinking:'off'}),
});

const all=(model,thinking)=>({model,thinking});
export const PRESETS=Object.freeze({
 fast:Object.freeze({label:'省钱快速',note:'全部用 Flash，「+」只开低思考',
  config:{posting:all(DEFAULT_MODEL,'low'),interaction:all(DEFAULT_MODEL,'off'),notifications:all(DEFAULT_MODEL,'off'),workbench:all(DEFAULT_MODEL,'off')}}),
 standard:Object.freeze({label:'默认',note:'和 5.0 一样：「+」最高思考，回复不思考',
  config:{posting:all(DEFAULT_MODEL,'max'),interaction:all(DEFAULT_MODEL,'off'),notifications:all(DEFAULT_MODEL,'off'),workbench:all(DEFAULT_MODEL,'off')}}),
 quality:Object.freeze({label:'质量优先',note:'「+」用 Pro 最高思考，回复开低思考，费用最高',
  config:{posting:all('deepseek-v4-pro','max'),interaction:all(DEFAULT_MODEL,'low'),notifications:all(DEFAULT_MODEL,'low'),workbench:all('deepseek-v4-pro','high')}}),
});

export const isModelId=value=>typeof value==='string'&&/^[A-Za-z0-9._-]{1,60}$/.test(value);
export const modelInfo=id=>MODELS[id]||{name:id,note:'新模型，能力未知（按不能看图处理）',vision:false};

// 下拉框的模型清单：接口返回过列表就以它为准，否则用内置的两个。
export function selectableModels(listed,current){
 const ids=Array.isArray(listed)&&listed.length?listed.filter(id=>isModelId(id)&&!RETIRED.has(id)):Object.keys(MODELS);
 return [...new Set([...ids,...(current?[current]:[])])];
}

const legacyConfig=thinking=>Object.fromEntries(Object.entries(TASKS).map(([task,{thinking:fallback}])=>
 [task,{model:DEFAULT_MODEL,thinking:Object.hasOwn(THINKING,thinking?.[task])?thinking[task]:fallback}]));

export function normalizeConfig(value,legacy){
 const base=legacyConfig(legacy);
 if(value&&typeof value==='object')for(const task of Object.keys(TASKS)){
  const entry=value[task];
  if(isModelId(entry?.model))base[task].model=entry.model;
  if(Object.hasOwn(THINKING,entry?.thinking))base[task].thinking=entry.thinking;
 }
 return base;
}

export async function readConfig(storage=globalThis.chrome?.storage?.local){
 try{
  const data=await storage.get([AI_CONFIG_KEY,LEGACY_THINKING_KEY]);
  return normalizeConfig(data[AI_CONFIG_KEY],data[LEGACY_THINKING_KEY]);
 }catch{return legacyConfig();}
}

// DeepSeek 路由 → 任务。
export function taskFor(mode){
 if(mode==='reply')return 'interaction';
 if(mode==='notification')return 'notifications';
 return 'posting'; // timeline-rewrite / comment-rewrite / zhihu-rewrite / post
}

// 实际用哪个模型：选中的模型不能看图而这次带图时，本次改用默认模型。
export function planCall(config,task,{hasImages=false}={}){
 const {model,thinking}=config[task];
 const fallback=hasImages&&!modelInfo(model).vision;
 return {task,model:fallback?DEFAULT_MODEL:model,thinking,...(fallback?{fallbackFrom:model}:{})};
}

// 思考越深，单次请求越久。关闭时返回 null，沿用调用方原来的超时。
export const thinkingTimeout=level=>THINKING[level]?.timeout??null;
