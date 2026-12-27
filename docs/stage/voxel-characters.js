// 模型名体素小人匹配目录
// 所有内置角色（含 GPT 6.1 TERRA / GEMINI 4 Neon / Step 5）均已切换为正式 .glb 体素资产，
// 保持 head / body / armA / armB / footA / footB / face_open / face_tight / face_happy 标准节点。

export const DEFAULT_FALLBACK_CHAR = Object.freeze({
  id: 'default_mimo',
  label: '默认陪练 (MiMo)',
  kind: 'glb',
  url: './assets/characters/boomerang/mimo.glb',
});

// 匹配优先级：具体子型号（如 Terra / Astra / Neon / Hydrogen / Carbon / Fable / Opus）优先于家族泛称（GPT / Gemini / Claude）
const CHARACTER_RULES = [
  // --- GPT 家族 ---
  {
    id: 'gpt_terra',
    label: 'GPT 6.1 TERRA',
    kind: 'glb',
    url: './assets/characters/hexarena/gpt_terra.glb',
    test: (s) => /(?:^|[^a-z])terra(?:\d|[^a-z]|$)/i.test(s),
  },
  {
    id: 'gpt_astra',
    label: 'GPT 6.2 ASTRA',
    kind: 'glb',
    url: './assets/characters/boomerang/astra.glb',
    test: (s) => /(?:^|[^a-z])astra(?:\d|[^a-z]|$)/i.test(s),
  },
  {
    id: 'gpt_sol',
    label: 'GPT 6.2 SOL',
    kind: 'glb',
    url: './assets/characters/sol.glb',
    test: (s) => /(?:^|[^a-z])sol(?:\d|[^a-z]|$)/i.test(s),
  },

  // --- Gemini 家族 ---
  {
    id: 'gemini_neon',
    label: 'GEMINI 4 Neon',
    kind: 'glb',
    url: './assets/characters/hexarena/gemini_neon.glb',
    test: (s) => /(?:^|[^a-z])neon(?:\d|[^a-z]|$)/i.test(s),
  },
  {
    id: 'gemini_helium',
    label: 'GEMINI Helium',
    kind: 'glb',
    url: './assets/characters/hexarena/gemini_helium.glb',
    test: (s) => /(?:^|[^a-z])helium(?:\d|[^a-z]|$)/i.test(s),
  },
  {
    id: 'gemini_hydrogen',
    label: 'GEMINI 4 Hydrogen',
    kind: 'glb',
    url: './assets/characters/gemini_hydrogen.glb',
    test: (s) => /(?:^|[^a-z])hydro(?:gen)?(?:\d|[^a-z]|$)/i.test(s)
      || (/(?:^|[^a-z])gemini(?:\d|[^a-z]|$)/i.test(s) && /(?:^|[^a-z])(?:gemini[_\-\s]?s|small)(?:\d|[^a-z]|$)/i.test(s)),
  },
  {
    id: 'gemini_carbon',
    label: 'GEMINI 4 Carbon',
    kind: 'glb',
    url: './assets/characters/gemini_carbon.glb',
    test: (s) => /(?:^|[^a-z])carbon(?:\d|[^a-z]|$)/i.test(s),
  },

  // --- Claude 家族 ---
  {
    id: 'claude_fable',
    label: 'Claude Fable / Sonnet',
    kind: 'glb',
    url: './assets/characters/fable.glb',
    test: (s) => /(?:^|[^a-z])(?:fable|sonnet)(?:\d|[^a-z]|$)/i.test(s),
  },
  {
    id: 'claude_opus',
    label: 'Claude Opus',
    kind: 'glb',
    url: './assets/characters/boomerang/opus.glb',
    test: (s) => /(?:^|[^a-z])(?:opus|claude|haiku)(?:\d|[^a-z]|$)/i.test(s),
  },

  // --- 其他计划选手与主流模型 ---
  {
    id: 'deepseek',
    label: 'DeepSeek',
    kind: 'glb',
    url: './assets/characters/deepseek.glb',
    test: (s) => /(?:^|[^a-z])deep\s*seek(?:\d|[^a-z]|$)/i.test(s),
  },
  {
    id: 'doubao',
    label: '小豆包',
    kind: 'glb',
    url: './assets/characters/boomerang/doubao.glb',
    test: (s) => /豆包/.test(s) || /(?:^|[^a-z])doubao(?:\d|[^a-z]|$)/i.test(s),
  },
  {
    id: 'qwen',
    label: 'Qwen',
    kind: 'glb',
    url: './assets/characters/qwen.glb',
    test: (s) => /千问|通义/.test(s) || /(?:^|[^a-z])qwen(?:\d|[^a-z]|$)/i.test(s),
  },
  {
    id: 'step',
    label: 'Step 5 (阶跃星辰)',
    kind: 'glb',
    url: './assets/characters/hexarena/step5.glb',
    test: (s) => /阶跃/.test(s) || /(?:^|[^a-z])step(?:fun)?(?:\d|[^a-z]|$)/i.test(s),
  },
  {
    id: 'glm',
    label: 'GLM',
    kind: 'glb',
    url: './assets/characters/boomerang/glm.glb',
    test: (s) => /智谱/.test(s) || /(?:^|[^a-z])(?:chat)?glm(?:\d|[^a-z]|$)/i.test(s),
  },
  {
    id: 'kimi',
    label: 'Kimi',
    kind: 'glb',
    url: './assets/characters/kimi.glb',
    test: (s) => /(?:^|[^a-z])(?:kimi|moonshot)(?:\d|[^a-z]|$)/i.test(s),
  },
  {
    id: 'grok',
    label: 'Grok',
    kind: 'glb',
    url: './assets/characters/boomerang/grok.glb',
    test: (s) => /(?:^|[^a-z])grok(?:\d|[^a-z]|$)/i.test(s),
  },
  {
    id: 'ernie',
    label: 'Ernie (文心)',
    kind: 'glb',
    url: './assets/characters/ernie.glb',
    test: (s) => /文心/.test(s) || /(?:^|[^a-z])ernie(?:\d|[^a-z]|$)/i.test(s),
  },
  {
    id: 'minimax',
    label: 'Minimax M4',
    kind: 'glb',
    url: './assets/characters/hexarena/minimax.glb',
    test: (s) => /(?:^|[^a-z])minimax(?:\d|[^a-z]|$)/i.test(s),
  },
  {
    id: 'hy4',
    label: 'Hy4 (混元)',
    kind: 'glb',
    url: './assets/characters/hexarena/hy4.glb',
    test: (s) => /混元/.test(s) || /(?:^|[^a-z])(?:hy|hunyuan)(?:\d|[^a-z]|$)/i.test(s),
  },
  {
    id: 'mimo',
    label: 'MiMo',
    kind: 'glb',
    url: './assets/characters/boomerang/mimo.glb',
    test: (s) => /(?:^|[^a-z])mimo(?:\d|[^a-z]|$)/i.test(s),
  },

  // --- 家族泛称（放最后，避免覆盖具体子型号） ---
  {
    id: 'gpt_generic',
    label: 'GPT (Sol)',
    kind: 'glb',
    url: './assets/characters/sol.glb',
    test: (s) => /(?:^|[^a-z])(?:chat)?gpt(?:\d|[^a-z]|$)/i.test(s) || /(?:^|[^a-z])openai(?:\d|[^a-z]|$)/i.test(s),
  },
  {
    id: 'gemini_generic',
    label: 'Gemini (Carbon)',
    kind: 'glb',
    url: './assets/characters/gemini_carbon.glb',
    test: (s) => /(?:^|[^a-z])gemini(?:\d|[^a-z]|$)/i.test(s),
  },
];

// 匿名/陪练名显式拦截（防止队伍名意外命中模型名时破坏匿名识别；仅在整串或去队名后仍是匿名标记时触发）
const ANON_MODEL_RE = /^(?:p\d+|player\d*|bot\d*|rookie|rookie_follow|baseline|baseline_stock|baseline_basic|mid_balanced|mid_extreme_top|mid_energy|mid_melee|mid_mixed|strong_balanced|strong_melee|strong_ranged|strong_sniper|strong_control|strong_energy|solo)$/i;

/**
 * 根据选手名匹配体素小人规格。
 * 支持 `{team_name}_{model_name}`（团队赛）、`{model_name}`（个人赛）以及大小写/版本号变体。
 * 匿名选手或陪练平滑回退到统一默认形象。
 */
export function resolveCharacterSpec(name) {
  const raw = String(name || '').trim();
  if (!raw) return DEFAULT_FALLBACK_CHAR;
  if (ANON_MODEL_RE.test(raw)) return DEFAULT_FALLBACK_CHAR;

  // 若包含下划线分隔（如 Polar_GPT5 / Polar_p1 / Team_Alpha_p1），先检查末尾匿名标记，再优先匹配队名之后的片段
  const lastSep = raw.lastIndexOf('_');
  if (lastSep > 0 && lastSep < raw.length - 1) {
    const lastSeg = raw.slice(lastSep + 1).trim();
    if (/^(?:p\d+|player\d*|bot\d*)$/i.test(lastSeg)) return DEFAULT_FALLBACK_CHAR;
  }
  const sepIdx = raw.indexOf('_');
  if (sepIdx > 0 && sepIdx < raw.length - 1) {
    const tail = raw.slice(sepIdx + 1).trim();
    if (ANON_MODEL_RE.test(tail)) return DEFAULT_FALLBACK_CHAR;
    for (const rule of CHARACTER_RULES) {
      if (rule.test(tail)) return rule;
    }
  }

  for (const rule of CHARACTER_RULES) {
    if (rule.test(raw)) return rule;
  }
  return DEFAULT_FALLBACK_CHAR;
}

// 保留导出签名以兼容既有调用方；当前所有内置角色均使用正式 .glb 资产
export function buildProceduralCharacter(_proceduralId) {
  return null;
}

// 供调试与文档自检导出的内置映射目录
export const BUILTIN_CHARACTER_MAP = [
  ...CHARACTER_RULES.map(({ id, label, kind, url, proceduralId }) => ({
    id, label, kind, target: kind === 'glb' ? url : `procedural:${proceduralId}`,
  })),
  {
    id: DEFAULT_FALLBACK_CHAR.id,
    label: DEFAULT_FALLBACK_CHAR.label,
    kind: DEFAULT_FALLBACK_CHAR.kind,
    target: DEFAULT_FALLBACK_CHAR.url,
  },
];