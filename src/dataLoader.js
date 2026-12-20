import { getActiveDailyLexicon, getActiveStoryLexicon } from './core/lexiconRegistry.js';

let cachedBaseData = null;

async function defaultFetchJson(filename) {
  const url = new URL(`../data/${filename}`, import.meta.url);
  if (url.protocol === 'file:' && typeof process !== 'undefined' && process.versions?.node) {
    const { readFile } = await import('node:fs/promises');
    const text = await readFile(url, 'utf8');
    return JSON.parse(text);
  }
  const resp = await fetch(url);
  if (!resp.ok) {
    throw new Error(`Failed to load ${filename}: HTTP ${resp.status}`);
  }
  return resp.json();
}

export async function loadBaseData(customReader = defaultFetchJson) {
  if (cachedBaseData) return cachedBaseData;

  const [singleTurnPool, furnaceAndSlots, diceAndPresets, storyLexicon] =
    await Promise.all([
      customReader('single_turn_pool.json'),
      customReader('furnace_and_slots.json'),
      customReader('dice_and_presets.json'),
      customReader('story_lexicon.json'),
    ]);

  cachedBaseData = Object.freeze({
    singleTurnPool,
    furnaceAndSlots,
    diceAndPresets,
    storyLexicon,
  });
  return cachedBaseData;
}

export function clearDataCache() {
  cachedBaseData = null;
}

export function getMergedRuntimeData(baseData, globalSettings) {
  const customScales = globalSettings?.customDiceScales || {};
  // 官方词库只读；运行视图统一走 Overlay 注册表（官方 → 改写 → 已启用扩展包 → 旧 customCards）。
  // activeOnly 会把被屏蔽/停用的条目过滤掉，也不再直接修改 baseData。
  const daily = getActiveDailyLexicon(baseData, globalSettings);
  const storyLexicon = getActiveStoryLexicon(baseData, globalSettings);

  const dials = { ...baseData.diceAndPresets.dials };
  for (const [dialId, override] of Object.entries(customScales)) {
    if (dials[dialId] && override && Array.isArray(override.tiers)) {
      dials[dialId] = { ...dials[dialId], ...override };
    }
  }

  return {
    singleTurnPool: {
      ...baseData.singleTurnPool,
      gravityDimensions: daily.gravityDimensions,
      modules: daily.modules,
      delayedSeeds: daily.delayedSeeds,
      contrastFormulas: daily.contrastFormulas,
      negativeConstraints: daily.negativeConstraints,
    },
    furnaceAndSlots: {
      ...baseData.furnaceAndSlots,
      slotTemplates: daily.slotTemplates,
      slotBanks: daily.slotBanks,
      furnace: daily.furnace,
    },
    diceAndPresets: {
      ...baseData.diceAndPresets,
      dials,
    },
    storyLexicon,
  };
}
