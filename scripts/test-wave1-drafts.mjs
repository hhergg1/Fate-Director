/**
 * Wave 1 回归：P2-13 延迟草稿必须写入 schedule 时截获的 chatId，
 * 切聊天后的防抖落盘与显式 flush 都不得串写到新聊天。
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  clearChatDrafts,
  createDebouncedDraftSaver,
  loadDraft,
} from '../src/ui/draftStorage.js';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

test('P2-13 草稿 saver 在 schedule 时冻结 chatId：切聊天后的等待落盘不串写', async () => {
  clearChatDrafts('wave1_chat_a');
  clearChatDrafts('wave1_chat_b');
  clearChatDrafts('wave1_chat_c');
  let currentChat = 'wave1_chat_a';
  const saver = createDebouncedDraftSaver(() => currentChat, 'memo', 30);

  saver.schedule('A 的暗线草稿');
  currentChat = 'wave1_chat_b';
  await sleep(80);

  assert.equal(loadDraft('wave1_chat_a', 'memo'), 'A 的暗线草稿');
  assert.equal(loadDraft('wave1_chat_b', 'memo'), '');

  // 显式 flush 同样使用最近一次 schedule 冻结的聊天，而不是 flush 当下的 currentChat。
  saver.schedule('B 的暗线草稿');
  currentChat = 'wave1_chat_c';
  saver.flush();
  assert.equal(loadDraft('wave1_chat_b', 'memo'), 'B 的暗线草稿');
  assert.equal(loadDraft('wave1_chat_c', 'memo'), '');
  assert.equal(loadDraft('wave1_chat_a', 'memo'), 'A 的暗线草稿');

  saver.cancel();
  clearChatDrafts('wave1_chat_a');
  clearChatDrafts('wave1_chat_b');
  clearChatDrafts('wave1_chat_c');
});

test('P2-13 同一 saver 连续调度到不同聊天：最后一次调度按其冻结 chatId 落盘，旧待落盘被替换', async () => {
  clearChatDrafts('wave1_chat_a');
  clearChatDrafts('wave1_chat_b');
  let currentChat = 'wave1_chat_a';
  const saver = createDebouncedDraftSaver(() => currentChat, 'gravity', 30);
  saver.schedule('来自 A');
  currentChat = 'wave1_chat_b';
  saver.schedule('来自 B');
  currentChat = 'wave1_chat_c';
  await sleep(80);
  assert.equal(loadDraft('wave1_chat_a', 'gravity'), '');
  assert.equal(loadDraft('wave1_chat_b', 'gravity'), '来自 B');
  assert.equal(loadDraft('wave1_chat_c', 'gravity'), '');
  clearChatDrafts('wave1_chat_a');
  clearChatDrafts('wave1_chat_b');
  clearChatDrafts('wave1_chat_c');
});
