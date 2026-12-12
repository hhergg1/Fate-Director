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

  const [singleTurnPool, furnaceAndSlots, diceAndPresets, storyArcVectors, storyArcSkeletons] =
    await Promise.all([
      customReader('single_turn_pool.json'),
      customReader('furnace_and_slots.json'),
      customReader('dice_and_presets.json'),
      customReader('story_arc_vectors.json'),
      customReader('story_arc_skeletons.json'),
    ]);

  cachedBaseData = Object.freeze({
    singleTurnPool,
    furnaceAndSlots,
    diceAndPresets,
    storyArcVectors,
    storyArcSkeletons,
  });
  return cachedBaseData;
}

export function clearDataCache() {
  cachedBaseData = null;
}

export function getMergedRuntimeData(baseData, globalSettings) {
  const customCards = Array.isArray(globalSettings?.customCards) ? globalSettings.customCards : [];
  const customScales = globalSettings?.customDiceScales || {};

  const modules = baseData.singleTurnPool.modules.map((mod) => {
    const extras = customCards.filter((c) => c.moduleId === mod.id);
    if (extras.length === 0) return mod;
    const overrideMap = new Map(extras.map((e) => [e.id, e]));
    const mergedCards = mod.cards.map((c) => (overrideMap.has(c.id) ? { ...c, ...overrideMap.get(c.id) } : c));
    for (const extra of extras) {
      if (!mod.cards.some((c) => c.id === extra.id)) {
        mergedCards.push(extra);
      }
    }
    return { ...mod, cards: mergedCards };
  });

  const dials = { ...baseData.diceAndPresets.dials };
  for (const [dialId, override] of Object.entries(customScales)) {
    if (dials[dialId] && override && Array.isArray(override.tiers)) {
      dials[dialId] = { ...dials[dialId], ...override };
    }
  }

  return {
    singleTurnPool: {
      ...baseData.singleTurnPool,
      modules,
    },
    furnaceAndSlots: baseData.furnaceAndSlots,
    diceAndPresets: {
      ...baseData.diceAndPresets,
      dials,
    },
    storyArcVectors: baseData.storyArcVectors,
    storyArcSkeletons: baseData.storyArcSkeletons,
  };
}
