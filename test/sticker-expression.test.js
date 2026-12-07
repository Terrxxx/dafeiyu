import test from 'node:test';
import assert from 'node:assert/strict';
import { incomingImageEcho } from '../src/qq-features.js';
import { qqTurnProtocol } from '../src/task-prompts.js';
test('received images express the sender context and are not automatically echoed', () => {
  const current = { text: '[图片]', incomingImageIds: ['abc123'] };
  assert.equal(incomingImageEcho(current, 'abc123'), true);
  assert.equal(incomingImageEcho(current, 'different'), false);
  assert.equal(incomingImageEcho({ ...current, text: '这张表情好可爱' }, 'abc123'), true);
  assert.equal(incomingImageEcho({ ...current, text: '解释一下这张图' }, 'abc123'), true);
  assert.equal(incomingImageEcho({ ...current, text: '把这张图发给我' }, 'abc123'), false);
  assert.equal(incomingImageEcho({ ...current, text: '不要把这张图发回给我' }, 'abc123'), true);
  assert.match(qqTurnProtocol, /回应对方表达的意思/);
});
