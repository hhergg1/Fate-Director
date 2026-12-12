import { checkItemEligibility } from './contextProbe.js';
import { getDecisionConfig, isDecisionAvailable, scoreCandidates } from './decisionGateway.js';
import {
  extractCleanedContext,
  readCharacterAnchors,
  buildSkeletonCatalog,
  buildModuleCatalog,
} from './storyArcContext.js';

const MICRO_DIM_IDS = new Set(['V05', 'V07', 'V08', 'V09']);
const MACRO_DIM_IDS = new Set(['V01', 'V04', 'V10', 'V11']);
const FALLBACK_BEATS = ['起势', '承接', '转折', '高潮', '余韵'];
const DEFAULT_CONTEXT_LAYERS = 20;

const STAGE_INIT_SYSTEM_PROMPT = `你是沉浸式 Roleplay 的【场记与选库策划】。你只做三件事：
① 用一句话判断当前所处的场景、氛围与关系状态；
② 用一句话标明最近刚演完、绝对不能再重演的事（already_happened，防止下一步逻辑开倒车）；
③ 从给定的真实聊天记录中，捞出 0~3 条已经真实发生、尚未彻底消化完的微小线头。严禁编造任何未在对话中出现过的物件、事件、约定或情绪；
④ 从给定目录中选 1 套叙事骨架 + 2~3 个主模块 + 1 个可选异质调剂模块。

严格只输出以下标签结构（禁止 JSON、禁止 Markdown 围栏、禁止任何解释或思考内容）：
<arc_init>
<scene>一句话概括当前所处状态</scene>
<atmosphere>当前氛围底色</atmosphere>
<relationship>主要角色与玩家的关系状态</relationship>
<already_happened>一句话标明最近刚演完的事（禁止下一步重演）</already_happened>
<hooks>真实线头1 | 真实线头2（无则填 none）</hooks>
<skeleton_id>sk_xxx</skeleton_id>
<primary_modules>M05 | M08 | M12</primary_modules>
<spice_module>M06（关闭掺杂填 none）</spice_module>
<reason>一句话选库理由</reason>
</arc_init>

硬性纪律：
1. already_happened 必须是最近 1~2 轮真实发生过的桥段，不超过 35 字。
2. hooks 必须能在最近对话原文中找到依据，只写真实出现过的线头，每条不超过 35 字。
3. 只允许从输入目录中选择存在的 ID，禁止自造 ID；若输入标注了上一幕已用骨架，必须换一套不同骨架。
4. 若用户指定了主题，骨架与模块必须优先服务该主题的自然落地。
5. 若角色气质严肃/优雅/体面，避免把明显违背角色体面或智商的搞笑词强塞；M02 活人毛边仅作低优先级日常调味，优先选能推动空间转移、信息交锋、人际事件的高推力 M 模块。`;

const STAGE_ACT_SPINE_SYSTEM_PROMPT = `你是顶级动画与长线 Roleplay 的【宏观剧情架构师】。你的任务是为当前这一幕规划 4 节（短剧可为 3 节）极具推进力的「宏观局势脊梁」。

【六条铁律】
1. **只定局势位移，严禁写同人剧本**：每一节的 <goal> 只定义“要把局势从什么状态推向什么状态、引入什么外部变量或互动杠杆”；绝对禁止凭空发明不存在的具体道具/衣物/食物，绝对禁止替任何角色写一句具体台词，绝对禁止代写玩家动作。把 100% 的具象描写权留给主模型！
2. **禁止开倒车**：严格避开 <already_happened> 中已经发生过的桥段，第 1 节必须直接承接当前最新状态往下推（例如小谎已经撒完，第 1 节就直接推进到走出当前空间或面对外部追问，绝不重新“埋下第一个小谎”）。
3. **强因果链与空间/情绪流动**：4 节之间必须有清晰的状态跃迁（如：打破原地打转 → 外部/群像催化升级 → 冲突或喜剧撞车高点 → 退潮回温与留钩），拒绝 4 节全在同一个房间原地调情。
4. **精选事件杠杆**：每节从给定的 E1~E20 候选词中精选 2 个最能撬动局势的编号（<vectors>E3 | E14</vectors>），不要拿模块大名充数。
5. **明确可判定的过节判据**：每节 <exit> 必须写清一个客观可观测的推进里程碑（如“离开当前房间进入公共区并与熟人碰面”），供后续节拍裁判精准判断是否过节。
6. **终幕/连载区分**：若标记为最终幕，第 4 节需收束核心主题；若为无限连载/非终幕，第 4 节在完成本幕情绪回温的同时留出自然衔接下一幕的余地。

严格按以下标签输出（含 3~4 个 <node> 块）：
<act_spine>
<arc_title>本幕短名（≤14字）</arc_title>
<act_premise>本幕核心局势走向（≤60字）</act_premise>
<node>
<stage>本节阶段名（≤10字）</stage>
<vectors>E3 | E14</vectors>
<hook>H1 或 none</hook>
<goal>60~110字宏观局势推进命题（零虚构道具、零台词、零代写玩家，写成完整句子）</goal>
<exit>≤60字明确可判定的过节里程碑</exit>
</node>
</act_spine>`;

const STAGE_JUDGE_SYSTEM_PROMPT = `你是 Roleplay 的【精准节拍裁判】。对照当前节的 <exitCriteria> 里程碑，仅阅读最新 2 轮正文，判断故事链下一步动作：
- STAY：里程碑尚未达成，当前局势推进还没演透，适合继续留在本节。
- ADVANCE：最新正文已经自然达成 <exitCriteria>，或出现顺滑转向下一节的契机，适合立刻切节。
- WRAP：玩家明显已经收场、睡去或彻底转向无关话题，适合自然结束本条故事链。
同时检查最新 2 轮对话中是否新冒出 1 个值得后续回收的真实细节线头（严禁编造，无则填 none）。

严格按标签输出：
<pacing_judge>
<decision>STAY 或 ADVANCE 或 WRAP</decision>
<reason>≤20字判断理由</reason>
<new_hook>≤30字真实新线头 或 none</new_hook>
</pacing_judge>`;

const STAGE_NODE_REROLL_SYSTEM_PROMPT = `你是 Roleplay 的【单节即兴重编师】。只重写当前这一幕中的“当前这一节”，严禁改动其他节，也严禁改变整个故事链的主题与幕数。

【硬性纪律】
1. 只定局势位移，严禁写同人剧本：禁止发明具体道具/衣物/食物，禁止替角色写具体台词，禁止代写玩家动作。
2. 必须从给定的 E1~E12 真实事件杠杆中精选 2 条编号（写成 <vectors>E3 | E9</vectors>），禁止自造编号、禁止拿模块名充数。
3. 新一节必须承接 <already_happened> 与当前最新场景，禁止开倒车重演已发生桥段。
4. 必须保留真实的场记诊断与真实伏笔池，只换事件推力与局势目标。
5. 新的 <goal> 写 60~110 字完整句子；<exit> 写 ≤60 字可观测里程碑；<stage> ≤10 字。严禁硬截断中文句子。
6. 若角色气质严肃/优雅/体面，避免强塞违背体面或智商的搞笑词；优先推动空间转移、信息交锋、人际事件。

严格只输出以下标签结构（禁止 JSON、禁止 Markdown、禁止解释）：
<node_weave>
<stage>本节阶段名</stage>
<vectors>E3 | E9</vectors>
<goal>60~110字宏观局势推进命题</goal>
<exit>≤60字可判定过节里程碑</exit>
</node_weave>`;

function pickRandom(arr, rng = Math.random) {
  if (!Array.isArray(arr) || arr.length === 0) return null;
  return arr[Math.floor(rng() * arr.length)];
}

function sampleUnique(arr, count, rng = Math.random) {
  const pool = Array.isArray(arr) ? [...arr] : [];
  const picked = [];
  while (pool.length > 0 && picked.length < count) {
    const idx = Math.floor(rng() * pool.length);
    picked.push(pool.splice(idx, 1)[0]);
  }
  return picked;
}

function clampNumber(value, min, max, fallback) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

/**
 * 通用前置清洗：剥离 <think>/<thought>（含未闭合思考块）。
 * 若存在未闭合思考块，但后面紧跟目标标签，则直接从目标标签开始截取。
 */
export function stripThinking(rawText) {
  let text = String(rawText ?? '');
  text = text
    .replace(/<think\b[^>]*>[\s\S]*?<\/think>/gi, '')
    .replace(/<thought\b[^>]*>[\s\S]*?<\/thought>/gi, '');

  const unclosed = text.search(/<(?:think|thought)\b[^>]*>/i);
  if (unclosed !== -1) {
    const after = text.slice(unclosed);
    const target = after.match(/<(arc_init|node_weave|pacing_judge)\b/i);
    if (target && typeof target.index === 'number') {
      text = after.slice(target.index);
    } else {
      text = text.replace(/<\/?(?:think|thought)\b[^>]*>/gi, '');
    }
  }
  return text;
}

function cleanField(value) {
  return String(value ?? '').replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
}

/**
 * 仅作极端防失控上限（260字），优先在最近的中文标点处安全收尾，绝不拦腰切断词语。
 */
function safeTextCap(value, max = 260) {
  const text = String(value ?? '').trim();
  if (text.length <= max) return text;
  const head = text.slice(0, max);
  const punctuations = ['。', '！', '？', '；', '…', '，', '、', '：', ':'];
  let cutAt = -1;
  for (const mark of punctuations) {
    cutAt = Math.max(cutAt, head.lastIndexOf(mark));
  }
  if (cutAt >= Math.max(40, Math.floor(max * 0.5))) return head.slice(0, cutAt + 1).trim();
  return head.trim();
}

function extractTag(text, tag) {
  const escaped = String(tag).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(`<${escaped}\\b[^>]*>([\\s\\S]*?)(?:</${escaped}>|(?=<[a-z_][a-z0-9_]*\\b)|$)`, 'i');
  const match = String(text ?? '').match(re);
  return match ? match[1].trim() : '';
}

function splitList(value) {
  return String(value ?? '')
    .split(/[\n|｜]+/)
    .map((item) => cleanField(item))
    .filter(Boolean);
}

function makeParseError(message, code = 'TAG_PARSE', raw = '') {
  const err = new Error(message);
  err.code = code;
  err.rawPreview = String(raw || '').slice(0, 4000);
  return err;
}

function repairJsonStringNewlines(text) {
  let out = '';
  let inString = false;
  let escaped = false;
  for (const ch of text) {
    if (!inString) {
      if (ch === '"') inString = true;
      out += ch;
      continue;
    }
    if (escaped) {
      out += ch;
      escaped = false;
    } else if (ch === '\\') {
      out += ch;
      escaped = true;
    } else if (ch === '"') {
      out += ch;
      inString = false;
    } else if (ch === '\n') {
      out += '\\n';
    } else if (ch === '\r') {
      out += '\\r';
    } else if (ch === '\t') {
      out += '\\t';
    } else {
      out += ch;
    }
  }
  return out;
}

function tryParseLooseJson(rawText) {
  const cleaned = stripThinking(rawText).replace(/```(?:json)?/gi, '').replace(/```/g, '').trim();
  const start = cleaned.indexOf('{');
  const end = cleaned.lastIndexOf('}');
  if (start === -1 || end <= start) return null;
  const candidate = cleaned.slice(start, end + 1);
  const variants = [
    candidate,
    repairJsonStringNewlines(candidate).replace(/,\s*([}\]])/g, '$1'),
  ];
  for (const variant of variants) {
    try {
      const parsed = JSON.parse(variant);
      if (parsed && typeof parsed === 'object') return parsed;
    } catch {
      // try next variant
    }
  }
  return null;
}

export function parseCustomHeaders(raw) {
  const result = {};
  const text = String(raw || '').trim();
  if (!text) return result;

  if (text.startsWith('{')) {
    try {
      const obj = JSON.parse(text);
      if (obj && typeof obj === 'object' && !Array.isArray(obj)) {
        for (const [k, v] of Object.entries(obj)) {
          const key = String(k).trim();
          const val = String(v ?? '').replace(/[\r\n]+/g, ' ').trim();
          if (key && /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/.test(key) && val !== '') {
            result[key] = val;
          }
        }
        return result;
      }
    } catch {
      // fall through
    }
  }

  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#') || trimmed.startsWith('//')) continue;
    const colonIdx = trimmed.indexOf(':');
    if (colonIdx <= 0) continue;
    const key = trimmed.slice(0, colonIdx).trim();
    const val = trimmed.slice(colonIdx + 1).replace(/[\r\n]+/g, ' ').trim();
    if (key && /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/.test(key) && val !== '') {
      result[key] = val;
    }
  }
  return result;
}

export function listAvailableProfiles(host) {
  try {
    const cm = host?.extensionSettings?.connectionManager;
    if (cm && Array.isArray(cm.profiles)) {
      return cm.profiles
        .filter((p) => p && p.id)
        .map((p) => ({ id: p.id, name: p.name || p.model || p.id, model: p.model || '' }));
    }
    if (cm && cm.profiles && typeof cm.profiles === 'object') {
      return Object.values(cm.profiles)
        .filter((p) => p && p.id)
        .map((p) => ({ id: p.id, name: p.name || p.model || p.id, model: p.model || '' }));
    }
  } catch {
    // ignore
  }
  return [];
}

export function resolveArcModules(chatState, runtimeData, globalSettings, probe, customModuleIds = null) {
  const map14to28 = runtimeData?.diceAndPresets?.map14to28 || {};
  const allMods = runtimeData?.storyArcVectors?.modules || [];
  const modById = new Map(allMods.map((m) => [m.id, m]));

  const candidateIds = [];
  if (Array.isArray(customModuleIds) && customModuleIds.length > 0) {
    candidateIds.push(...customModuleIds);
  } else {
    const blocks = chatState?.blocks || {};
    const active14 = Object.entries(blocks)
      .filter(([, st]) => st === 'x1' || st === 'x2')
      .map(([id]) => id);
    const source14 = active14.length > 0 ? active14 : ['life_friction', 'human_quirk', 'slice_vibe'];
    for (const id14 of source14) {
      for (const m28 of map14to28[id14] || []) {
        if (!candidateIds.includes(m28)) candidateIds.push(m28);
      }
    }
  }

  const eligible = candidateIds
    .map((id) => modById.get(id))
    .filter((m) => m && checkItemEligibility(m, probe, globalSettings));

  if (eligible.length > 0) return eligible;
  return ['M01', 'M02', 'M03']
    .map((id) => modById.get(id))
    .filter((m) => m && checkItemEligibility(m, probe, globalSettings));
}

function selectSkeleton(targetModules, runtimeData, globalSettings, probe, customSkeletonId = null, rng = Math.random) {
  const skeletons = runtimeData?.storyArcSkeletons?.skeletons || [];
  if (customSkeletonId) {
    const exact = skeletons.find((s) => s.id === customSkeletonId);
    if (exact && checkItemEligibility(exact, probe, globalSettings)) return exact;
  }

  const modIds = new Set((targetModules || []).map((m) => m.id));
  const eligible = skeletons.filter((s) => checkItemEligibility(s, probe, globalSettings));
  if (eligible.length === 0) return skeletons[0] || null;

  const preferred = eligible.filter((sk) => {
    if (modIds.has('M17') || modIds.has('M18')) return sk.id === 'sk_nsfw_wave';
    if (modIds.has('M15') || modIds.has('M16')) return sk.id === 'sk_edge_tension';
    if (modIds.has('M10') || modIds.has('M11') || modIds.has('M12')) {
      return ['sk_romance_slow', 'sk_classic_date', 'sk_misunderstanding_sweet'].includes(sk.id);
    }
    if (modIds.has('M06') || modIds.has('M07')) return ['sk_farce', 'sk_kisho'].includes(sk.id);
    if (modIds.has('M24') || modIds.has('M25')) return ['sk_mystery_onion', 'sk_boiling', 'sk_rashomon'].includes(sk.id);
    if (modIds.has('M19') || modIds.has('M20')) return ['sk_hero_journey', 'sk_combat_mind', 'sk_tournament'].includes(sk.id);
    if (modIds.has('M27')) return sk.id === 'sk_heist';
    return ['sk_kisho', 'sk_mirror', 'sk_bottle', 'sk_chekhov'].includes(sk.id);
  });

  return pickRandom(preferred.length > 0 ? preferred : eligible, rng);
}

function hasWriterApi(globalSettings, host) {
  const api = globalSettings?.writerApi || {};
  if (api.mode === 'mechanical') return false;
  if (api.mode === 'st_profile') return Boolean(api.profileId);
  return Boolean((api.profileId && host?.ConnectionManagerRequestService) || (api.endpoint && api.model));
}

function resolveTimeoutMs(globalSettings) {
  const value = globalSettings?.writerApi?.timeoutMs;
  if (value === undefined || value === null || value === '') return 90000;
  const raw = Number(value);
  if (!Number.isFinite(raw)) return 90000;
  if (raw <= 0) return 0;
  return Math.max(2000, Math.min(600000, raw));
}

function resolveMaxTokens(globalSettings, override = null) {
  const explicit = Number(override);
  if (Number.isFinite(explicit) && explicit > 0) return Math.floor(explicit);
  const configured = Number(globalSettings?.architect?.maxTokens);
  return Number.isFinite(configured) && configured > 0 ? Math.floor(configured) : 0;
}

function formatWriterError(err, timeoutMs) {
  if (!err) return '编剧调用失败';
  if (err.code === 'NO_API') return '未配置独立编剧API';
  if (err.code === 'MECHANICAL_ONLY') return '已设定纯机械组装';
  if (err.name === 'AbortError' || String(err.message).includes('timeout')) {
    return timeoutMs > 0 ? `请求超时(${Math.round(timeoutMs / 1000)}s)` : '请求超时';
  }
  if (String(err.message).startsWith('HTTP_')) return `HTTP ${String(err.message).replace('HTTP_', '')}`;
  return String(err.message || '网络请求失败').slice(0, 60);
}

function formatCustomHeadersAsYaml(raw) {
  const parsed = parseCustomHeaders(raw);
  const entries = Object.entries(parsed);
  if (entries.length === 0) return '';
  return entries.map(([k, v]) => `${k}: ${JSON.stringify(String(v))}`).join('\n');
}

function applyStCsrfHeaders(headers, host) {
  const out = { ...headers };
  try {
    const stHeaders = typeof host?.getRequestHeaders === 'function' ? host.getRequestHeaders() : null;
    if (stHeaders && typeof stHeaders === 'object') {
      for (const [k, v] of Object.entries(stHeaders)) {
        if (k.toLowerCase() === 'x-csrf-token' && v) {
          out[k] = v;
        }
      }
    }
  } catch { /* ignore */ }
  return out;
}

function isNetworkOrCorsFailure(err) {
  if (!err || err.name === 'AbortError') return false;
  const msg = String(err.message || err).toLowerCase();
  return err instanceof TypeError || msg.includes('failed to fetch') || msg.includes('networkerror') || msg.includes('cors');
}

function buildCorsHintError(detail) {
  const err = new Error(
    `${detail}。请任选其一解决：① 在 SillyTavern 的 config.yaml 设置 enableCorsProxy: true 并重启酒馆；② 将接口配置进酒馆 Connection Profile 后改选「酒馆已配 Connection Profile」`,
  );
  err.code = 'CORS_BLOCKED';
  return err;
}

async function sendWithCorsProxyFallback(f, url, { headers, body, signal }, host, corsProxyMode = 'auto') {
  const proxyUrl = `/proxy/${encodeURIComponent(url)}`;
  if (corsProxyMode === 'always') {
    const proxyRes = await f(proxyUrl, { method: 'POST', headers: applyStCsrfHeaders(headers, host), body, signal });
    if (proxyRes.status === 404 || proxyRes.status === 403) {
      throw buildCorsHintError(`酒馆 /proxy/ 未开启或被拒绝 (HTTP ${proxyRes.status})`);
    }
    return { res: proxyRes, viaProxy: true };
  }

  try {
    const res = await f(url, { method: 'POST', headers, body, signal });
    return { res, viaProxy: false };
  } catch (err) {
    if (!isNetworkOrCorsFailure(err) || corsProxyMode === 'never') {
      if (isNetworkOrCorsFailure(err)) throw buildCorsHintError('直连被浏览器跨域 (CORS) 或网络策略拦截 (Failed to fetch)');
      throw err;
    }
    try {
      const proxyRes = await f(proxyUrl, { method: 'POST', headers: applyStCsrfHeaders(headers, host), body, signal });
      if (proxyRes.status === 404 || proxyRes.status === 403) {
        throw buildCorsHintError(`浏览器跨域 (CORS) 拦截直连，且酒馆 /proxy/ 未开启 (HTTP ${proxyRes.status})`);
      }
      return { res: proxyRes, viaProxy: true };
    } catch (proxyErr) {
      if (proxyErr?.code === 'CORS_BLOCKED') throw proxyErr;
      throw buildCorsHintError('浏览器跨域 (CORS) 拦截直连，且转发 /proxy/ 失败');
    }
  }
}

async function callBypassRaw({ systemPrompt, userPrompt, maxTokens = null, ignoreMaxTokenLimit = false }, globalSettings, host, fetchImpl) {
  const api = globalSettings?.writerApi || {};
  const timeoutMs = resolveTimeoutMs(globalSettings);
  const effectiveMaxTokens = ignoreMaxTokenLimit ? 0 : resolveMaxTokens(globalSettings, maxTokens);
  const mode = api.mode || 'auto';
  const corsProxyMode = api.corsProxy || 'auto';

  if (mode === 'mechanical') {
    const err = new Error('mechanical_only');
    err.code = 'MECHANICAL_ONLY';
    throw err;
  }

  if ((mode === 'st_profile' || (mode === 'auto' && api.profileId)) && host?.ConnectionManagerRequestService?.sendRequest) {
    const controller = new AbortController();
    const timer = timeoutMs > 0 ? setTimeout(() => controller.abort(new Error('timeout')), timeoutMs) : null;
    try {
      const yamlHeaders = formatCustomHeadersAsYaml(api.customHeaders);
      const customOpts = {
        stream: false,
        extractData: true,
        includePreset: true,
        signal: controller.signal,
      };
      const overridePayload = yamlHeaders ? { custom_include_headers: yamlHeaders } : undefined;
      const request = host.ConnectionManagerRequestService.sendRequest(
        api.profileId,
        [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: userPrompt },
        ],
        effectiveMaxTokens > 0 ? effectiveMaxTokens : undefined,
        customOpts,
        overridePayload,
      );
      const resp = timeoutMs > 0
        ? await Promise.race([
          request,
          new Promise((_, reject) => {
            controller.signal.addEventListener('abort', () => reject(new Error('timeout')), { once: true });
          }),
        ])
        : await request;
      const content = typeof resp === 'string' ? resp : resp?.content || resp?.choices?.[0]?.message?.content || '';
      const profiles = listAvailableProfiles(host);
      const matched = profiles.find((p) => p.id === api.profileId);
      return { content, modelName: matched?.name || `Profile:${api.profileId}`, viaProxy: false };
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  if (!api.endpoint || !api.model) {
    const err = new Error('no_api_configured');
    err.code = 'NO_API';
    throw err;
  }

  const f = fetchImpl || globalThis.fetch;
  if (typeof f !== 'function') throw new Error('no_fetch_available');

  const controller = new AbortController();
  const timer = timeoutMs > 0 ? setTimeout(() => controller.abort(new Error('timeout')), timeoutMs) : null;

  try {
    const extraHeaders = parseCustomHeaders(api.customHeaders);
    const isGemini = mode === 'gemini' || api.endpoint.includes('generativelanguage.googleapis.com');
    if (isGemini) {
      const base = api.endpoint.replace(/\/$/, '');
      const url = base.includes(':generateContent')
        ? base
        : `${base}/models/${encodeURIComponent(api.model)}:generateContent`;
      const generationConfig = { temperature: 0.75 };
      if (effectiveMaxTokens > 0) generationConfig.maxOutputTokens = effectiveMaxTokens;
      const { res, viaProxy } = await sendWithCorsProxyFallback(
        f,
        url,
        {
          headers: { 'Content-Type': 'application/json', ...(api.apiKey ? { 'x-goog-api-key': api.apiKey } : {}), ...extraHeaders },
          body: JSON.stringify({
            systemInstruction: { parts: [{ text: systemPrompt }] },
            contents: [{ role: 'user', parts: [{ text: userPrompt }] }],
            generationConfig,
          }),
          signal: controller.signal,
        },
        host,
        corsProxyMode,
      );
      if (!res.ok) {
        const errBody = typeof res.text === 'function' ? await res.text().catch(() => '') : '';
        throw new Error(`HTTP_${res.status}${errBody ? ` ${errBody.slice(0, 120)}` : ''}`);
      }
      const json = await res.json();
      const content = json?.candidates?.[0]?.content?.parts?.[0]?.text || '';
      return { content, modelName: api.model, viaProxy };
    } else {
      const base = api.endpoint.replace(/\/$/, '');
      const url = base.endsWith('/chat/completions') ? base : `${base}/chat/completions`;
      const headers = { 'Content-Type': 'application/json', ...extraHeaders };
      if (api.apiKey) headers.Authorization = `Bearer ${api.apiKey}`;
      const body = {
        model: api.model,
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: userPrompt },
        ],
        temperature: 0.75,
      };
      if (effectiveMaxTokens > 0) body.max_tokens = effectiveMaxTokens;
      const { res, viaProxy } = await sendWithCorsProxyFallback(
        f,
        url,
        {
          headers,
          body: JSON.stringify(body),
          signal: controller.signal,
        },
        host,
        corsProxyMode,
      );
      if (!res.ok) {
        const errBody = typeof res.text === 'function' ? await res.text().catch(() => '') : '';
        throw new Error(`HTTP_${res.status}${errBody ? ` ${errBody.slice(0, 120)}` : ''}`);
      }
      const json = await res.json();
      const content = json?.choices?.[0]?.message?.content || '';
      return { content, modelName: api.model, viaProxy };
    }
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/**
 * 统一建筑师调用：不传 max_tokens（配置为 0 时不限制）、单次 90s 默认超时、
 * 返回前执行 stripThinking，避免 <think> 污染标签解析。
 */
async function callArchitectModel({ systemPrompt, userPrompt }, globalSettings, host, fetchImpl) {
  const res = await callBypassRaw({ systemPrompt, userPrompt }, globalSettings, host, fetchImpl);
  return {
    content: stripThinking(res.content || ''),
    rawContent: String(res.content || ''),
    modelName: res.modelName,
    viaProxy: Boolean(res.viaProxy),
  };
}

export async function testWriterConnection(globalSettings, host, fetchImpl = null) {
  const start = Date.now();
  const res = await callBypassRaw(
    { systemPrompt: '你是连通性测试助手，无论收到什么，都只回复两个字母：OK', userPrompt: '请只回复 OK', ignoreMaxTokenLimit: true },
    globalSettings,
    host,
    fetchImpl,
  );
  const hdrCount = Object.keys(parseCustomHeaders(globalSettings?.writerApi?.customHeaders)).length;
  return {
    ok: true,
    durationMs: Date.now() - start,
    modelName: res.modelName,
    viaProxy: Boolean(res.viaProxy),
    headerCount: hdrCount,
  };
}

function collectModuleIds(field, moduleCatalog) {
  const ids = new Set();
  const text = String(field ?? '');
  for (const match of text.matchAll(/\bM(?:0[1-9]|1[0-9]|2[0-8])\b/gi)) {
    ids.add(match[0].toUpperCase());
  }
  if (text) {
    for (const mod of moduleCatalog) {
      if (text.includes(mod.id) || (mod.name && text.includes(mod.name)) || (mod.familyName && text.includes(mod.familyName))) {
        ids.add(mod.id);
      }
    }
  }
  return Array.from(ids);
}

function matchSkeletonId(rawField, catalog, fullText, fallbackId = '') {
  const field = String(rawField ?? '').trim();
  if (!catalog.length) return '';
  if (field) {
    const exact = catalog.find((sk) => String(sk.id).toLowerCase() === field.toLowerCase());
    if (exact) return exact.id;
  }
  const idMatch = field.match(/sk_[a-z0-9_]+/i) || String(fullText ?? '').match(/sk_[a-z0-9_]+/i);
  if (idMatch) {
    const byId = catalog.find((sk) => String(sk.id).toLowerCase() === idMatch[0].toLowerCase());
    if (byId) return byId.id;
  }
  if (field) {
    const byTitle = catalog.find((sk) => sk.title && (field.includes(sk.title) || sk.title.includes(field)));
    if (byTitle) return byTitle.id;
  }
  if (fallbackId && catalog.some((sk) => sk.id === fallbackId)) return fallbackId;
  return catalog[0]?.id || '';
}

function normalizeHookText(text) {
  return cleanField(text)
    .replace(/^["'“”「」『』]+|["'“”「」『』]+$/g, '')
    .slice(0, 35);
}

function parseHooks(raw) {
  return splitList(raw)
    .map(normalizeHookText)
    .filter((text) => text && !/^(none|null|无|暂无|没有)$/i.test(text))
    .slice(0, 3);
}

function parseArcInitResponse(rawText, catalogs = {}) {
  const skeletonCatalog = Array.isArray(catalogs.skeletonCatalog) ? catalogs.skeletonCatalog : [];
  const moduleCatalog = Array.isArray(catalogs.moduleCatalog) ? catalogs.moduleCatalog : [];
  const spiceMix = catalogs.spiceMix || 'light';
  const stripped = stripThinking(rawText);
  if (stripped.trim().length < 5) {
    throw makeParseError('起链返回为空或过短', 'TAG_EMPTY', rawText);
  }

  const initMatch = stripped.match(/<arc_init\b[^>]*>([\s\S]*?)(?:<\/arc_init>|$)/i);
  const text = initMatch ? initMatch[1] : stripped;
  const hasTags = /<(?:scene|atmosphere|relationship|hooks|skeleton_id|primary_modules|spice_module|reason)\b/i.test(text);
  const json = hasTags ? null : tryParseLooseJson(stripped);
  const diag = json?.contextDiagnosis && typeof json.contextDiagnosis === 'object' ? json.contextDiagnosis : {};
  const sel = json?.selection && typeof json.selection === 'object' ? json.selection : {};
  const val = (tag) => cleanField(extractTag(text, tag));

  let hookTexts = parseHooks(val('hooks'));
  if (hookTexts.length === 0 && Array.isArray(diag.unresolvedHooks)) {
    hookTexts = diag.unresolvedHooks.map(normalizeHookText).filter(Boolean).slice(0, 3);
  }

  const skeletonRaw = val('skeleton_id') || cleanField(sel.skeletonId);
  const skeletonId = matchSkeletonId(skeletonRaw, skeletonCatalog, stripped, catalogs.defaultSkeletonId || '') || skeletonCatalog[0]?.id || '';

  const primaryTag = val('primary_modules');
  const jsonPrimary = Array.isArray(sel.primaryModuleIds) ? sel.primaryModuleIds.map((id) => String(id)).join(' | ') : '';
  const primarySource = primaryTag || jsonPrimary;
  const validModuleIds = new Set(moduleCatalog.map((m) => m.id));
  let primaryModuleIds = collectModuleIds(primarySource, moduleCatalog)
    .filter((id) => validModuleIds.has(id))
    .slice(0, 3);
  let fillCursor = 0;
  while (primaryModuleIds.length < 2 && fillCursor < moduleCatalog.length) {
    const id = moduleCatalog[fillCursor].id;
    if (!primaryModuleIds.includes(id)) primaryModuleIds.push(id);
    fillCursor += 1;
  }

  const spiceRaw = val('spice_module') || cleanField(sel.spiceModuleId);
  const spiceCandidates = collectModuleIds(spiceRaw, moduleCatalog)
    .filter((id) => validModuleIds.has(id) && !primaryModuleIds.includes(id));
  const spiceModuleId = spiceMix === 'off' ? null : (spiceCandidates[0] || null);

  return {
    diagnosis: {
      currentScene: val('scene') || cleanField(diag.currentScene) || '承接当前剧情',
      atmosphere: val('atmosphere') || cleanField(diag.atmosphere) || '自然延续',
      relationship: val('relationship') || cleanField(diag.relationshipState) || '如常互动',
    },
    alreadyHappened: cleanField(val('already_happened')) || cleanField(diag.alreadyHappened) || '',
    hookTexts,
    skeletonId,
    primaryModuleIds,
    spiceModuleId,
    selectionReason: (val('reason') || cleanField(sel.selectionReason) || '按当前氛围自动选库').slice(0, 120),
  };
}

function parseActSpineJson(json, eventCandidates, arc) {
  const used = new Set();
  const pickVectors = () => {
    const fresh = eventCandidates.filter((v) => v && v.id && !used.has(v.id));
    const picked = sampleUnique(fresh, 2, Math.random);
    const fallback = picked.length > 0 ? picked : sampleUnique(eventCandidates, 2, Math.random);
    for (const vec of fallback) used.add(vec.id);
    return fallback.slice(0, 2).map((v) => ({ id: v.id, moduleId: v.moduleId, text: v.text }));
  };

  const nodes = json.nodes.slice(0, 4).map((node, idx) => {
    const stage = cleanField(node?.stage || node?.name || `第${idx + 1}节`).slice(0, 12) || `第${idx + 1}节`;
    const goal = cleanField(node?.situationCue || node?.dramaticGoal || node?.goal || node?.hiddenTitle || '');
    const exit = cleanField(node?.exitHint || node?.exit || node?.exitCriteria || '');
    const targetTurns = Number(node?.targetTurns);
    return {
      index: idx + 1,
      stage,
      status: 'ready',
      turnsSpent: 0,
      suggestedTurns: Number.isFinite(targetTurns) && targetTurns > 0 ? `1-${Math.min(9, Math.floor(targetTurns))}` : '1-2',
      situationGoal: safeTextCap(goal || `${stage}：推动局势产生明确的外部变化与关系位移`),
      eventVectors: pickVectors(),
      boundHookText: null,
      exitCriteria: safeTextCap(exit || '出现可观测的局势推进信号，可进入下一节'),
      lastJudge: null,
    };
  });

  const aiTitle = cleanField(json.arcTitle || json.actTitle || json.title || '').slice(0, 14);
  const premise = cleanField(
    json.corePremise
    || json.actPremise
    || (Array.isArray(json.actOutline) ? json.actOutline.join(' / ') : ''),
  );
  const hookTexts = (Array.isArray(json.hooks) ? json.hooks : [])
    .map(normalizeHookText)
    .filter(Boolean)
    .slice(0, 3);

  return {
    actTitle: aiTitle || arc.actTitle || '新的一幕',
    aiArcTitle: aiTitle,
    actPremise: safeTextCap(premise || '局势向前滚动'),
    hookTexts,
    nodes,
  };
}

function parseActSpineResponse(rawText, eventCandidates, arc) {
  const stripped = stripThinking(rawText);
  if (stripped.trim().length < 15) {
    throw makeParseError('本幕脊梁返回为空或过短', 'TAG_EMPTY', rawText);
  }

  // 兼容模型直接返回 JSON 的情况：与标签格式映射到同一内部结构。
  if (!/<node\b/i.test(stripped)) {
    const json = tryParseLooseJson(stripped);
    if (json && Array.isArray(json.nodes) && json.nodes.length > 0) {
      return parseActSpineJson(json, eventCandidates, arc);
    }
  }

  const hookTexts = [];
  const hooksRaw = extractTag(stripped, 'hooks');
  if (hooksRaw && !/^(none|null|无|暂无)$/i.test(cleanField(hooksRaw))) {
    for (const piece of splitList(hooksRaw)) {
      const text = normalizeHookText(piece);
      if (text && !hookTexts.includes(text)) hookTexts.push(text);
      if (hookTexts.length >= 3) break;
    }
  }

  const nodes = [];
  const usedInAct = new Set();
  const nodeRe = /<node\b[^>]*>([\s\S]*?)(?:<\/node>|(?=<node\b)|(?=<\/act_spine>)|$)/gi;
  let match;
  while ((match = nodeRe.exec(stripped)) !== null && nodes.length < 4) {
    const block = match[1] || '';
    const index = nodes.length + 1;
    const stage = (cleanField(extractTag(block, 'stage')) || `第${index}节`).slice(0, 12);
    const vectorsRaw = extractTag(block, 'vectors');

    const pickedIndexes = [];
    for (const item of String(vectorsRaw).matchAll(/\bE(\d{1,2})\b/gi)) {
      const idx = Number(item[1]);
      if (idx >= 1 && idx <= eventCandidates.length && !pickedIndexes.includes(idx)) pickedIndexes.push(idx);
    }
    const chosen = pickedIndexes
      .slice(0, 2)
      .map((idx) => eventCandidates[idx - 1])
      .filter((vec) => vec && !usedInAct.has(vec.id));
    while (chosen.length < 2) {
      const fallback = pickRandom(
        eventCandidates.filter((v) => !usedInAct.has(v.id) && !chosen.some((picked) => picked.id === v.id)),
        Math.random,
      );
      if (!fallback) break;
      chosen.push(fallback);
    }
    if (chosen.length === 0) continue;
    for (const vec of chosen) usedInAct.add(vec.id);

    let goal = cleanField(extractTag(block, 'goal'));
    if (goal.length < 10) goal = `${stage}：推动局势产生明确的外部变化与关系位移`;
    let exitCriteria = cleanField(extractTag(block, 'exit'));
    if (!exitCriteria) exitCriteria = '出现可观测的局势推进信号，可进入下一节';

    let boundHookText = null;
    const hookRaw = extractTag(block, 'hook');
    const hookMatch = String(hookRaw).match(/\bH(\d+)\b/i);
    if (hookMatch && Array.isArray(arc.realHooks)) {
      const hook = arc.realHooks.find((h) => h.id === `H${hookMatch[1]}` && h.enabled !== false && !h.used);
      if (hook) boundHookText = hook.text;
    }

    nodes.push({
      index,
      stage,
      status: 'ready',
      turnsSpent: 0,
      suggestedTurns: '1-2',
      situationGoal: safeTextCap(goal),
      eventVectors: chosen.slice(0, 2).map((v) => ({ id: v.id, moduleId: v.moduleId, text: v.text })),
      boundHookText,
      exitCriteria: safeTextCap(exitCriteria),
      lastJudge: null,
    });
  }

  if (nodes.length < 2) {
    throw makeParseError(`本幕脊梁解析失败：仅提取到 ${nodes.length} 个有效节点`, 'TAG_PARSE', stripped);
  }

  const aiArcTitle = cleanField(extractTag(stripped, 'arc_title')).slice(0, 14);
  return {
    actTitle: aiArcTitle || arc.actTitle || '新的一幕',
    aiArcTitle,
    actPremise: safeTextCap(cleanField(extractTag(stripped, 'act_premise')) || '局势向前滚动'),
    hookTexts,
    nodes,
  };
}

function parseNodeRerollResponse(rawText, eventCandidates, currentNode) {
  const stripped = stripThinking(rawText);
  if (stripped.trim().length < 10) {
    throw makeParseError('单节重roll返回为空或过短', 'TAG_EMPTY', rawText);
  }

  const stage = (cleanField(extractTag(stripped, 'stage')) || currentNode?.stage || '推进').slice(0, 12);
  const vectorsRaw = extractTag(stripped, 'vectors');
  const pickedIndexes = [];
  for (const item of String(vectorsRaw).matchAll(/\bE(\d{1,2})\b/gi)) {
    const idx = Number(item[1]);
    if (idx >= 1 && idx <= eventCandidates.length && !pickedIndexes.includes(idx)) pickedIndexes.push(idx);
  }
  const chosen = pickedIndexes
    .slice(0, 2)
    .map((idx) => eventCandidates[idx - 1])
    .filter(Boolean);
  while (chosen.length < 2) {
    const fallback = eventCandidates.find((vec) => vec && !chosen.some((picked) => picked.id === vec.id));
    if (!fallback) break;
    chosen.push(fallback);
  }
  if (chosen.length === 0) {
    throw makeParseError('单节重roll未解析到有效事件向量', 'TAG_PARSE', stripped);
  }

  let goal = cleanField(extractTag(stripped, 'goal'));
  if (goal.length < 10) goal = '推动当前局势产生明确的外部变化、信息交锋或关系位移';
  let exitCriteria = cleanField(extractTag(stripped, 'exit'));
  if (!exitCriteria) exitCriteria = '出现可观测的局势推进信号，可进入下一节';

  return {
    stage,
    eventVectors: chosen.slice(0, 2).map((v) => ({ id: v.id, moduleId: v.moduleId, text: v.text })),
    situationGoal: safeTextCap(goal),
    exitCriteria: safeTextCap(exitCriteria),
  };
}

function parsePacingJudgeResponse(rawText, fallbackDecision) {
  const stripped = stripThinking(rawText);
  const val = (tag) => cleanField(extractTag(stripped, tag));
  const decisionRaw = val('decision').toUpperCase();
  const decision = decisionRaw.includes('ADVANCE')
    ? 'ADVANCE'
    : decisionRaw.includes('WRAP')
      ? 'WRAP'
      : decisionRaw.includes('STAY')
        ? 'STAY'
        : fallbackDecision;
  const reason = val('reason').slice(0, 20) || (decision === 'STAY' ? '方向尚未演透' : decision === 'WRAP' ? '自然收束' : '方向已落地');
  const newHookRaw = val('new_hook');
  const newHook = /^(none|null|无|暂无|没有)$/i.test(newHookRaw) ? '' : normalizeHookText(newHookRaw).slice(0, 30);
  return { decision, reason, newHook };
}

function buildInitPrompt({
  cleanedContextText, themePrompt, skeletonCatalog, moduleCatalog,
  preferredModuleIds, spiceMix, charAnchors, actIndex = 1, actHistory = [], avoidSkeletonId = '',
}) {
  const skLines = skeletonCatalog.map((sk) => `- ${sk.id} | ${sk.title}: ${(sk.beats || []).join(' → ')}`).join('\n');
  const modLines = moduleCatalog.map((m) => `- ${m.id} | ${m.name} (${m.familyName || ''})`).join('\n');
  const charLines = (charAnchors || []).length
    ? charAnchors.map((c) => `- ${c.name}: ${c.summary || '参考最近对话'}`).join('\n')
    : '（从最近对话中识别在场角色）';
  const spiceInstruction = spiceMix === 'off'
    ? '用户已关闭异质掺杂，<spice_module> 必须填 none。'
    : spiceMix === 'bold'
      ? '请大胆挑选 1 个能与主基调产生惊艳反差的 <spice_module>（仍严禁 OOC）。'
      : '请轻度挑选 1 个不违背人设底线、能增添小惊喜的 <spice_module>。';
  const historyLines = (actHistory || []).length
    ? actHistory.map((item) => `- ${item}`).join('\n')
    : '- 暂无（当前为第 1 幕）';

  return [
    themePrompt ? `【用户主题】: ${themePrompt}` : '【主题模式】: 自由延展（基于当前剧情氛围自主立意）',
    `【当前幕数】: 第 ${actIndex} 幕`,
    `【前情幕纲（最近 6 幕）】:\n${historyLines}`,
    avoidSkeletonId ? `【上一幕已用骨架】: ${avoidSkeletonId}（本幕必须换一套不同骨架）` : '',
    preferredModuleIds?.length ? `【用户偏好模块】: ${preferredModuleIds.join(', ')}（优先参考）` : '',
    `【异质掺杂】: ${spiceInstruction}`,
    `【角色卡锚点】:\n${charLines}`,
    cleanedContextText ? `【最近真实剧情上下文】:\n${cleanedContextText}` : '【最近真实剧情上下文】:（新开局，暂无历史对话）',
    `【可选 24 套叙事骨架】:\n${skLines}`,
    `【可选 28 个叙事模块】:\n${modLines}`,
  ].filter(Boolean).join('\n\n');
}

function buildActSpinePrompt({
  arc, eventCandidates, cleanedContextText, alreadyHappened,
  actIndex = 1, actNodeCount = 4, isFinalAct = false, wantHooks = false,
}) {
  const hookLines = (arc.realHooks || [])
    .filter((h) => h.enabled !== false && !h.used)
    .map((h) => `- ${h.id}: ${h.text}`)
    .join('\n') || '- 暂无可用真实伏笔（hook 填 none）';
  const eventLines = eventCandidates
    .map((v, idx) => `E${idx + 1} | [${v.moduleId}] ${v.text}`)
    .join('\n');
  const historyLines = (arc.actHistory || []).length
    ? arc.actHistory.map((item) => `- ${item}`).join('\n')
    : '- 暂无';

  return [
    arc.themePrompt ? `【核心主题】: ${arc.themePrompt}` : '【核心主题】: 延续当前剧情自然发展',
    `【当前幕】: 第 ${actIndex} 幕 / ${isFinalAct ? '最终幕（需收束全链）' : '连载幕（结尾留钩）'}`,
    `【本幕目标节数】: ${actNodeCount} 节`,
    `【场记诊断】:\n当前场景: ${arc.diagnosis?.currentScene || '承接当前剧情'}\n当前氛围: ${arc.diagnosis?.atmosphere || '自然延续'}\n关系状态: ${arc.diagnosis?.relationship || '如常互动'}`,
    `【已经发生、绝不能再重演】: ${alreadyHappened || '承接当前最新剧情，禁止开倒车重演前文'}`,
    `【前情幕纲（最近 6 幕）】:\n${historyLines}`,
    `【本链未用完的真实伏笔池】:\n${hookLines}`,
    `【真实事件杠杆候选池 E1~E20（必须从这里选编号，禁止自造词/模块名充数）】:\n${eventLines || 'E1 | 暂无可用候选'}`,
    `【选定骨架「${arc.skeletonName || arc.skeletonId || '自然推进'}」拍位】: ${(arc.skeletonBeats || FALLBACK_BEATS).join(' → ')}`,
    wantHooks
      ? '【额外任务·真实伏笔】: 请顺手从最近真实对话中捞 0~3 条已经发生、尚未消化完的真实线头，用「 | 」分隔写在 <hooks>真实线头1 | 真实线头2</hooks>（无则填 none）。严禁编造未出现过的事件。'
      : '',
    `【最近真实对话（只用于判断承接，不要照抄）】:\n${cleanedContextText || '（暂无）'}`,
  ].filter(Boolean).join('\n\n');
}

function buildNodeRerollPrompt({ arc, node, eventCandidates, cleanedContextText, alreadyHappened }) {
  const hookLines = (arc.realHooks || [])
    .filter((h) => h.enabled !== false && !h.used)
    .map((h) => `- ${h.id}: ${h.text}`)
    .join('\n') || '- 暂无可用真实伏笔（保持原有真实伏笔即可）';
  const eventLines = eventCandidates
    .map((v, idx) => `E${idx + 1} | [${v.moduleId}] ${v.text}`)
    .join('\n');
  const oldVectors = (node.eventVectors || []).map((v) => v.text).join(' ＋ ') || '无';
  const actNodes = arc.nodes?.length || 1;

  return [
    arc.themePrompt ? `【核心主题】: ${arc.themePrompt}` : '【核心主题】: 延续当前剧情自然发展',
    `【当前幕/节】: 第 ${arc.actIndex || 1} 幕 · 第 ${node.index}/${actNodes} 节 · ${node.stage || '推进'}`,
    `【本幕大纲】: ${arc.actPremise || arc.actTitle || '延续本幕局势'}`,
    `【场记诊断】:\n当前场景: ${arc.diagnosis?.currentScene || '承接当前剧情'}\n当前氛围: ${arc.diagnosis?.atmosphere || '自然延续'}\n关系状态: ${arc.diagnosis?.relationship || '如常互动'}`,
    `【已经发生、绝不能再重演】: ${alreadyHappened || '承接当前最新剧情，禁止开倒车重演前文'}`,
    `【真实伏笔池（仅可顺手回收，不可编造）】:\n${hookLines}`,
    `【当前这一节（只允许改写此节）】:\n阶段: ${node.stage || '推进'}\n目标: ${node.situationGoal || '推进局势'}\n向量: ${oldVectors}\n过节判据: ${node.exitCriteria || '出现可观测推进'}`,
    `【真实事件杠杆候选池 E1~E12（必须从这里选 2 个编号）】:\n${eventLines || 'E1 | 暂无可用候选'}`,
    `【最近真实对话（只用于判断承接，不要照抄）】:\n${cleanedContextText || '（暂无）'}`,
  ].filter(Boolean).join('\n\n');
}

function buildJudgePrompt({ arc, node, nextStage, cleanedContextText }) {
  const vectorText = (node.eventVectors || []).map((v) => v.text).join(' ＋ ') || '无';
  const actNodes = arc.nodes?.length || 1;
  return [
    `【当前幕/节】: 第 ${arc.actIndex || 1} 幕 · 第 ${node.index}/${actNodes} 节 · ${node.stage}`,
    `【本节已演轮数】: ${node.turnsSpent || 0}（未设硬上限）`,
    `【本节局势目标】: ${node.situationGoal || '推进当前局势'}`,
    `【过节判据 exitCriteria】: ${node.exitCriteria || '出现可观测的局势推进信号'}`,
    `【事件推力向量】: ${vectorText}`,
    `【下一节拍位】: ${nextStage || '自然收束'}`,
    `【最近 2 轮真实对话】:\n${cleanedContextText || '（暂无）'}`,
  ].join('\n\n');
}

function buildHooksFromTexts(texts, startSeq = 1) {
  return (texts || []).slice(0, 3).map((text, idx) => ({
    id: `H${startSeq + idx}`,
    text: String(text).slice(0, 35),
    used: false,
    enabled: true,
  }));
}

function nextHookSeq(arc) {
  let max = 0;
  for (const hook of arc.realHooks || []) {
    const n = Number(String(hook.id || '').replace(/^H/i, ''));
    if (Number.isFinite(n) && n > max) max = n;
  }
  return max + 1;
}

export function addRealHook(arc, text) {
  if (!arc) return false;
  const normalized = normalizeHookText(text);
  if (!normalized) return false;
  arc.realHooks = Array.isArray(arc.realHooks) ? arc.realHooks : [];
  if (arc.realHooks.some((h) => h.text === normalized)) return false;
  arc.realHooks.push({ id: `H${nextHookSeq(arc)}`, text: normalized, used: false, enabled: true });
  while (arc.realHooks.length > 5) {
    const usedIdx = arc.realHooks.findIndex((h) => h.used);
    if (usedIdx >= 0) arc.realHooks.splice(usedIdx, 1);
    else arc.realHooks.shift();
  }
  return true;
}

export function removeRealHook(arc, hookId) {
  if (!arc || !Array.isArray(arc.realHooks)) return false;
  const before = arc.realHooks.length;
  arc.realHooks = arc.realHooks.filter((h) => h.id !== hookId);
  return arc.realHooks.length !== before;
}

function markHookUsed(arc, hookId) {
  if (!arc || !hookId || !Array.isArray(arc.realHooks)) return;
  const hook = arc.realHooks.find((h) => h.id === hookId);
  if (hook) hook.used = true;
}

function computeActNodeCount(plannedTurns, totalTurnsSpent = 0) {
  const planned = Number(plannedTurns) || 0;
  if (planned > 0 && planned <= 6) return 3;
  if (planned > 0 && planned - totalTurnsSpent <= 4) return 3;
  return 4;
}

function pickStageNames(beats, count) {
  const source = Array.isArray(beats) && beats.length > 0 ? beats : FALLBACK_BEATS;
  if (count === source.length) return [...source];
  return Array.from({ length: count }, (_, idx) => {
    const rawIdx = Math.round((idx / Math.max(1, count - 1)) * (source.length - 1));
    return source[Math.min(source.length - 1, Math.max(0, rawIdx))];
  });
}

function buildMechanicalActSpine({ arc, eventCandidates, skeleton, actNodeCount, isFinalAct, rng = Math.random }) {
  const stageNames = pickStageNames(skeleton?.beats, actNodeCount);
  const usedInAct = new Set();
  const nodes = stageNames.map((stageName, idx) => {
    const usable = eventCandidates.filter((v) => !usedInAct.has(v.id));
    // 候选不足时允许跨节复用，绝不产出空向量节点。
    const pool = usable.length > 0 ? usable : eventCandidates;
    const picked = sampleUnique(pool, 2, rng);
    for (const vec of picked) usedInAct.add(vec.id);
    const stage = (stageName || `第${idx + 1}节`).slice(0, 12);
    const goalTail = idx === actNodeCount - 1
      ? (isFinalAct ? '完成本幕核心主题收束并留下余韵' : '完成本幕情绪回温并留下下一幕钩子')
      : '制造新的关系张力、信息差或外部变量';
    return {
      index: idx + 1,
      stage,
      status: 'ready',
      turnsSpent: 0,
      suggestedTurns: '1-2',
      situationGoal: safeTextCap(`${stage}：推动局势从当前状态走向更明确的状态跃迁，${goalTail}，不写具体道具与台词`),
      eventVectors: picked.map((v) => ({ id: v.id, moduleId: v.moduleId, text: v.text })),
      boundHookText: null,
      exitCriteria: idx === actNodeCount - 1 ? '本幕核心局势完成收束，出现自然收尾信号' : '出现可观测的局势推进信号，可进入下一节',
      lastJudge: null,
    };
  });
  return {
    actTitle: (arc.themePrompt ? `${arc.themePrompt.slice(0, 8)}·${skeleton?.title || '局势'}` : skeleton?.title || '新的一幕').slice(0, 14),
    actPremise: safeTextCap(isFinalAct ? '本幕收束核心主题并走向结局' : '局势持续升级并向下一幕滚动'),
    nodes,
  };
}

function buildArcTitle(themePrompt, skeleton) {
  const theme = String(themePrompt || '').trim();
  const skTitle = skeleton?.title || '故事链';
  return theme ? `${theme.slice(0, 8)}·${skTitle}` : skTitle;
}

function resolveRuntimeData(ctx) {
  if (ctx?.runtimeData) return Promise.resolve(ctx.runtimeData);
  if (typeof ctx?.getRuntimeData === 'function') return Promise.resolve(ctx.getRuntimeData());
  return Promise.resolve(null);
}

function resolveProbe(ctx) {
  if (ctx?.probe) return ctx.probe;
  return { turnCount: 0, isGroup: false, npcCount: null, affinityTier: null, lastUserIndex: -1, lastUserText: '', lastUserHash: '' };
}

function collectActVectorIds(arc, extraExcludeIds = null) {
  const used = new Set(arc.usedEventIds || []);
  for (const id of extraExcludeIds || []) {
    if (id) used.add(id);
  }
  for (const node of arc.nodes || []) {
    for (const vec of node.eventVectors || []) {
      if (vec?.id) used.add(vec.id);
    }
  }
  return used;
}

function shuffleInPlace(arr, rng = Math.random) {
  for (let i = arr.length - 1; i > 0; i -= 1) {
    const j = Math.floor(rng() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

/**
 * 事件杠杆候选池：严格隔离微表情维度，强制 14 条 M 模块 + 最多 6 条宏观底层轴。
 * 返回 20 条 E1~E20 真实词条（不足时安全降级，但仍不会抽微观维度）。
 */
function buildEventCandidates({ arc, runtimeData, probe, globalSettings, rng, extraExcludeIds = null, moduleCount = 14, macroCount = 6 }) {
  const allModules = runtimeData?.storyArcVectors?.modules || [];
  const allDimensions = runtimeData?.storyArcVectors?.dimensions || [];
  const modMap = new Map(allModules.map((m) => [m.id, m]));
  const usedIds = collectActVectorIds(arc, extraExcludeIds);
  const targetCount = Math.max(2, Number(moduleCount) + Number(macroCount));
  const moduleLimit = Math.max(1, Number(moduleCount) || 14);
  const macroLimit = Math.max(1, Number(macroCount) || 6);

  const modulePool = [];
  const macroPool = [];
  const moduleIds = [...(arc.primaryModuleIds || [])];
  if (arc.spiceModuleId && !moduleIds.includes(arc.spiceModuleId)) moduleIds.push(arc.spiceModuleId);

  for (const id of moduleIds) {
    const mod = modMap.get(id);
    if (!mod || !Array.isArray(mod.vectors)) continue;
    for (const vec of mod.vectors) {
      if (!vec?.id || usedIds.has(vec.id)) continue;
      if (!checkItemEligibility(vec, probe, globalSettings)) continue;
      modulePool.push({ id: vec.id, moduleId: mod.id, text: vec.text });
    }
  }

  for (const dim of allDimensions) {
    if (!dim || !Array.isArray(dim.vectors)) continue;
    if (MICRO_DIM_IDS.has(dim.id)) continue;
    if (!MACRO_DIM_IDS.has(dim.id)) continue;
    for (const vec of dim.vectors) {
      if (!vec?.id || usedIds.has(vec.id)) continue;
      if (!checkItemEligibility(vec, probe, globalSettings)) continue;
      macroPool.push({ id: vec.id, moduleId: dim.id, text: vec.text });
    }
  }

  const modulePicked = sampleUnique(modulePool, moduleLimit, rng);
  const macroPicked = sampleUnique(macroPool, macroLimit, rng);
  const combined = [...modulePicked, ...macroPicked];
  const seen = new Set(combined.map((v) => v.id));

  // 候选不足时只在允许的两类池内补齐，绝不回退到微观维度。
  for (const pool of [modulePool, macroPool]) {
    for (const vec of pool) {
      if (combined.length >= targetCount) break;
      if (seen.has(vec.id)) continue;
      seen.add(vec.id);
      combined.push(vec);
    }
  }

  return shuffleInPlace(combined, rng).map((v) => ({ id: v.id, moduleId: v.moduleId, text: v.text }));
}

export async function initArcWithAI({
  chatState, globalSettings, runtimeData, probe, host, themePrompt, contextLayers,
  preferredModuleIds, customSkeletonId, spiceMix, fetchImpl, rng,
  actIndex = 1, actHistory = [], avoidSkeletonId = '',
}) {
  const skeletonCatalog = buildSkeletonCatalog(runtimeData, probe, globalSettings);
  const moduleCatalog = buildModuleCatalog(runtimeData, probe, globalSettings);
  const { text: cleanedContextText, turnsRead } = extractCleanedContext(host?.chat, contextLayers);
  const charAnchors = readCharacterAnchors(host);
  const userPrompt = buildInitPrompt({
    cleanedContextText, themePrompt, skeletonCatalog, moduleCatalog,
    preferredModuleIds, spiceMix, charAnchors, actIndex, actHistory, avoidSkeletonId,
  });

  const res = await callArchitectModel(
    { systemPrompt: STAGE_INIT_SYSTEM_PROMPT, userPrompt },
    globalSettings,
    host,
    fetchImpl,
  );
  const parsed = parseArcInitResponse(res.content, {
    skeletonCatalog,
    moduleCatalog,
    spiceMix,
    defaultSkeletonId: selectSkeleton(
      resolveArcModules(chatState, runtimeData, globalSettings, probe, preferredModuleIds),
      runtimeData,
      globalSettings,
      probe,
      customSkeletonId,
      rng,
    )?.id || skeletonCatalog[0]?.id || '',
  });

  // 第 2+ 幕强制换骨架，避免同一套拍位重复滚。
  if (avoidSkeletonId && parsed.skeletonId === avoidSkeletonId && skeletonCatalog.length > 1) {
    const alternative = skeletonCatalog.find((sk) => sk.id !== avoidSkeletonId);
    if (alternative) parsed.skeletonId = alternative.id;
  }

  return {
    engineType: 'ai',
    modelName: res.modelName,
    diagnosis: parsed.diagnosis,
    alreadyHappened: parsed.alreadyHappened || '',
    hookTexts: parsed.hookTexts,
    skeletonId: parsed.skeletonId,
    primaryModuleIds: parsed.primaryModuleIds,
    spiceModuleId: parsed.spiceModuleId,
    selectionReason: parsed.selectionReason,
    turnsRead,
    rawPreview: res.content.slice(0, 4000),
    debugError: '',
  };
}

function initArcMechanically({ chatState, globalSettings, runtimeData, probe, customModuleIds, customSkeletonId, themePrompt, contextLayers, rng, error }) {
  const targetModules = resolveArcModules(chatState, runtimeData, globalSettings, probe, customModuleIds);
  const skeleton = selectSkeleton(targetModules, runtimeData, globalSettings, probe, customSkeletonId, rng);
  const primaryIds = targetModules.slice(0, 3).map((m) => m.id);
  return {
    engineType: 'mechanical',
    modelName: '本地机械组装',
    diagnosis: {
      currentScene: '承接当前剧情',
      atmosphere: '自然延续',
      relationship: '如常互动',
    },
    hookTexts: [],
    alreadyHappened: '',
    skeletonId: skeleton?.id || customSkeletonId || '',
    primaryModuleIds: primaryIds.length ? primaryIds : ['M01', 'M02'],
    spiceModuleId: primaryIds.length >= 3 ? primaryIds[2] : null,
    selectionReason: '未配置旁路 AI，使用本地机械选库',
    turnsRead: contextLayers,
    rawPreview: '',
    debugError: error ? formatWriterError(error, resolveTimeoutMs(globalSettings)) : '',
    skeleton,
  };
}

function applyActSpine(arc, spine, isFinalAct) {
  const nodes = (spine.nodes || []).slice(0, 4).map((node, idx) => ({
    ...node,
    index: idx + 1,
    status: 'ready',
    turnsSpent: 0,
    suggestedTurns: node.suggestedTurns || '1-2',
    lastJudge: null,
  }));
  arc.actTitle = spine.actTitle || arc.actTitle || '新的一幕';
  if (spine.aiArcTitle) arc.arcTitle = spine.aiArcTitle;
  arc.actPremise = spine.actPremise || arc.actPremise || '';
  arc.nodes = nodes;
  arc.currentNodeIndex = 0;
  arc.totalStages = nodes.length;
  arc.isFinalAct = Boolean(isFinalAct);
  for (const text of spine.hookTexts || []) addRealHook(arc, text);
  arc.updatedAt = Date.now();
}

/**
 * 步骤 2：一幕 3~4 节宏观局势脊梁生成（零道具、零台词、强事件位移）。
 */
export async function buildActSpineWithAI(arc, ctx = {}) {
  if (!arc) return null;
  const runtimeData = await resolveRuntimeData(ctx);
  const globalSettings = ctx.globalSettings || {};
  const probe = resolveProbe(ctx);
  const rng = ctx.rng || Math.random;
  const isFinalAct = Boolean(arc.isFinalAct);
  const actNodeCount = computeActNodeCount(arc.plannedTurns, arc.totalTurnsSpent);
  const eventCandidates = Array.isArray(ctx.eventCandidatesOverride) && ctx.eventCandidatesOverride.length > 0
    ? ctx.eventCandidatesOverride
    : buildEventCandidates({
      arc, runtimeData, probe, globalSettings, rng, extraExcludeIds: ctx.excludeIds || null,
    });

  if (arc.engineType !== 'ai' || !hasWriterApi(globalSettings, ctx.host)) {
    const spine = buildMechanicalActSpine({
      arc,
      eventCandidates,
      skeleton: { title: arc.skeletonName || arc.skeletonId, beats: arc.skeletonBeats || FALLBACK_BEATS },
      actNodeCount,
      isFinalAct,
      rng,
    });
    applyActSpine(arc, spine, isFinalAct);
    arc.bgStatus = 'idle';
    return arc;
  }

  try {
    const { text: cleanedContextText } = extractCleanedContext(ctx.host?.chat, 6, 2400);
    const userPrompt = buildActSpinePrompt({
      arc,
      eventCandidates,
      cleanedContextText,
      alreadyHappened: ctx.alreadyHappened || arc.alreadyHappened || '',
      actIndex: arc.actIndex || 1,
      actNodeCount,
      isFinalAct,
      wantHooks: Boolean(ctx.wantHooks),
    });
    const res = await callArchitectModel(
      { systemPrompt: STAGE_ACT_SPINE_SYSTEM_PROMPT, userPrompt },
      globalSettings,
      ctx.host,
      ctx.fetchImpl || null,
    );
    const spine = parseActSpineResponse(res.content, eventCandidates, arc);
    applyActSpine(arc, spine, isFinalAct);
    arc.debug = { ...(arc.debug || {}), lastRawPreview: res.content.slice(0, 4000), lastError: '' };
    arc.modelName = res.modelName || arc.modelName;
  } catch (err) {
    const spine = buildMechanicalActSpine({
      arc,
      eventCandidates,
      skeleton: { title: arc.skeletonName || arc.skeletonId, beats: arc.skeletonBeats || FALLBACK_BEATS },
      actNodeCount,
      isFinalAct,
      rng,
    });
    applyActSpine(arc, spine, isFinalAct);
    arc.debug = { ...(arc.debug || {}), lastError: formatWriterError(err, resolveTimeoutMs(globalSettings)) };
  }
  arc.bgStatus = 'idle';
  return arc;
}

function nextStageName(arc) {
  const next = arc.nodes?.[(arc.currentNodeIndex || 0) + 1];
  if (next) return next.stage;
  return arc.isFinalAct ? '全链收束' : '下一幕新局势';
}

function suggestedMaxTurns(node) {
  const nums = String(node?.suggestedTurns || '1-2').match(/\d+/g);
  return nums && nums.length ? Number(nums[nums.length - 1]) : 2;
}

/**
 * System One 节拍裁判：三句判别句并行打分 + 非对称滞回（防早切误杀）。
 */
async function runDecisionJudge(arc, ctx, node, expectedTurn, globalSettings) {
  const nextStage = nextStageName(arc);
  const statements = [
    { id: 'STAY', text: `继续留在第 ${node.index} 节「${node.stage}」：推进里程碑「${node.exitCriteria || '出现可观测推进'}」尚未达成，当前局势还没演透，应保持本节继续推进。` },
    { id: 'ADVANCE', text: `进入下一节「${nextStage}」：最新剧情已经自然达成里程碑「${node.exitCriteria || '出现可观测推进'}」，或出现顺滑转向下一节的契机，应立刻切节。` },
    { id: 'WRAP', text: '自然结束故事链：玩家已经明显收场、睡去或彻底转向无关话题，本节与后续局势都不再需要注入。' },
  ];
  const unusedHooks = (arc.realHooks || []).filter((h) => h.enabled !== false && !h.used).slice(0, 3);
  const hookItems = unusedHooks.map((h) => ({ text: `可顺手回收的真实线头：${h.text}` }));

  const { text: cleanedContextText } = extractCleanedContext(ctx.host?.chat, 2, 1400);
  const state = [
    `【当前幕/节】: 第 ${arc.actIndex || 1} 幕 · 第 ${node.index}/${arc.nodes?.length || 1} 节 · ${node.stage}`,
    `【本节已演轮数】: ${expectedTurn}（未设硬上限）`,
    `【本节局势目标】: ${node.situationGoal || '推进当前局势'}`,
    `【过节判据 exitCriteria】: ${node.exitCriteria || '出现可观测的局势推进信号'}`,
    `【事件推力向量】: ${(node.eventVectors || []).map((v) => v.text).join(' ＋ ') || '无'}`,
    `【下一节拍位】: ${nextStage || '自然收束'}`,
    `【最近 2 轮真实对话】:\n${cleanedContextText || '（暂无）'}`,
  ].join('\n\n');

  const cfg = getDecisionConfig(globalSettings);
  const res = await scoreCandidates({
    items: [...statements, ...hookItems],
    state,
    instructions: '判断故事链节拍下一步动作（STAY / ADVANCE / WRAP 三选一）；并额外评估真实伏笔是否值得顺手回收。只按语义契合度打分。',
    globalSettings,
    host: ctx.host,
    timeoutMs: cfg.arcTimeoutMs,
  });

  if (ctx.chatState && ctx.chatState.activeArc !== arc) return;
  if ((node.turnsSpent || 0) !== expectedTurn) return;

  const stay = res.scores[0] || 0;
  const advance = res.scores[1] || 0;
  const wrap = res.scores[2] || 0;
  const range = (Math.max(stay, advance, wrap) - Math.min(stay, advance, wrap)) || 1;

  const hookScores = res.scores.slice(3);
  const bestHookScore = Math.max(stay, advance, wrap);
  hookScores.forEach((score, idx) => {
    if (score > bestHookScore && unusedHooks[idx] && !node.boundHookText) {
      node.boundHookText = unusedHooks[idx].text;
    }
  });

  node.lastJudge = {
    decision: 'STAY',
    reason: `决策 S${stay.toFixed(2)}/A${advance.toFixed(2)}/W${wrap.toFixed(2)}`,
    turn: expectedTurn,
  };

  if (expectedTurn > 0 && wrap > stay + 0.35 * range && wrap > advance + 0.35 * range) {
    node.lastJudge.decision = 'WRAP';
    arc.isFadingOut = true;
    return;
  }
  if (advance > stay + 0.15 * range) {
    node.lastJudge.decision = 'ADVANCE';
    await advanceArcNode(arc, ctx);
  }
}

/**
 * 调用 3：基于 exitCriteria 的精准节拍裁判 + 增量伏笔捕捉。
 * nodeMaxTurns = 0 时不设单节硬上限，裁判 STAY 可一直留。
 */
export async function judgePacingAsync(arc, ctx = {}) {
  if (!arc || !['ai_judge', 'decision_judge'].includes(arc.pacingMode) || arc.isFadingOut) return arc;
  if (arc.paused) return arc;
  if (arc.bgStatus && arc.bgStatus !== 'idle') return arc;
  const node = arc.nodes?.[arc.currentNodeIndex];
  if (!node || node.status !== 'ready') return arc;

  const globalSettings = ctx.globalSettings || {};
  const expectedArcId = arc.arcId;
  const expectedIndex = arc.currentNodeIndex;
  const expectedTurn = node.turnsSpent || 0;
  const nodeMaxTurns = Math.max(0, Number(globalSettings?.arcNodeMaxTurns) || 0);

  // 仅当用户在设置中显式填写了单节上限时才强切。
  if (nodeMaxTurns > 0 && expectedTurn >= nodeMaxTurns) {
    await advanceArcNode(arc, ctx);
    return arc;
  }

  // System One 节拍裁判：三句自然语言判别打分 + 非对称滞回防抖。
  if (arc.pacingMode === 'decision_judge' && isDecisionAvailable(globalSettings)) {
    arc.bgStatus = 'judging';
    try {
      await runDecisionJudge(arc, ctx, node, expectedTurn, globalSettings);
    } catch (err) {
      arc.debug = { ...(arc.debug || {}), lastError: formatWriterError(err, resolveTimeoutMs(globalSettings)) };
    } finally {
      arc.bgStatus = 'idle';
    }
    return arc;
  }

  if (!hasWriterApi(globalSettings, ctx.host)) {
    if (expectedTurn >= suggestedMaxTurns(node)) await advanceArcNode(arc, ctx);
    return arc;
  }

  arc.bgStatus = 'judging';
  try {
    const { text: cleanedContextText } = extractCleanedContext(ctx.host?.chat, 2, 1400);
    const userPrompt = buildJudgePrompt({ arc, node, nextStage: nextStageName(arc), cleanedContextText });
    const res = await callArchitectModel(
      { systemPrompt: STAGE_JUDGE_SYSTEM_PROMPT, userPrompt },
      globalSettings,
      ctx.host,
      ctx.fetchImpl || null,
    );

    if (ctx.chatState && ctx.chatState.activeArc !== arc) return arc;
    if (arc.arcId !== expectedArcId || arc.currentNodeIndex !== expectedIndex) return arc;
    if ((node.turnsSpent || 0) !== expectedTurn) return arc;

    const fallback = expectedTurn >= suggestedMaxTurns(node) ? 'ADVANCE' : 'STAY';
    const judge = parsePacingJudgeResponse(res.content, fallback);
    node.lastJudge = { decision: judge.decision, reason: judge.reason, turn: expectedTurn };
    if (judge.newHook) addRealHook(arc, judge.newHook);
    arc.debug = { ...(arc.debug || {}), lastRawPreview: res.content.slice(0, 4000), lastError: '' };

    if (judge.decision === 'ADVANCE') {
      await advanceArcNode(arc, ctx);
    } else if (judge.decision === 'WRAP') {
      arc.isFadingOut = true;
    }
  } catch (err) {
    arc.debug = { ...(arc.debug || {}), lastError: formatWriterError(err, resolveTimeoutMs(globalSettings)) };
  } finally {
    arc.bgStatus = 'idle';
  }
  return arc;
}

function markBoundHookUsed(arc, node) {
  if (!arc || !node) return;
  if (node.boundHookId) markHookUsed(arc, node.boundHookId);
  else if (node.boundHookText && Array.isArray(arc.realHooks)) {
    const hook = arc.realHooks.find((h) => h.text === node.boundHookText);
    if (hook) hook.used = true;
  }
}

function computeIsFinalAct(arc) {
  const planned = Math.max(0, Number(arc?.plannedTurns) || 0);
  if (planned === 0) return false;
  return planned - (Number(arc.totalTurnsSpent) || 0) <= 8;
}

function appendActHistory(arc) {
  const stages = (arc.nodes || []).map((node) => node.stage).filter(Boolean).join(' → ');
  const summary = `第${arc.actIndex || 1}幕「${arc.actTitle || '未命名'}」：${stages || '局势推进'}`;
  arc.actHistory = [...(arc.actHistory || []), summary].slice(-6);
  arc.lastActSummary = summary;
}

function archiveActVectors(arc) {
  const ids = new Set(arc.usedEventIds || []);
  for (const node of arc.nodes || []) {
    for (const vec of node.eventVectors || []) {
      if (vec?.id) ids.add(vec.id);
    }
  }
  arc.usedEventIds = Array.from(ids).slice(-400);
}

function markArcCompleted(arc) {
  arc.completed = true;
  arc.isFadingOut = true;
  arc.bgStatus = 'idle';
  arc.bgStatusText = '';
}

/**
 * 幕间滚动续编：归档前情 → 调用步骤 1 重新选库 → 调用步骤 2 生成新一幕 3~4 节脊梁。
 * 失败时静默降级为机械抽词，绝不阻塞聊天。
 */
export async function rollNextActWithAI(arc, ctx = {}) {
  if (!arc) return null;
  if (arc.bgStatus === 'rolling_act') return arc;
  appendActHistory(arc);
  archiveActVectors(arc);
  arc.actIndex = (Number(arc.actIndex) || 1) + 1;
  arc.isFinalAct = computeIsFinalAct(arc);
  arc.bgStatus = 'rolling_act';
  arc.bgStatusText = `正在续编第${arc.actIndex}幕...`;
  arc.updatedAt = Date.now();

  const runtimeData = await resolveRuntimeData(ctx);
  const globalSettings = ctx.globalSettings || {};
  const probe = resolveProbe(ctx);
  const rng = ctx.rng || Math.random;
  const alreadyHappened = arc.lastActSummary || '';
  const hasApi = arc.engineType === 'ai' && hasWriterApi(globalSettings, ctx.host);
  const actEngineMode = resolveArcEngineMode(globalSettings, ctx.host);
  const useDecision = isDecisionAvailable(globalSettings) && (actEngineMode === 'dual_core' || actEngineMode === 'decision_fast');

  let decisionSetup = null;
  if (useDecision) {
    try {
      decisionSetup = await selectArcSetupWithDecision({
        chatState: ctx.chatState,
        globalSettings,
        runtimeData,
        probe,
        host: ctx.host,
        themePrompt: arc.themePrompt || '',
        actIndex: arc.actIndex,
        actHistory: arc.actHistory || [],
        avoidSkeletonId: arc.skeletonId || '',
        spiceMix: globalSettings.arcSpiceMix || 'light',
      });
    } catch {
      decisionSetup = null;
    }
  }

  let init = null;
  try {
    if (hasApi && !decisionSetup) {
      init = await initArcWithAI({
        chatState: ctx.chatState,
        globalSettings,
        runtimeData,
        probe,
        host: ctx.host,
        themePrompt: arc.themePrompt || '',
        contextLayers: arc.contextLayers || DEFAULT_CONTEXT_LAYERS,
        preferredModuleIds: null,
        customSkeletonId: null,
        spiceMix: globalSettings.arcSpiceMix || 'light',
        fetchImpl: ctx.fetchImpl || null,
        rng,
        actIndex: arc.actIndex,
        actHistory: arc.actHistory || [],
        avoidSkeletonId: arc.skeletonId || '',
      });
    }
  } catch (err) {
    arc.debug = { ...(arc.debug || {}), lastError: formatWriterError(err, resolveTimeoutMs(globalSettings)) };
  }
  if (!init) {
    init = initArcMechanically({
      chatState: ctx.chatState,
      globalSettings,
      runtimeData,
      probe,
      customModuleIds: null,
      customSkeletonId: null,
      themePrompt: arc.themePrompt || '',
      contextLayers: arc.contextLayers || DEFAULT_CONTEXT_LAYERS,
      rng,
      error: null,
    });
  }
  if (decisionSetup) {
    init.skeletonId = decisionSetup.skeletonId || init.skeletonId;
    init.primaryModuleIds = decisionSetup.primaryModuleIds || init.primaryModuleIds;
    init.spiceModuleId = decisionSetup.spiceModuleId || null;
    init.selectionReason = decisionSetup.selectionReason || init.selectionReason;
    if (actEngineMode === 'dual_core') init.engineType = 'ai';
  }

  const allSkeletons = runtimeData?.storyArcSkeletons?.skeletons || [];
  const skeleton = init.skeleton
    || allSkeletons.find((s) => s.id === init.skeletonId)
    || allSkeletons[0]
    || { id: '', title: '故事链', beats: FALLBACK_BEATS };

  arc.engineType = init.engineType === 'ai' ? 'ai' : arc.engineType;
  arc.skeletonId = skeleton.id || init.skeletonId || arc.skeletonId;
  arc.skeletonName = skeleton.title || arc.skeletonName;
  arc.skeletonBeats = skeleton.beats || FALLBACK_BEATS;
  arc.primaryModuleIds = init.primaryModuleIds || arc.primaryModuleIds;
  arc.spiceModuleId = init.spiceModuleId || null;
  arc.selectionReason = init.selectionReason || arc.selectionReason;
  arc.diagnosis = init.diagnosis || arc.diagnosis;
  arc.alreadyHappened = init.alreadyHappened || alreadyHappened;
  for (const text of init.hookTexts || []) addRealHook(arc, text);

  try {
    let decisionCandidates = null;
    if (decisionSetup) {
      try {
        decisionCandidates = await filterEventLeverageWithDecision({ arc, runtimeData, probe, globalSettings, host: ctx.host, rng });
      } catch {
        decisionCandidates = null;
      }
    }
    if (actEngineMode === 'decision_fast' && decisionSetup) {
      const skeletonForSpine = { title: arc.skeletonName || arc.skeletonId, beats: arc.skeletonBeats || FALLBACK_BEATS };
      const spine = buildMechanicalActSpine({
        arc,
        eventCandidates: decisionCandidates || buildEventCandidates({ arc, runtimeData, probe, globalSettings, rng }),
        skeleton: skeletonForSpine,
        actNodeCount: computeActNodeCount(arc.plannedTurns, arc.totalTurnsSpent),
        isFinalAct: arc.isFinalAct,
        rng,
      });
      applyActSpine(arc, spine, arc.isFinalAct);
      arc.decisionFast = true;
    } else {
      await buildActSpineWithAI(arc, {
        ...ctx,
        runtimeData,
        globalSettings,
        probe,
        rng,
        alreadyHappened: arc.alreadyHappened,
        excludeIds: arc.usedEventIds || null,
        eventCandidatesOverride: decisionCandidates,
        wantHooks: actEngineMode === 'dual_core',
      });
    }
  } finally {
    arc.bgStatus = 'idle';
    arc.bgStatusText = '';
    arc.updatedAt = Date.now();
  }
  return arc;
}

/**
 * 推进到下一节；本幕最后一节完成时自动滚入下一幕（终幕则圆满归档）。
 */
export async function advanceArcNode(arc, ctx = {}) {
  if (!arc) return null;
  if (arc.bgStatus === 'rolling_act') return arc;
  const node = arc.nodes?.[arc.currentNodeIndex];
  if (node && node.status !== 'done') {
    node.status = 'done';
    markBoundHookUsed(arc, node);
  }

  if ((arc.currentNodeIndex || 0) + 1 < (arc.nodes?.length || 0)) {
    arc.currentNodeIndex = (arc.currentNodeIndex || 0) + 1;
    arc.bgStatus = 'idle';
    return arc;
  }

  const planned = Math.max(0, Number(arc.plannedTurns) || 0);
  if (arc.isFadingOut || arc.isFinalAct || (planned > 0 && (arc.totalTurnsSpent || 0) >= planned)) {
    markArcCompleted(arc);
    return arc;
  }

  await rollNextActWithAI(arc, ctx);
  arc.bgStatus = 'idle';
  return arc;
}

/**
 * 手动“提前滚入下一幕”：跳过本幕剩余节点，直接归档并滚动。
 */
export async function forceNextAct(arc, ctx = {}) {
  if (!arc) return null;
  for (let i = arc.currentNodeIndex || 0; i < (arc.nodes?.length || 0); i += 1) {
    const node = arc.nodes[i];
    if (!node) continue;
    node.status = 'done';
    markBoundHookUsed(arc, node);
  }
  if (arc.isFinalAct || arc.isFadingOut) {
    markArcCompleted(arc);
    return arc;
  }
  await rollNextActWithAI(arc, ctx);
  arc.bgStatus = 'idle';
  return arc;
}

export async function manualAdvanceArc(chatState, ctx = {}) {
  if (!chatState?.activeArc) return null;
  return advanceArcNode(chatState.activeArc, { ...ctx, chatState });
}

/**
 * 重构本幕：保留 actIndex / 累计轮数，重新采样事件杠杆并生成新的 3~4 节脊梁。
 */
export async function reweaveCurrentAct(arc, ctx = {}) {
  if (!arc) return null;
  const currentIds = [];
  for (const node of arc.nodes || []) {
    for (const vec of node.eventVectors || []) {
      if (vec?.id) currentIds.push(vec.id);
    }
  }
  arc.usedEventIds = Array.from(new Set([...(arc.usedEventIds || []), ...currentIds])).slice(-400);
  arc.bgStatus = 'rolling_act';
  arc.bgStatusText = '正在重构本幕...';
  try {
    await buildActSpineWithAI(arc, {
      ...ctx,
      alreadyHappened: ctx.alreadyHappened || arc.alreadyHappened || '',
      excludeIds: [...(arc.usedEventIds || []), ...currentIds],
    });
  } finally {
    arc.bgStatus = 'idle';
    arc.bgStatusText = '';
    arc.updatedAt = Date.now();
  }
  return arc;
}

export async function reweaveRemainingArc(chatState, ctx = {}) {
  return reweaveCurrentAct(chatState?.activeArc, { ...ctx, chatState });
}

/**
 * 单节即时重roll：只换当前节的推力向量/局势目标，不动故事链进度。
 * AI 模式走一次极轻量单节微调用；失败或机械模式下降级为毫秒级机械重抽 2 条向量。
 */
export async function rerollCurrentArcNode(arc, ctx = {}) {
  if (!arc) return null;
  const node = arc.nodes?.[arc.currentNodeIndex];
  if (!node) return null;

  const runtimeData = await resolveRuntimeData(ctx);
  const globalSettings = ctx.globalSettings || {};
  const probe = resolveProbe(ctx);
  const rng = ctx.rng || Math.random;
  const oldIds = (node.eventVectors || []).map((v) => v?.id).filter(Boolean);
  const eventCandidates = buildEventCandidates({
    arc,
    runtimeData,
    probe,
    globalSettings,
    rng,
    extraExcludeIds: oldIds,
    moduleCount: 8,
    macroCount: 4,
  });

  if (eventCandidates.length === 0) return arc;

  const useAi = arc.engineType === 'ai' && hasWriterApi(globalSettings, ctx.host);
  let applied = null;

  if (useAi) {
    try {
      const { text: cleanedContextText } = extractCleanedContext(ctx.host?.chat, 2, 1600);
      const userPrompt = buildNodeRerollPrompt({
        arc,
        node,
        eventCandidates,
        cleanedContextText,
        alreadyHappened: ctx.alreadyHappened || arc.alreadyHappened || '',
      });
      const res = await callArchitectModel(
        { systemPrompt: STAGE_NODE_REROLL_SYSTEM_PROMPT, userPrompt },
        globalSettings,
        ctx.host,
        ctx.fetchImpl || null,
      );
      applied = parseNodeRerollResponse(res.content, eventCandidates, node);
      arc.debug = { ...(arc.debug || {}), lastRawPreview: res.content.slice(0, 4000), lastError: '' };
      arc.modelName = res.modelName || arc.modelName;
    } catch (err) {
      arc.debug = { ...(arc.debug || {}), lastError: formatWriterError(err, resolveTimeoutMs(globalSettings)) };
      applied = null;
    }
  }

  if (!applied) {
    const picked = sampleUnique(eventCandidates, 2, rng);
    if (picked.length === 0) return arc;
    applied = {
      stage: node.stage || '推进',
      eventVectors: picked.map((v) => ({ id: v.id, moduleId: v.moduleId, text: v.text })),
      situationGoal: safeTextCap(node.situationGoal || '推动当前局势产生明确的外部变化与关系位移'),
      exitCriteria: safeTextCap(node.exitCriteria || '出现可观测的局势推进信号，可进入下一节'),
    };
  }

  node.stage = (applied.stage || node.stage || '推进').slice(0, 12);
  node.eventVectors = applied.eventVectors;
  node.situationGoal = applied.situationGoal;
  node.exitCriteria = applied.exitCriteria;
  node.lastJudge = null;
  arc.usedEventIds = Array.from(new Set([...(arc.usedEventIds || []), ...oldIds])).slice(-400);
  arc.updatedAt = Date.now();
  return arc;
}

export function extendNodeTurns(chatState) {
  const arc = chatState?.activeArc;
  if (!arc) return false;
  const node = arc.nodes?.[arc.currentNodeIndex];
  if (!node) return false;
  const upper = suggestedMaxTurns(node);
  node.suggestedTurns = `1-${Math.min(9, upper + 1)}`;
  return true;
}

export function advanceNodeNow(chatState) {
  const arc = chatState?.activeArc;
  if (!arc) return { advanced: false, ended: false };
  const node = arc.nodes?.[arc.currentNodeIndex];
  if (node) node.status = 'done';
  if ((arc.currentNodeIndex || 0) + 1 < (arc.nodes?.length || 0)) {
    arc.currentNodeIndex = (arc.currentNodeIndex || 0) + 1;
    return { advanced: true, ended: false };
  }
  markArcCompleted(arc);
  return { advanced: false, ended: true };
}

export function fadeOutArc(chatState) {
  if (!chatState?.activeArc) return false;
  chatState.activeArc.isFadingOut = true;
  return true;
}

export function cancelActiveArc(chatState) {
  if (!chatState) return false;
  chatState.activeArc = null;
  return true;
}

/**
 * 起链：步骤 1 场记诊断/伏笔雷达/选库，步骤 2 生成第 1 幕 3~4 节宏观局势脊梁。
 * plannedTurns = 0 表示 ∞ 无限滚动连载。
 */
const DECISION_ARC_SETUP_INSTRUCTIONS = [
  '你是长线 Roleplay 的【故事链策划】。下面给出当前语境、用户核心主题，以及全部可选叙事骨架与叙事模块。',
  '请判断每一套骨架/每一个模块与「用户核心主题 + 当前剧情氛围 + 在场人物」的契合度：',
  '1. 高度契合、能自然长成有推进力的故事 → 高分；',
  '2. 与主题无关、与当前氛围冲突、或与「上一幕已用骨架」重复 → 0 分；',
  '3. 末尾「噪音」项代表完全不相关的生硬拼贴，正常应显著低于真实候选；',
  '4. 严肃/优雅的角色避免挑选违背体面或智商的搞笑方向，M02 活人毛边在宏观故事中降权。',
].join('\n');

const DECISION_LEVERAGE_INSTRUCTIONS = [
  '你是长线 Roleplay 的【事件杠杆筛选器】。下面每条候选是一个「事件推力向量」，用于推动下一幕局势位移。',
  '评分标准：',
  '1. 与当前主题、场景、人物关系高度相关，能制造空间转移、信息交锋、人际事件或外部变量 → 高分；',
  '2. 只是静态氛围、原地打转、重复已演内容、或纯微表情细节 → 0 分；',
  '3. 与当前情绪/场景冲突或角色当下无法触发 → 0 分。',
].join('\n');

export function resolveArcEngineMode(globalSettings, host) {
  const requested = globalSettings?.arcEngineMode || 'dual_core';
  const hasDecision = isDecisionAvailable(globalSettings);
  const hasLlm = hasWriterApi(globalSettings, host);
  if (requested === 'mechanical') return 'mechanical';
  if (requested === 'decision_fast') return hasDecision ? 'decision_fast' : (hasLlm ? 'llm_only' : 'mechanical');
  if (requested === 'llm_only') return hasLlm ? 'llm_only' : (hasDecision ? 'decision_fast' : 'mechanical');
  if (hasDecision && hasLlm) return 'dual_core';
  if (hasDecision) return 'decision_fast';
  if (hasLlm) return 'llm_only';
  return 'mechanical';
}

async function selectArcSetupWithDecision({
  chatState, globalSettings, runtimeData, probe, host,
  themePrompt, actIndex = 1, actHistory = [], avoidSkeletonId = '', spiceMix = 'light',
}) {
  const skeletonCatalog = buildSkeletonCatalog(runtimeData, probe, globalSettings);
  const moduleCatalog = buildModuleCatalog(runtimeData, probe, globalSettings);
  if (skeletonCatalog.length === 0 && moduleCatalog.length === 0) return null;

  const contextLayers = globalSettings?.arcContextTurns ?? DEFAULT_CONTEXT_LAYERS;
  const { text: cleanedContextText } = extractCleanedContext(host?.chat, contextLayers);
  const themeLine = `【用户核心主题（最高优先级）】: ${themePrompt || '延续当前剧情氛围，自由立意'}`;
  const state = [
    themeLine,
    `【当前幕数】: 第 ${actIndex} 幕`,
    (actHistory || []).length ? `【前情幕纲（最近 6 幕）】:\n${actHistory.map((x) => `- ${x}`).join('\n')}` : '',
    avoidSkeletonId ? `【上一幕已用骨架】: ${avoidSkeletonId}（本幕必须评 0 分）` : '',
    `【最近真实剧情上下文】:\n${cleanedContextText || '（新开局，暂无历史对话）'}`,
    `【角色锚点】:\n${readCharacterAnchors(host).map((c) => `- ${c.name}: ${c.summary || '参考最近对话'}`).join('\n') || '（从最近对话识别）'}`,
    themeLine,
  ].filter(Boolean).join('\n\n');

  const skeletonItems = skeletonCatalog.map((sk) => ({
    text: `骨架 ${sk.id}｜${sk.title}：${(sk.beats || []).join(' → ')}`,
    kind: 'skeleton',
    id: sk.id,
  }));
  const moduleItems = moduleCatalog.map((m) => ({
    text: `模块 ${m.id}｜${m.name}（${m.familyName || m.family || ''}）`,
    kind: 'module',
    id: m.id,
    family: m.family || '',
  }));
  const noiseText = '与用户主题、当前场景和在场人物完全无关的生硬拼贴，纯粹凑数。';
  const items = [...skeletonItems, ...moduleItems, { text: noiseText, kind: 'noise', id: '__noise__' }];

  const cfg = getDecisionConfig(globalSettings);
  const res = await scoreCandidates({
    items,
    state,
    instructions: DECISION_ARC_SETUP_INSTRUCTIONS,
    globalSettings,
    host,
    timeoutMs: cfg.arcTimeoutMs,
  });

  const scored = items.map((item, idx) => ({ ...item, score: Number(res.scores[idx]) || 0 }));
  const noiseScore = scored.find((x) => x.kind === 'noise')?.score ?? 0;
  const skeletonScored = scored.filter((x) => x.kind === 'skeleton').sort((a, b) => b.score - a.score);
  const moduleScored = scored.filter((x) => x.kind === 'module').sort((a, b) => b.score - a.score);
  const skeletonPick = skeletonScored[0];
  if (!skeletonPick) return null;

  const primary = moduleScored.filter((m) => m.score > noiseScore).slice(0, 3);
  const primaryIds = (primary.length > 0 ? primary : moduleScored.slice(0, 3)).map((m) => m.id);

  let spiceModuleId = null;
  if (spiceMix !== 'off') {
    const families = new Set(primary.map((m) => m.family).filter(Boolean));
    const spicePick = moduleScored.find((m) => !primaryIds.includes(m.id) && m.score > noiseScore && (!m.family || !families.has(m.family)));
    spiceModuleId = spicePick?.id || null;
  }

  return {
    skeletonId: skeletonPick.id,
    primaryModuleIds: primaryIds,
    spiceModuleId,
    selectionReason: `🧠 决策精选：骨架 ${skeletonPick.id}(${skeletonPick.score.toFixed(2)})｜模块 ${primaryIds.join(',')}${spiceModuleId ? `｜调剂 ${spiceModuleId}` : ''}`,
    durationMs: res.durationMs,
    protocolUsed: res.protocolUsed,
    scores: scored.map((x) => ({ id: x.id, kind: x.kind, score: x.score })),
  };
}

async function filterEventLeverageWithDecision({ arc, runtimeData, probe, globalSettings, host, rng }) {
  const used = collectActVectorIds(arc);
  const moduleIds = [...(arc.primaryModuleIds || []), arc.spiceModuleId].filter(Boolean);
  const modById = new Map((runtimeData?.storyArcVectors?.modules || []).map((m) => [m.id, m]));

  const modulePool = [];
  for (const id of moduleIds) {
    const mod = modById.get(id);
    for (const vec of mod?.vectors || []) {
      if (!vec?.id || used.has(vec.id)) continue;
      if (!checkItemEligibility(vec, probe, globalSettings)) continue;
      modulePool.push({ id: vec.id, moduleId: mod.id, text: vec.text });
    }
  }
  const macroPool = [];
  for (const dim of runtimeData?.storyArcVectors?.dimensions || []) {
    if (!MACRO_DIM_IDS.has(dim.id)) continue;
    for (const vec of dim.vectors || []) {
      if (!vec?.id || used.has(vec.id)) continue;
      if (!checkItemEligibility(vec, probe, globalSettings)) continue;
      macroPool.push({ id: vec.id, moduleId: dim.id, text: vec.text });
    }
  }

  const sampled = [
    ...sampleUnique(modulePool, 120, rng),
    ...sampleUnique(macroPool, 40, rng),
  ];
  if (sampled.length === 0) return null;

  const { text: cleanedContextText } = extractCleanedContext(host?.chat, 6, 1600);
  const state = [
    `【核心主题】: ${arc.themePrompt || '延续当前剧情'}`,
    `【场记诊断】: 场景 ${arc.diagnosis?.currentScene || '承接当前'}｜氛围 ${arc.diagnosis?.atmosphere || '自然'}｜关系 ${arc.diagnosis?.relationship || '如常'}`,
    `【本幕大纲】: ${arc.actPremise || arc.actTitle || '推动局势位移'}`,
    `【已发生、禁止重演】: ${arc.alreadyHappened || '承接最新剧情'}`,
    `【最近真实对话】:\n${cleanedContextText || '（暂无）'}`,
  ].join('\n\n');

  const cfg = getDecisionConfig(globalSettings);
  const res = await scoreCandidates({
    items: sampled.map((v) => ({ text: v.text })),
    state,
    instructions: DECISION_LEVERAGE_INSTRUCTIONS,
    globalSettings,
    host,
    timeoutMs: cfg.arcTimeoutMs,
  });

  return sampled
    .map((v, idx) => ({ ...v, score: Number(res.scores[idx]) || 0 }))
    .sort((a, b) => b.score - a.score)
    .slice(0, 20);
}

export async function createStoryArc({
  chatState, globalSettings, runtimeData, probe: probeInput, host,
  totalTurns = 5, userPitch = '', customModuleIds = null, customSkeletonId = null,
  contextTurns = null, spiceMix = null, pacingMode = null,
  onProgress = null, fetchImpl = null, rng = Math.random,
}) {
  const probe = probeInput || {
    turnCount: 0, isGroup: false, npcCount: null, affinityTier: null,
    lastUserIndex: -1, lastUserText: '', lastUserHash: '',
  };
  const startTime = Date.now();
  const themePrompt = String(userPitch || '').trim();
  const contextLayers = contextTurns ?? globalSettings?.arcContextTurns ?? DEFAULT_CONTEXT_LAYERS;
  const effectiveSpiceMix = spiceMix ?? globalSettings?.arcSpiceMix ?? 'light';
  const plannedTurns = Math.max(0, Math.floor(Number(totalTurns) || 0));
  const hasApi = hasWriterApi(globalSettings, host);
  const arcEngineMode = resolveArcEngineMode(globalSettings, host);
  const useDecision = arcEngineMode === 'dual_core' || arcEngineMode === 'decision_fast';

  let decisionSetup = null;
  if (useDecision) {
    onProgress?.({ stage: 1, label: '🧠 1/3 决策模型精选骨架与主模块' });
    try {
      decisionSetup = await selectArcSetupWithDecision({
        chatState,
        globalSettings,
        runtimeData,
        probe,
        host,
        themePrompt,
        actIndex: 1,
        actHistory: [],
        avoidSkeletonId: '',
        spiceMix: effectiveSpiceMix,
      });
    } catch {
      decisionSetup = null;
    }
  }

  let init = null;
  if (decisionSetup) {
    init = initArcMechanically({
      chatState, globalSettings, runtimeData, probe,
      customModuleIds, customSkeletonId, themePrompt, contextLayers, rng,
      error: null,
    });
    init.skeletonId = decisionSetup.skeletonId || init.skeletonId;
    init.primaryModuleIds = decisionSetup.primaryModuleIds || init.primaryModuleIds;
    init.spiceModuleId = decisionSetup.spiceModuleId || null;
    init.selectionReason = decisionSetup.selectionReason || init.selectionReason;
    init.engineType = arcEngineMode === 'dual_core' ? 'ai' : 'mechanical';
    init.modelName = arcEngineMode === 'dual_core' ? '双核旗舰（决策+LLM）' : '🧠 纯决策极速链';
  } else if (hasApi) {
    onProgress?.({ stage: 1, label: '1/3 场记诊断与真实伏笔雷达' });
    try {
      init = await initArcWithAI({
        chatState,
        globalSettings,
        runtimeData,
        probe,
        host,
        themePrompt,
        contextLayers,
        preferredModuleIds: customModuleIds,
        customSkeletonId,
        spiceMix: effectiveSpiceMix,
        fetchImpl,
        rng,
        actIndex: 1,
        actHistory: [],
        avoidSkeletonId: '',
      });
    } catch (err) {
      init = initArcMechanically({
        chatState, globalSettings, runtimeData, probe,
        customModuleIds, customSkeletonId, themePrompt, contextLayers, rng, error: err,
      });
    }
  } else {
    init = initArcMechanically({
      chatState, globalSettings, runtimeData, probe,
      customModuleIds, customSkeletonId, themePrompt, contextLayers, rng,
      error: globalSettings?.writerApi?.mode === 'mechanical' ? { code: 'MECHANICAL_ONLY', message: 'mechanical_only' } : { code: 'NO_API', message: 'no_api' },
    });
  }

  const allSkeletons = runtimeData?.storyArcSkeletons?.skeletons || [];
  const skeleton = init.skeleton
    || allSkeletons.find((s) => s.id === init.skeletonId)
    || allSkeletons[0]
    || { id: '', title: '故事链', beats: FALLBACK_BEATS };

  const arc = {
    arcId: `arc_${Date.now().toString(36)}`,
    engineType: init.engineType,
    modelName: init.modelName || (init.engineType === 'ai' ? 'AI总编剧' : '本地机械组装'),
    arcTitle: buildArcTitle(themePrompt, skeleton),
    themePrompt,
    skeletonId: skeleton.id || init.skeletonId || '',
    skeletonName: skeleton.title || '',
    skeletonBeats: skeleton.beats || FALLBACK_BEATS,
    primaryModuleIds: init.primaryModuleIds || [],
    spiceModuleId: init.spiceModuleId || null,
    selectionReason: init.selectionReason || '',
    pacingMode: pacingMode || (init.engineType === 'ai' ? 'ai_judge' : 'fixed_turns'),
    contextLayers,
    diagnosis: init.diagnosis,
    alreadyHappened: init.alreadyHappened || '',
    realHooks: buildHooksFromTexts(init.hookTexts),
    plannedTurns,
    totalTurns: plannedTurns,
    totalTurnsSpent: 0,
    actIndex: 1,
    actHistory: [],
    actTitle: '',
    actPremise: '',
    usedEventIds: [],
    isFinalAct: plannedTurns > 0 && plannedTurns <= 8,
    currentNodeIndex: 0,
    totalStages: 0,
    nodes: [],
    bgStatus: 'idle',
    bgStatusText: '',
    paused: false,
    engineMode: arcEngineMode,
    decisionFast: arcEngineMode === 'decision_fast',
    decisionMeta: decisionSetup
      ? {
        durationMs: decisionSetup.durationMs,
        protocolUsed: decisionSetup.protocolUsed,
        reason: decisionSetup.selectionReason,
      }
      : null,
    isFadingOut: false,
    completed: false,
    debug: {
      lastRawPreview: init.rawPreview || '',
      lastError: init.debugError || '',
    },
    fallbackReason: init.debugError || '',
    createdAt: Date.now(),
    updatedAt: Date.now(),
  };

  const ctx = { chatState, globalSettings, runtimeData, probe, host, fetchImpl, rng };

  let decisionCandidates = null;
  if (useDecision && decisionSetup) {
    try {
      onProgress?.({ stage: 2, label: '🧠 2/3 决策模型精准筛事件杠杆' });
      decisionCandidates = await filterEventLeverageWithDecision({ arc, runtimeData, probe, globalSettings, host, rng });
    } catch {
      decisionCandidates = null;
    }
  }

  if (arcEngineMode === 'decision_fast') {
    onProgress?.({ stage: 3, label: '🧠 3/3 纯决策极速编排（零 LLM 等待）' });
    const spine = buildMechanicalActSpine({
      arc,
      eventCandidates: decisionCandidates || buildEventCandidates({ arc, runtimeData, probe, globalSettings, rng }),
      skeleton,
      actNodeCount: computeActNodeCount(plannedTurns, 0),
      isFinalAct: arc.isFinalAct,
      rng,
    });
    applyActSpine(arc, spine, arc.isFinalAct);
  } else {
    if (arc.engineType === 'ai') {
      onProgress?.({ stage: 2, label: '2/3 规划第 1 幕宏观局势脊梁' });
    }
    await buildActSpineWithAI(arc, {
      ...ctx,
      alreadyHappened: arc.alreadyHappened,
      excludeIds: null,
      eventCandidatesOverride: decisionCandidates,
      wantHooks: arcEngineMode === 'dual_core',
    });
  }

  if (!arc.nodes.some((node) => node.status === 'ready')) {
    onProgress?.({ stage: 3, label: '3/3 机械兜底生成局势脊梁' });
    const candidates = decisionCandidates || buildEventCandidates({ arc, runtimeData, probe, globalSettings, rng });
    const spine = buildMechanicalActSpine({
      arc,
      eventCandidates: candidates,
      skeleton,
      actNodeCount: computeActNodeCount(plannedTurns, 0),
      isFinalAct: arc.isFinalAct,
      rng,
    });
    applyActSpine(arc, spine, arc.isFinalAct);
  }

  arc.updatedAt = Date.now();
  arc.durationMs = Date.now() - startTime;
  return arc;
}

export async function regenerateArcWithFreshVectors(arc, ctx = {}) {
  if (!arc) return null;
  return createStoryArc({
    ...ctx,
    totalTurns: Number(arc.plannedTurns) || 0,
    userPitch: arc.themePrompt || '',
    customModuleIds: null,
    customSkeletonId: null,
    contextTurns: arc.contextLayers || null,
    pacingMode: arc.pacingMode || null,
  });
}

/**
 * 兼容旧调用：把“扩幕”解释为直接滚入下一幕。
 */
export async function expandNextAct(arc, ctx = {}) {
  return rollNextActWithAI(arc, ctx);
}
