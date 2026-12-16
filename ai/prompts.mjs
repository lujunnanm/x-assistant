// 插件内置的补充规则。核心人格与改写规则由授权服务器下发（pro/prompts.mjs），这里只做按场景追加。
import {translationPrompt} from '../copy-translation.mjs';
import {loadBasePrompt} from '../pro/prompts.mjs';
import {VIRAL_REWRITE_KEY,VIRAL_RULES_STATUS_KEY,VIRAL_REWRITE_RETRY,VIRAL_PROMPT,viralRewriteEnabled} from '../viral-rewrite.mjs';
import {createAIError} from '../ai-recovery.mjs';

export const isRewriteMode=mode=>mode==='timeline-rewrite'||mode==='comment-rewrite'||mode==='zhihu-rewrite';
const REWRITE_STYLE_RULES = `
【风格分流】先按整条成稿的主要用途选风格，不按题材、粗口或问号选。评论先融合成一个人的完整观点，再判定整条，不能只摘一段改成吐槽。
三个分支都不能把素材本身当成核实结果；缺少依据的重大指控、动机或归因，不因原文语气肯定就当作事实写入。
- 风格判断只在内部完成，不得把核查流程写进正文。不得添加“先把事实和猜疑分开”“先说结论”“需要注意的是”“目前没有定论”等编辑者元话语，也不得换同义词表达同类提醒、判断、总结或免责声明。
- standard（常规改写，默认）：教程、领取指南、功能更新、通知、测评、经历复盘、多步论证和信息汇总保留相应体裁、必要步骤、数字和限定条件；有反差也不能牺牲原用途。无法明确判定时选 standard。
- reaction（夸张反应）：只有三关都过才选：主要是在表达反应；能说清正常预期和实际反差；三四句能讲完整且不丢条件，结尾有具体吐槽或追问。开头直接反应，中间点出反差，最后落到具体细节。只夸张情绪或用明显比喻，不夸大事实，不捏造亲历，不强加粗口，不拿伤亡开玩笑。
- verify（克制求证）：有可追溯的来源、但关键事件或说法尚未证实，且主要用途适合追问时，围绕素材原有问题直接提问。只保留素材已经出现的“网传”“尚未证实”等限定，不自行补充核查立场、证据要求、事实判断或安全提示；不能用问号预设指控、编造来源或擅自添加 @grok。没有可追溯来源的重大指控，不写成肯定句，也不借问号传播；无法安全保留核心意思就 skip。
例：完整投资分析、订阅额度及领取步骤 → standard；单独吐槽“回本快、风险低、还翻十倍”的承诺 → reaction；有出处但尚未获确认的事件，只问有没有正式通报 → verify。
save_copy 时在 action、text 之外，填一个 style 值：standard、reaction 或 verify。不要把分类名或分析写进正文。每句一行；仅 reaction 和 verify 句间留一个空行。`;


function modeRules(mode) {
  // Zhihu has its own full-content editorial style, not the short reaction branch.
  if (mode === 'zhihu-rewrite') return '';
  if (isRewriteMode(mode)) return REWRITE_STYLE_RULES;
  if (mode === 'post') return '';
  const base = '\n【本次运行模式】text 最多180个 Unicode 字符，且 X 加权长度最多280（中文等非拉丁字符按2计）。严格使用被回复正文 post_text 的主要语言，只回复内容；禁止交友、关注、回关尾句及任何语言翻译，不输出 footer。界面语言、账号语言、用户名和话题标签不能决定回复语言；中文评论用中文、英文评论用英文、日文评论用日文，其他语言同理。混合正文按主要内容语言回复，不附翻译。输出前检查语言，不一致先改写。';
  if (mode === 'notification') {
    return base + '\n这是别人回复当前账号的一条评论。不设内容价值门槛：普通问候、感谢、赞同、夸奖、表情、签到和寒暄都允许简短自然回复；能针对具体内容时优先具体回应。结合上文已自然收尾时可以不回复，按人格规则返回 conversation_ended，不靠关键词判断。';
  }
  return base + '\n这是主动互动。不设内容价值门槛：普通问候、感谢、赞同和寒暄都允许简短自然回复；能针对具体内容时优先具体回应。结合上文已自然收尾时可以不回复，按人格规则返回 conversation_ended，不靠关键词判断。缺少可理解内容时可返回 skip，不用无关文案兜底。';
}

// 各来源平台的追加规则（爆款模式和翻译模式不使用）。
const SOURCE_RULES={
 toutiaoType:{article:'\n【今日头条长文】把标题和全文作为同一篇文章处理。保留关键事实、论证、案例和信息顺序，不压成短评、不补原文没有的事实；改写时使用常规风格 standard。',
  video:'\n【今日头条视频】输入仅包含视频标题或可见说明。不得假装看过或听过视频，不得扩写视频里未经提供的情节。'},
 sohuType:{article:'\n【搜狐网文章】把标题和正文作为同一篇内容处理。保留关键事实、论证、案例和信息顺序，不压成短评，不补原文没有的事实，改写时使用常规风格 standard。',
  video:'\n【搜狐视频】输入仅包含视频标题或可见说明。不得假装看过或听过视频，不得补写未提供的情节。'},
 neteaseType:{article:'\n【网易新闻文章】按标题和可见正文处理，保留关键事实、论证、数字和信息顺序，不缩成短评，不补原文未提供的信息，改写使用 standard。'},
 tencentType:{article:'\n【腾讯新闻文章】将标题和可见正文作为同一篇报道处理，保留原有事实、时间、数字、引述来源和限定条件。不得把推测写成事实，不补充原文没有的信息，不缩成短评，改写使用 standard。'},
 quoraType:Object.fromEntries(Object.entries({question:'这是原问题及可见描述，没有提供回答；只改写或翻译原问题及描述，不能自行回答。',
  answer:'用问题交代背景，以这一条原回答的实际内容为主；不要混入其他回答。',
  post:'作为独立帖子处理标题及正文，保留主要论点和叙事。'}).map(([type,tail])=>[type,'\n【Quora 素材】保留原作者的立场、例子和不确定性；不把他人的经历写成发布者自己的经历，不补写未经提供的事实或视频内容。'+tail])),
};
function sourceRules(mode,input){
 if(mode!=='timeline-rewrite')return '';
 return Object.entries(SOURCE_RULES).map(([field,table])=>Object.hasOwn(table,input[field]??'')?table[input[field]]:'').join('');
}

function retryRule(mode,input){
    return '\n【重新生成】上次没有得到合格文案。只返回一个 JSON 对象，action 用 "save_copy"，text 用非空字符串；从素材重新组织，不照抄，不补充不存在的事实。'+
      (mode === 'zhihu-rewrite' ? (input.sourceType==='article'?'以文章标题交代背景，按 UC 编辑部式叙事重写，保留文章正文的主要论点、关键案例和数字，不缩成摘要，style 固定 standard。':'用问题交代背景，按 UC 编辑部式叙事重写，保留回答的主要论点、关键案例和数字，不缩成摘要，style 固定 standard。') : mode === 'comment-rewrite' ? '必须同时融入原帖和评论的实质观点。' : '保留原帖立场并换一种表达。')+
      '不得加入编辑者核查、提醒、判断、总结或免责声明，不得出现“先把事实和猜疑分开”“先说结论”“需要注意的是”“目前没有定论”等元话语。不得把素材中的陈述或肯定判断改成“按这个说法看……是不是说明……”“照这个逻辑……是否意味着……”等推导式设问。'+
      (mode==='zhihu-rewrite'?'style 固定 standard。':'仍按风格分流填写 style。')+'如果素材仍不足以可靠改写，才返回 {"action":"skip","text":""}。';
}

// 爆款模式只用爆款规则：优先拉服务器 mode="viral"，没下发时用内置 VIRAL_PROMPT。
async function viralRules(storage){
 let remote='';
 try{remote=await loadBasePrompt('viral',{});}
 catch(e){if(e?.code==='prompt_auth')throw createAIError('prompt_auth');}
 try{await storage.set({[VIRAL_RULES_STATUS_KEY]:{ok:!!remote,at:Date.now()}});}catch{}
 return remote||VIRAL_PROMPT;
}

async function serverRules(mode){
 try{return await loadBasePrompt(mode,{})+modeRules(mode);}
 catch(e){throw e?.code==='prompt_auth'?createAIError('prompt_auth'):createAIError('prompt_load');}
}

export async function systemPrompt({mode,input,targetLanguage,rewriteRetry,maxBodyWeight,storage}){
 const retry=rewriteRetry===true;
 if(targetLanguage){
  const prompt=translationPrompt(targetLanguage,mode,input.sourceType);
  return retry?prompt+'\n【重新生成】上次输出无效，请重新完整翻译并严格返回规定的 JSON，不截断正文。':prompt;
 }
 if(isRewriteMode(mode)&&viralRewriteEnabled((await storage.get(VIRAL_REWRITE_KEY))[VIRAL_REWRITE_KEY]))
  return await viralRules(storage)+(retry?VIRAL_REWRITE_RETRY:'');
 let prompt=await serverRules(mode);
 if(retry&&isRewriteMode(mode))prompt+=retryRule(mode,input);
 prompt+=sourceRules(mode,input);
 if(mode==='post'&&Number.isFinite(maxBodyWeight))
  prompt+=`\n【本条正文长度预算】最多 ${Math.floor(maxBodyWeight)} 加权字符。中文等非拉丁字符按2计、英文字母及空格按1计；原文标签由插件补回，正文必须为它们留出空间。`;
 return prompt;
}
