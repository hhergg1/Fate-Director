/**
 * P1-7 回归：MESSAGE_SWIPE_DELETED 批删风暴单飞防抖落盘器（无真实数据 I/O）。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createSwipeDeletePersister } from '../src/core/swipeDeletePersister.js';

const tick = (ms = 0) => new Promise((resolve) => setTimeout(resolve, ms));
const indexSrc = fs.readFileSync(new URL('../index.js', import.meta.url), 'utf8');
const lifecycleSrc = fs.readFileSync(new URL('../src/lifecycle.js', import.meta.url), 'utf8');

// 1. 同步 20 连删：一次事件批次合并成 1 次 saveMetadata。
{
  let saves = 0;
  const p = createSwipeDeletePersister({
    persist: async () => { saves += 1; return { ok: true }; },
    resolveChatId: () => 'chat-a',
    debounceMs: 12,
  });
  for (let i = 0; i < 20; i += 1) p.request('chat-a');
  assert.equal(saves, 0, '防抖窗口内不得同步写盘');
  await p.flush();
  assert.equal(saves, 1, '20 个同步事件必须合并为一次落盘');
  assert.ok(p.getStats().coalescedEvents >= 19);
  p.dispose();
}

// 2. 第一次保存飞行期间又来 5 个事件：不并发，只补一次尾批保存。
{
  const calls = [];
  const releases = [];
  const p = createSwipeDeletePersister({
    persist: (chatId) => {
      calls.push(chatId);
      return new Promise((resolve) => { releases.push(() => resolve({ ok: true })); });
    },
    resolveChatId: () => 'chat-a',
    debounceMs: 12,
  });
  p.request('chat-a');
  const first = p.flush();
  await tick(0);
  assert.equal(calls.length, 1);
  for (let i = 0; i < 5; i += 1) p.request('chat-a');
  await tick(30);
  assert.equal(calls.length, 1, '飞行期间不得并发启动第二个 saveMetadata');
  releases.shift()();
  await first;
  await tick(35);
  assert.equal(calls.length, 2, '飞行期间的脏标记合并为一次尾批保存');
  releases.shift()();
  await tick(5);
  assert.equal(p.getStats().inFlight, false);
  p.dispose();
}

// 3. 保存失败不抛未处理异常，也不无限自动重试。
{
  let saves = 0;
  const errors = [];
  const p = createSwipeDeletePersister({
    persist: async () => {
      saves += 1;
      throw new Error('neutral-test-failure');
    },
    resolveChatId: () => 'chat-a',
    debounceMs: 0,
    onError: (err) => errors.push(err.message),
  });
  p.request('chat-a');
  await p.flush();
  await tick(10);
  assert.equal(saves, 1);
  assert.deepEqual(errors, ['neutral-test-failure']);
  p.dispose();
}

// 4. 切聊：未开始的旧聊天队列被丢弃，新聊天请求只保存自己的 chatId。
{
  const calls = [];
  let currentChat = 'chat-a';
  const p = createSwipeDeletePersister({
    persist: (chatId) => { calls.push(chatId); return { ok: true }; },
    resolveChatId: () => currentChat,
    debounceMs: 10,
  });
  p.request('chat-a');
  p.cancelPending();
  currentChat = 'chat-b';
  p.request('chat-b');
  await p.flush();
  assert.deepEqual(calls, ['chat-b']);

  // 请求入队后但尚未执行时已经切聊：执行层再校验一次，旧聊天不落新聊。
  p.request('chat-b');
  currentChat = 'chat-c';
  await p.flush();
  assert.deepEqual(calls, ['chat-b'], '聊天身份不匹配时必须零保存');
  p.dispose();
}

// 5. 接线门禁：真实生命周期走注入的单飞落盘器；入口 CHAT_CHANGED 会取消待写队列。
assert.ok(indexSrc.includes("import { createSwipeDeletePersister } from './src/core/swipeDeletePersister.js';"));
assert.ok(indexSrc.includes('onSwipeDeletedPersist: (targetHost) =>'));
assert.ok(indexSrc.includes('swipeDeletePersister.request(targetHost?.getContext?.()?.chatId);'));
assert.ok(indexSrc.includes('swipeDeletePersister.cancelPending();'));
assert.ok(lifecycleSrc.includes("if (typeof onSwipeDeletedPersist === 'function')"));

console.log('test-swipe-delete-persist: all assertions passed');
