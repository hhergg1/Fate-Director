import { reportError } from './core/diagnostics.js';

export function probeContext(host, chatSnapshot) {
  const result = {
    turnCount: 0,
    isGroup: false,
    npcCount: null,
    affinityTier: null,
    lastUserIndex: -1,
    lastUserText: '',
    lastUserHash: '',
  };

  try {
    const chat = Array.isArray(chatSnapshot) ? chatSnapshot : Array.isArray(host?.chat) ? host.chat : [];
    let userCount = 0;
    for (let i = 0; i < chat.length; i++) {
      const m = chat[i];
      if (!m || m.is_system) continue;
      if (m.is_user) {
        userCount++;
        result.lastUserIndex = i;
        result.lastUserText = String(m.mes || '');
      }
    }
    result.turnCount = Math.max(userCount, Math.floor(chat.length / 2));
    result.lastUserHash = simpleHash(`${result.lastUserIndex}:${result.lastUserText}`);

    if (host?.groupId) {
      result.isGroup = true;
      const groups = Array.isArray(host?.groups) ? host.groups : [];
      const grp = groups.find((g) => g.id === host.groupId);
      if (grp && Array.isArray(grp.members)) {
        result.npcCount = grp.members.length;
      }
    }

    const extPrompts = host?.extensionPrompts;
    if (extPrompts && typeof extPrompts === 'object') {
      let combined = '';
      for (const val of Object.values(extPrompts)) {
        if (typeof val === 'string') combined += '\n' + val;
        else if (val && typeof val.value === 'string') combined += '\n' + val.value;
      }
      if (combined.includes('【当前状态信息】') || combined.includes('在场角色')) {
        const presentMatch = combined.match(/在场(?:角色|人物|NPC)[：:]\s*([^\n]+)/);
        if (presentMatch) {
          const names = presentMatch[1]
            .split(/[、,，/]+/)
            .map((s) => s.trim())
            .filter(Boolean);
          if (names.length > 0) result.npcCount = names.length;
        }
        const affMatch = combined.match(/好感(?:度)?[：:]\s*(\d+)/);
        if (affMatch) {
          const aff = Number(affMatch[1]);
          result.affinityTier = aff >= 40 ? 'mid_plus' : 'low';
        }
      }
    }
  } catch (err) {
    // Strictly Fail-Open：探针失败不阻塞生成，但必须留下可诊断记录。
    reportError('contextProbe.probeContext', err);
  }

  return result;
}

export function checkItemEligibility(item, probe, globalSettings) {
  if (!item) return false;

  if (typeof item.minTurn === 'number' && probe.turnCount < item.minTurn) {
    return false;
  }

  if (item.tier === 'nsfw_play' && globalSettings?.r18Lock !== false) {
    return false;
  }
  if (item.tier === 'edge_tease' && globalSettings?.lockEdgeTease === true) {
    return false;
  }

  // v5.1 起数据包统一用 camelCase 的 contextReq；旧存档 / 旧自定义卡仍可能带 context_req，二者都要认。
  const reqs = Array.isArray(item.contextReq) ? item.contextReq : Array.isArray(item.context_req) ? item.context_req : null;
  if (reqs) {
    for (const req of reqs) {
      if (req === 'multi_npc' && probe.npcCount !== null && probe.npcCount < 2) {
        return false;
      }
      if (req === 'affinity_mid' && probe.affinityTier === 'low') {
        return false;
      }
    }
  }

  return true;
}

export function simpleHash(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(36);
}
