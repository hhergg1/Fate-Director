/**
 * 可观测错误环形日志（最多 50 条，纯内存）。
 * 用于替代静默 catch：既不阻塞业务流程，又能把错误暴露到 getDiagnostics() 与 console。
 */
const MAX_DIAGNOSTICS = 50;
const buffer = [];
let sequence = 0;

export function recordDiagnostic({ scope = 'app', level = 'warn', code = '', message = '', detail = null } = {}) {
  const entry = {
    seq: ++sequence,
    at: Date.now(),
    scope: String(scope || 'app'),
    level: String(level || 'warn'),
    code: String(code || ''),
    message: String(message || ''),
    detail: detail ?? null,
  };
  buffer.push(entry);
  while (buffer.length > MAX_DIAGNOSTICS) buffer.shift();
  return entry;
}

export function getDiagnostics(limit = MAX_DIAGNOSTICS) {
  const n = Number(limit);
  const size = Number.isFinite(n) ? Math.max(0, Math.min(MAX_DIAGNOSTICS, Math.floor(n))) : MAX_DIAGNOSTICS;
  return size === 0 ? [] : buffer.slice(-size);
}

export function clearDiagnostics() {
  buffer.length = 0;
}

export function reportError(scope, err, context = null) {
  const message = err?.message || String(err) || 'unknown error';
  const entry = recordDiagnostic({
    scope,
    level: 'warn',
    code: err?.code || err?.name || 'ERROR',
    message,
    detail: context === null ? null : context,
  });
  try {
    console.warn(`[FateDirector:${scope}]`, err, context ?? '');
  } catch {
    // console 不可用时也要保证环形缓冲已记录
  }
  return entry;
}

export { MAX_DIAGNOSTICS };
