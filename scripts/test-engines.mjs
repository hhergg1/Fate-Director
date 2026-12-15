import test from 'node:test';
import assert from 'node:assert/strict';

import {
  MAX_CUE_CHARS,
  MAX_CUE_WITH_DICE_CHARS,
  PROMPT_TAG,
} from '../src/constants.js';
import {
  getGlobalSettings,
  getChatState,
  exportEngineConfig,
  validateAndImportConfig,
  validateAndImportPack,
} from '../src/storage.js';
import { clearDataCache, getMergedRuntimeData, loadBaseData } from '../src/dataLoader.js';
import { probeContext } from '../src/contextProbe.js';
import { stripInlineRoll } from '../src/inlineRollParser.js';
import { roll1d100, rollWithScale, shortTierLabel, validateDiceScale } from '../src/diceEngine.js';
import { composeCuePrompt } from '../src/promptComposer.js';
import {
  createStoryArc,
  parseCustomHeaders,
  testWriterConnection,
} from '../src/storyArcEngine.js';
import { createLifecycleController } from '../src/lifecycle.js';

function createMockHost({ chat = [], r18Lock = true, triggerRate = 100 } = {}) {
  const prompts = {};
  const host = {
    chat,
    chatMetadata: {},
    extensionSettings: {},
    extensionPrompts: prompts,
    extension_prompt_types: { IN_CHAT: 1 },
    groupId: null,
    groups: [],
    characters: [{ name: 'Alice', description: 'Calm and sharp-tongued maid.', personality: 'Rational, observant' }],
    characterId: 0,
    setExtensionPrompt(key, val) {
      prompts[key] = val;
    },
    saveSettingsDebounced() {},
    saveMetadata() {},
  };
  const gs = getGlobalSettings(host);
  gs.r18Lock = r18Lock;
  gs.triggerRate = triggerRate;
  return host;
}

test('1. 静态词库包数据完整性校验', async () => {
  clearDataCache();
  const base = await loadBaseData();
  assert.equal(base.singleTurnPool.gravityDimensions.length, 16);
  assert.equal(base.singleTurnPool.modules.length, 24);
  const totalSingleCards = base.singleTurnPool.modules.reduce((s, m) => s + m.cards.length, 0);
  assert.equal(totalSingleCards, 516);
  for (const mod of base.singleTurnPool.modules) {
    for (const card of mod.cards) {
      assert.ok(Array.isArray(card.motifs) && card.motifs.length <= 2, `${card.id} 母题必须是 0~2 个数组`);
      assert.ok(Array.isArray(card.contextReq), `${card.id} 必须有标准化的 contextReq 数组`);
      assert.ok([1, 2, 3].includes(card.intensity), `${card.id} 必须有 1~3 的 intensity`);
      assert.ok(card.mood, `${card.id} 必须有氛围标签`);
    }
  }
  const nsfwPhases = new Set(base.singleTurnPool.modules.find((m) => m.id === 'nsfw_play').cards.map((c) => c.phase));
  assert.deepEqual([...nsfwPhases].sort(), ['aftercare', 'foreplay', 'reversal', 'sensory', 'tempo']);
  assert.equal(base.singleTurnPool.delayedSeeds.length, 28);
  for (const seed of base.singleTurnPool.delayedSeeds) {
    assert.ok(seed.branches && seed.branches.warm && seed.branches.comedic && seed.branches.suspense, `${seed.id} 必须有三分支`);
  }
  assert.equal(base.singleTurnPool.contrastFormulas.length, 16);
  assert.equal(base.singleTurnPool.negativeConstraints.length, 40);
  assert.equal(base.furnaceAndSlots.slotTemplates.length, 30);
  const tracks = Object.values(base.furnaceAndSlots.furnace);
  assert.equal(tracks.length, 7);
  let furnaceCombos = 0;
  for (const track of tracks) {
    furnaceCombos += track.action.length * track.image.length;
    assert.equal(track.actionGroups.length, track.action.length);
    assert.equal(track.imageGroups.length, track.image.length);
    assert.ok(track.actionGroups.every((g) => /^G\d$/.test(g)));
    assert.ok(track.imageGroups.every((g) => /^G\d$/.test(g)));
  }
  assert.equal(furnaceCombos, 9472);
  assert.equal(base.storyArcVectors.dimensions.length, 12);
  assert.equal(base.storyArcVectors.modules.length, 31);
  const arcTotal =
    base.storyArcVectors.dimensions.reduce((s, d) => s + d.vectors.length, 0) +
    base.storyArcVectors.modules.reduce((s, m) => s + m.vectors.length, 0);
  assert.equal(arcTotal, 3585);
  assert.equal(base.storyArcSkeletons.skeletons.length, 28);
  assert.equal(base.storyArcSkeletons.twistModifiers.length, 10);
  assert.equal(Object.keys(base.storyArcVectors.beatRoleAffinity).length, 5);
  assert.equal(Object.keys(base.storyArcVectors.hybridCompatibility).length, 7);
  const ids = [
    ...base.singleTurnPool.modules.flatMap((m) => m.cards.map((c) => c.id)),
    ...base.storyArcVectors.modules.flatMap((m) => m.vectors.map((v) => v.id)),
    ...base.storyArcVectors.dimensions.flatMap((d) => d.vectors.map((v) => v.id)),
    ...base.storyArcSkeletons.skeletons.map((s) => s.id),
    ...base.storyArcSkeletons.twistModifiers.map((t) => t.id),
  ];
  assert.equal(new Set(ids).size, ids.length, '全库 ID 必须唯一');
});

test('2. 两阶段 Pending -> Commit、白名单免疫与 Stop 无条件清空', async () => {
  const base = await loadBaseData();
  const chat = [
    { is_user: true, mes: '早安，今天天气不错。' },
  ];
  const host = createMockHost({ chat });
  // 本用例验证事务生命周期：先关掉会合法抢占核心产出的多元化新轨，保证注入头稳定。
  getGlobalSettings(host).dailySubModules = {
    cards: true, slots: false, furnace: false, contrast: false, foreshadowing: false, negativeConstraints: false,
  };
  const lifecycle = createLifecycleController({
    host,
    getRuntimeData: () => Promise.resolve(getMergedRuntimeData(base, getGlobalSettings(host))),
  });

  // blocked generation type: quiet -> must skip and clear @D0
  host.setExtensionPrompt(PROMPT_TAG, 'stale', 1, 0, false);
  await lifecycle.handleGenerateInterceptor(chat, 0, () => {}, 'quiet');
  assert.equal(host.extensionPrompts[PROMPT_TAG], '');
  assert.equal(lifecycle.getPendingTurn(), null);

  // normal run in user_tail mode
  await lifecycle.handleGenerateInterceptor(chat, 0, () => {}, 'normal');
  const pending = lifecycle.getPendingTurn();
  assert.ok(pending && pending.cueText.length > 0);
  // Stop clears live cue and pending
  lifecycle.clearLiveCue('stopped');
  assert.equal(lifecycle.getPendingTurn(), null);
  assert.equal(host.extensionPrompts[PROMPT_TAG], '');

  // normal run + user_tail prompt-ready attachment + commit
  await lifecycle.handleGenerateInterceptor(chat, 0, () => {}, 'normal');
  const payload = {
    dryRun: false,
    chat: [{ role: 'user', content: '早安，今天天气不错。' }],
  };
  lifecycle.handleChatCompletionPromptReady(payload);
  assert.ok(payload.chat[0].content.includes('[本轮事件火花') || payload.chat[0].content.includes('命运判定'));
  // Original saved chat mes MUST remain untouched
  assert.equal(host.chat[0].mes, '早安，今天天气不错。');
  assert.equal(lifecycle.getLastTurnReport().status, 'never', '生成期不得提前展示本轮结果');
  assert.ok(lifecycle.getInFlightTurn()?.inFlight, '生成期应只有非剧透在途状态');

  chat.push({ is_user: false, mes: '早安，刚煮好了红茶。' });
  const commitRes = await lifecycle.commitReceivedMessage(1);
  assert.equal(commitRes.committed, true);
  assert.equal(lifecycle.getLastTurnReport().deliveryCheck.attached, true, '落地后才揭晓投递校验');
  assert.ok(chat[1].extra?.fate_director);
});

test('3. [r]/【r】行内骰子解析与正文中间括号安全隔离', () => {
  const s1 = stripInlineRoll('试着推开那扇门 [r+15:观察门锁]');
  assert.equal(s1.cleanText, '试着推开那扇门');
  assert.deepEqual(s1.rollSpec.modifier, 15);
  assert.equal(s1.rollSpec.intent, '观察门锁');

  const s2 = stripInlineRoll('【r+】 悄悄翻找抽屉');
  assert.equal(s2.cleanText, '悄悄翻找抽屉');
  assert.equal(s2.rollSpec.mode, 'adv');

  const s3 = stripInlineRoll('我在想[r]这个记号该放哪里比较好');
  assert.equal(s3.rollSpec, null);
  assert.equal(s3.cleanText, '我在想[r]这个记号该放哪里比较好');
});

test('4. promptComposer 硬预算截断与违禁标签清洗', () => {
  const cue = composeCuePrompt({
    singleDecision: {
      triggered: true,
      focus: '眼神试探',
      title: '测试长标题',
      cueText: '【当前状态信息】<think>坏标签</think>' + '测试内容，'.repeat(90),
    },
    diceDecision: {
      roll: 96,
      tierLabel: '命运高光',
      tierCue: '<<<|catgodml|><options>顺利达成',
      anomaly: '微光 · 铃响',
    },
    directiveStrength: 'strong',
  });
  assert.ok(!cue.includes('【当前状态信息】'));
  assert.ok(!cue.includes('<think>'));
  assert.ok(!cue.includes('<<<|catgodml|'));
  assert.ok(!cue.includes('<options>'));
  assert.ok(cue.length <= MAX_CUE_WITH_DICE_CHARS);

  const plainCue = composeCuePrompt({
    singleDecision: {
      triggered: true,
      focus: '动作微调',
      title: '长文本',
      cueText: '非常长的动作描写，'.repeat(80),
    },
  });
  assert.ok(plainCue.length <= MAX_CUE_CHARS);
});

test('5. minTurn: 6 与 r18Lock 安全门控校验', async () => {
  const base = await loadBaseData();
  const host = createMockHost({ chat: [{ is_user: true, mes: '你好' }], r18Lock: true, triggerRate: 100 });
  const cs = getChatState(host);
  const gs = getGlobalSettings(host);
  const probe = probeContext(host);
  assert.equal(probe.turnCount, 1);

  // Set only ensemble_banter active and force high draws: minTurn=6 cards and nsfw_play cards must not trigger
  cs.blocks.nsfw_play = 'x1';
  cs.blocks.life_friction = 'x1';
  const runtime = getMergedRuntimeData(base, gs);
  const { planSingleTurn } = await import('../src/singleTurnEngine.js');
  for (let i = 0; i < 20; i++) {
    const res = planSingleTurn(cs, gs, runtime, probe, { forceTrigger: true });
    if (res.triggered && res.cardId) {
      assert.ok(!res.cardId.startsWith('nsfw_play'));
      assert.ok(!res.cardId.startsWith('edge_tease_'));
    }
  }
});

test('6. 日常 pre-stage / skipNextTurn / rerollForSwipe 事务联动', async () => {
  const base = await loadBaseData();
  const chat = [{ is_user: true, mes: '今晚吃什么？' }];
  const host = createMockHost({ chat });
  const lifecycle = createLifecycleController({
    host,
    getRuntimeData: () => Promise.resolve(getMergedRuntimeData(base, getGlobalSettings(host))),
  });

  const staged = await lifecycle.stageNextCue();
  assert.ok(staged && staged.rawCue.length > 0);
  assert.ok(getChatState(host).stagedCue);

  await lifecycle.handleGenerateInterceptor(chat, 0, () => {}, 'normal');
  assert.equal(lifecycle.getPendingTurn().cueText, staged.rawCue);
  chat.push({ is_user: false, mes: '随便做点吧。' });
  await lifecycle.commitReceivedMessage(1);
  assert.equal(getChatState(host).stagedCue, null);

  // Skip next turn
  lifecycle.toggleSkipNextTurn();
  chat.push({ is_user: true, mes: '好的。' });
  await lifecycle.handleGenerateInterceptor(chat, 2, () => {}, 'normal');
  assert.ok(lifecycle.getInFlightTurn()?.inFlight, '在途回合不得提前暴露结果');
  chat.push({ is_user: false, mes: '嗯。' });
  await lifecycle.commitReceivedMessage(3);
  assert.equal(lifecycle.getLastTurnReport().status, 'skipped_manual');
  assert.equal(getChatState(host).skipNextTurn, false);

  // rerollForSwipe unlocks swipe cache and stages next card
  const rerolled = await lifecycle.rerollForSwipe();
  assert.ok(rerolled && getChatState(host).stagedCue);
});

test('7. diceEngine 1d100 优劣势与 %11 双数异变', async () => {
  const base = await loadBaseData();
  const host = createMockHost();
  const gs = getGlobalSettings(host);
  const cs = getChatState(host);
  const res = roll1d100(
    { mode: 'adv', modifier: 0, intent: '拆锁' },
    cs,
    getMergedRuntimeData(base, gs),
    gs,
    (() => {
      const seq = [0.10, 0.21, 0.5, 0.5]; // rolls 11 and 22 -> adv takes 22 -> 22 % 11 === 0 anomaly!
      let idx = 0;
      return () => seq[idx++ % seq.length];
    })(),
  );
  assert.equal(res.roll, 22);
  assert.ok(res.anomaly && res.anomaly.length > 0);
});

test('8. parseCustomHeaders 与两阶段 AI 总编剧请求携带自定义标头', async () => {
  const parsed = parseCustomHeaders('# comment\nx-opencode-session: st-ocg-session-01\r\nX-Custom-Foo: bar:baz');
  assert.deepEqual(parsed, {
    'x-opencode-session': 'st-ocg-session-01',
    'X-Custom-Foo': 'bar:baz',
  });

  const parsedJson = parseCustomHeaders('{"x-opencode-session": "st-ocg-session-01"}');
  assert.deepEqual(parsedJson, { 'x-opencode-session': 'st-ocg-session-01' });

  const base = await loadBaseData();
  const chat = [
    { is_user: true, is_system: false, name: 'Player', mes: '快圣诞节了，你想举办派对吗？' },
    { is_user: false, is_system: false, name: 'Alice', mes: '如果只请几个熟人倒也不错。' },
  ];
  const host = createMockHost({ chat });
  const gs = getGlobalSettings(host);
  gs.writerApi = {
    mode: 'openai',
    endpoint: 'https://mock.local/v1',
    apiKey: 'test-key',
    model: 'mock-writer',
    customHeaders: 'x-opencode-session: st-ocg-session-01',
    timeoutMs: 15000,
  };

  const capturedRequests = [];
  let callNum = 0;
  const mockFetch = async (url, init) => {
    callNum += 1;
    capturedRequests.push({ url, headers: init.headers, body: JSON.parse(init.body) });
    if (callNum === 1) {
      return {
        ok: true,
        async json() {
          return {
            choices: [{
              message: {
                content: JSON.stringify({
                  contextDiagnosis: {
                    currentScene: '客厅商量圣诞派对',
                    atmosphere: '期待轻松',
                    relationshipState: '默契熟稔',
                    characterAnchors: [{ name: 'Alice', voiceAndTraits: '冷静温和' }],
                    unresolvedHooks: [],
                  },
                  selection: {
                    skeletonId: 'SK01',
                    primaryModuleIds: ['M01', 'M08'],
                    spiceModuleId: 'M06',
                    selectionReason: '贴合圣诞聚会氛围',
                  },
                }),
              },
            }],
          };
        },
      };
    }
    return {
      ok: true,
      async json() {
        return {
          choices: [{
            message: {
              content: JSON.stringify({
                arcTitle: '暖冬圣诞夜派对',
                corePremise: '从清单采购到交换礼物的温馨聚会',
                totalActs: 1,
                actOutline: ['温馨圣诞'],
                nodes: [
                  {
                    index: 1, stage: '起势', targetTurns: 2, hiddenTitle: '清单与糖霜',
                    keywordsUsed: ['小疏漏'], dramaticGoal: '筹备的忙碌与默契',
                    situationCue: 'Alice把圣诞采购清单折好放上茶几，却发现热红酒香料漏记了一味，她顺势看向你征求今晚菜单的意见。',
                    exitHint: '两人敲定分工准备出门', fallbackPivot: '若玩家不想出门则改由线上订购',
                  },
                ],
              }),
            },
          }],
        };
      },
    };
  };

  const arc = await createStoryArc({
    chatState: getChatState(host),
    globalSettings: gs,
    runtimeData: getMergedRuntimeData(base, gs),
    probe: probeContext(host),
    host,
    totalTurns: 5,
    userPitch: '圣诞节派对',
    // 指定风味模块 → custom_guided，仍完整走两阶段 AI 总编剧（本用例只验证自定义标头）。
    customModuleIds: ['M01'],
    fetchImpl: mockFetch,
  });

  assert.equal(arc.engineType, 'ai');
  assert.equal(arc.arcTitle, '暖冬圣诞夜派对');
  assert.equal(capturedRequests.length, 2);
  for (const req of capturedRequests) {
    assert.equal(req.headers['x-opencode-session'], 'st-ocg-session-01');
  }
});

test('9. 故事链 API 超时/失败无感机械降级且保留主题词', async () => {
  const base = await loadBaseData();
  const host = createMockHost({ chat: [{ is_user: true, mes: '开始吧' }] });
  const gs = getGlobalSettings(host);
  gs.writerApi = {
    mode: 'openai',
    endpoint: 'https://mock.local/v1',
    apiKey: 'k',
    model: 'm',
    timeoutMs: 2500,
  };

  const failingFetch = async () => ({ ok: false, status: 502 });
  const arc = await createStoryArc({
    chatState: getChatState(host),
    globalSettings: gs,
    runtimeData: getMergedRuntimeData(base, gs),
    probe: probeContext(host),
    host,
    totalTurns: 5,
    userPitch: '圣诞节派对',
    fetchImpl: failingFetch,
  });
  // 纯净主题模式不选模块，但有编剧通道时脊梁仍尝试走 AI：失败后机械降级，主题词必须保留。
  assert.equal(arc.engineType, 'ai');
  assert.ok(arc.fallbackReason.includes('502'));
  assert.ok(arc.arcTitle.includes('圣诞节派对'));
  assert.ok(arc.nodes.length > 0 && arc.nodes.every((n) => typeof n.situationGoal === 'string'));
});

test('10. 配置与卡包 Schema 解耦导入导出校验', () => {
  const host = createMockHost();
  const gs = getGlobalSettings(host);
  gs.customCards.push({ id: 'C_1', moduleId: 'life_friction', title: '茶杯', text: '测试', level: 'L1' });

  const exportedCfg = exportEngineConfig(gs);
  assert.equal(exportedCfg.schema, 'fate-director-config-v1');
  assert.equal(exportedCfg.config.customCards, undefined);

  const badImport = validateAndImportConfig('{ bad json', gs);
  assert.equal(badImport.ok, false);
  assert.ok(badImport.error.length > 0);

  const goodImport = validateAndImportConfig(JSON.stringify(exportedCfg), gs);
  assert.equal(goodImport.ok, true);
  assert.equal(goodImport.merged.customCards.length, 1);

  const badPack = validateAndImportPack(JSON.stringify({ schema: 'wrong' }), gs);
  assert.equal(badPack.ok, false);
});

test('11. CORS Failed to fetch 自动回退酒馆 /proxy/ 转发并附带 CSRF 与自定义标头', async () => {
  const host = createMockHost();
  host.getRequestHeaders = () => ({ 'Content-Type': 'application/json', 'X-CSRF-Token': 'csrf-abc-123' });
  const gs = getGlobalSettings(host);
  gs.writerApi = {
    mode: 'openai',
    endpoint: 'https://opencode.ai/zen/go/v1/',
    apiKey: 'sk-test',
    model: 'deepseek-v4.1-flash',
    customHeaders: 'x-opencode-session: st-ocg-session-01',
    corsProxy: 'auto',
    timeoutMs: 15000,
  };

  const calls = [];
  const corsBlockingFetch = async (url, init) => {
    calls.push({ url, headers: init.headers });
    if (String(url).startsWith('https://')) {
      throw new TypeError('Failed to fetch');
    }
    return {
      ok: true,
      status: 200,
      async json() {
        return { choices: [{ message: { content: '{"ok":true}' } }] };
      },
    };
  };

  const res = await testWriterConnection(gs, host, corsBlockingFetch);
  assert.equal(res.ok, true);
  assert.equal(res.viaProxy, true);
  assert.equal(calls.length, 2);
  assert.equal(calls[0].url, 'https://opencode.ai/zen/go/v1/chat/completions');
  assert.equal(calls[1].url, '/proxy/' + encodeURIComponent('https://opencode.ai/zen/go/v1/chat/completions'));
  assert.equal(calls[1].headers['X-CSRF-Token'], 'csrf-abc-123');
  assert.equal(calls[1].headers['x-opencode-session'], 'st-ocg-session-01');

  // Verify clear Chinese actionable message when /proxy/ returns 404 (disabled)
  const disabledProxyFetch = async (url) => {
    if (String(url).startsWith('https://')) throw new TypeError('Failed to fetch');
    return { ok: false, status: 404, async text() { return 'Not Found'; } };
  };
  await assert.rejects(
    () => testWriterConnection(gs, host, disabledProxyFetch),
    /enableCorsProxy: true/,
  );

  // Verify st_profile forwards customHeaders via overridePayload.custom_include_headers
  let capturedProfileCall = null;
  host.extensionSettings.connectionManager = { profiles: [{ id: 'ocg-id', name: 'ocg' }] };
  host.ConnectionManagerRequestService = {
    async sendRequest(profileId, messages, maxTokens, custom, overridePayload) {
      capturedProfileCall = { profileId, messages, maxTokens, custom, overridePayload };
      return { content: '{"ok":true}' };
    },
  };
  gs.writerApi = {
    mode: 'st_profile',
    profileId: 'ocg-id',
    customHeaders: 'x-opencode-session: st-ocg-session-01',
    timeoutMs: 15000,
  };
  const profRes = await testWriterConnection(gs, host);
  assert.equal(profRes.ok, true);
  assert.equal(capturedProfileCall.profileId, 'ocg-id');
  assert.equal(capturedProfileCall.custom.includePreset, true);
  assert.equal(
    capturedProfileCall.overridePayload.custom_include_headers,
    'x-opencode-session: "st-ocg-session-01"',
  );
});

// ===================== 12. 内置 5 套 11 档命运刻度 =====================

test('12. 内置命运刻度：5 套 × 11 档，1–100 全覆盖且短标签严格唯一', async () => {
  const base = await loadBaseData();
  const dials = base.diceAndPresets?.dials || {};
  assert.deepEqual(
    Object.keys(dials).sort(),
    ['combat', 'daily', 'edge_tease', 'nsfw_play', 'romance'].sort(),
    '内置刻度必须恰好 5 套（新增 combat，旧 drama 并入 daily）',
  );

  for (const [id, scale] of Object.entries(dials)) {
    assert.equal(scale.id, id);
    assert.equal(scale.tiers.length, 11, `${id} 必须为 11 档`);
    const validation = validateDiceScale(scale);
    assert.equal(validation.ok, true, `${id} 必须 1–100 无断层无重叠：${validation.messages.join('; ')}`);
    const shorts = scale.tiers.map((tier) => shortTierLabel(tier.label));
    assert.equal(new Set(shorts).size, 11, `${id} 的 11 个短标签必须严格唯一：${shorts.join(',')}`);

    for (const tier of scale.tiers) {
      for (const key of ['min', 'max', 'tier', 'label', 'color', 'cue']) {
        assert.ok(tier[key] !== undefined && tier[key] !== '', `${id} 档 ${tier.min}-${tier.max} 缺字段 ${key}`);
      }
      // 每个档位的上下边界都必须真实可命中（覆盖断言之外的运行时抽查）。
      for (const roll of [tier.min, tier.max]) {
        const res = rollWithScale(scale, {}, {}, () => (roll - 0.5) / 100, base);
        assert.equal(res.roll, roll);
        assert.equal(res.tier, tier.tier, `${id} 点数 ${roll} 应命中 ${tier.tier}`);
      }
    }
  }

  assert.equal(dials.drama, undefined, '内置 drama 刻度必须已移除（旧自定义 drama 仍可存在）');
  assert.equal(base.diceAndPresets.presets.find((p) => p.id === 'mystery')?.dial, 'daily', '悬念预设必须改指 daily');
});
