/**
 * 模型通道通用辅助（与故事链编排彻底解耦）。
 *
 * 工作台「模型通道」的「AI 编剧」API 配置、模型列表与连通性测试入口仍保留，
 * 但故事链 v2.0 运行时不再读取 writerApi，也不再调用这里的任何函数。
 */
import { parseCustomHeaders, requestLlmBypass } from './transport.js';
import { reportError } from './diagnostics.js';

export function listAvailableProfiles(host) {
  try {
    const cm = host?.extensionSettings?.connectionManager;
    if (cm && Array.isArray(cm.profiles)) {
      return cm.profiles
        .filter((profile) => profile && profile.id)
        .map((profile) => ({
          id: profile.id,
          name: profile.name || profile.model || profile.id,
          model: profile.model || '',
        }));
    }
    if (cm && cm.profiles && typeof cm.profiles === 'object') {
      return Object.values(cm.profiles)
        .filter((profile) => profile && profile.id)
        .map((profile) => ({
          id: profile.id,
          name: profile.name || profile.model || profile.id,
          model: profile.model || '',
        }));
    }
  } catch (err) {
    reportError('writerChannel.listAvailableProfiles', err);
  }
  return [];
}

export async function testWriterConnection(globalSettings, host, fetchImpl = null) {
  const startedAt = Date.now();
  const res = await requestLlmBypass({
    systemPrompt: '你是连通性测试助手，无论收到什么，都只回复两个字母：OK',
    userPrompt: '请只回复 OK',
    ignoreMaxTokenLimit: true,
    globalSettings,
    host,
    fetchImpl,
  });
  const headerCount = Object.keys(parseCustomHeaders(globalSettings?.writerApi?.customHeaders)).length;
  return {
    ok: true,
    durationMs: Date.now() - startedAt,
    modelName: res.modelName,
    viaProxy: Boolean(res.viaProxy),
    headerCount,
  };
}
