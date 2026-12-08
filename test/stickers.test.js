import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Store } from '../src/store.js';
import { SocialTools } from '../src/tools.js';
import { Agent } from '../src/agent.js';
import { handleQQMessage } from '../src/qq-handler.js';
import { warmQQSticker } from '../src/qq-stickers.js';

test('favorite stickers require inspection and a known target; send a real image and remember it', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fish-stickers-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const store = new Store(dir); const sent = [];
  const qq = { call: async (action, params) => {
    if (action === 'fetch_custom_face') return ['https://gchat.qpic.cn/sticker', 'http://127.0.0.1/private', 'file:///secret'];
    sent.push({ action, params }); return { message_id: 42 };
  } };
  t.mock.method(globalThis, 'fetch', async () => new Response(Buffer.from('image'), { headers: { 'content-type': 'image/png' } }));
  const tools = new SocialTools({ qq: { enabled: true }, agent: { maxOutgoingPerHour: 10, historyMessages: 64 } }, store, qq, {});
  tools.inspectImage = async data => { assert.match(data, /^data:image\/png;base64,/); return '捂脸笑的猫'; };
  const current = { kind: 'private', target: '123', sender: '123', key: 'reply:1' };
  tools.begin('qq:user:123', current);
  const list = await tools.call('qq_list_stickers', {});
  assert.equal(list.length, 1);
  const args = { id: list[0].id, kind: 'private', target: '123' };
  await assert.rejects(tools.call('qq_send_sticker', args), /先查看/);
  const inspected = await tools.call('qq_inspect_sticker', { id: args.id });
  assert.ok(inspected.imageId);
  assert.equal(tools.media.get(inspected.imageId, 'autonomous-social').savedSticker, true);
  await assert.rejects(tools.call('qq_send_sticker', { ...args, target: '999' }), /目标|管理员/);
  await tools.call('qq_send_sticker', args);
  assert.equal(sent[0].action, 'send_private_msg');
  assert.deepEqual(sent[0].params.message, [{ type: 'image', data: { file: 'base64://aW1hZ2U=' } }]);
  assert.equal(tools.currentAttempted, true);
  assert.equal(store.context('qq:user:123')[0].content, '[图片 '+inspected.imageId+']');
  assert.equal(store.data.counters.filter(c => c.kind === 'outgoing').length, 1);
  await assert.rejects(tools.call('qq_send_sticker', args), /本轮/);
  tools.begin('qq:user:123', current);
  await tools.call('qq_list_stickers', {});
  await tools.call('qq_inspect_sticker', { id: args.id });
  assert.equal((await tools.call('qq_send_sticker', args)).skipped, true);
  assert.equal(sent.length, 1);
});

test('只发表情收藏里的图片；收到同一张时仍防止复读', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fish-starter-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const store = new Store(dir);
  const config = { qq: { enabled: true }, agent: { maxOutgoingPerHour: 10, historyMessages: 64 } };
  const sent = [];
  const qq = { call: async (action, params) => { sent.push({ action, params }); return { message_id: sent.length }; } };
  const tools = new SocialTools(config, store, qq, {});
  t.after(() => tools.components.close());
  const agent = new Agent(config, store, tools);
  assert.deepEqual(tools.media.stickers(), []);
  assert.throws(() => tools.media.get('fishhm', 'qq:user:123'), /图片不在/);
  const data = 'data:image/png;base64,aW1hZ2U=';
  const asset = tools.media.ingest(data, '表情包，无语的小猫', 'qq:user:123');
  agent.taskJSON = async (_prompt, material) => {
    assert.doesNotMatch(material, /stickers:/);
    return { image: asset.id, reply: '' };
  };
  const env = { agent, store, tools, qq, throttle: { wait: async () => {} }, log() {} };
  const msg = { kind: 'private', session: 'qq:user:123', target: '123', sender: '123', id: '31', text: '一个人在群里跟自己吵架', receivedAt: Date.now() };
  await handleQQMessage(msg, 'uncached-sticker', env);
  assert.equal(sent.length, 0);
  tools.media.markSticker(asset.id);
  agent.taskJSON = async (prompt, material) => {
    assert.match(prompt, /图片表情由你自己决定/);
    assert.ok(material.includes(asset.id));
    assert.doesNotMatch(material, /fishhm/);
    return { image: asset.id, reply: '' };
  };
  await handleQQMessage({ ...msg, id: '33' }, 'cached-sticker', env);
  assert.equal(sent[0].action, 'send_private_msg');
  const segment = sent[0].params.message[0];
  assert.equal(segment.type, 'image');
  const bytes = Buffer.from(segment.data.file.slice('base64://'.length), 'base64');
  assert.equal(bytes.toString(), 'image');
  assert.equal(store.context(msg.session).at(-1).content, '[图片 '+asset.id+']');

  const incoming = tools.media.ingest('data:image/png;base64,' + bytes.toString('base64'), '无语的小鱼表情包', msg.session);
  assert.ok(!tools.media.stickers(6, [incoming.id]).some(item => item.id === asset.id));
  const current = { ...msg, id: '32', incomingImageIds: [incoming.id] };
  agent.taskJSON = async (_prompt, material) => {
    assert.ok(!material.includes('id: ' + asset.id));
    return { image: asset.id, reply: '' };
  };
  await handleQQMessage(current, 'echo', env);
  assert.equal(sent.length, 1);
});

test('群聊合并回复可以对一个人发表情，并继续回答另一个人', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fish-group-starter-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const store = new Store(dir);
  const config = { qq: { enabled: true }, agent: { maxOutgoingPerHour: 10, historyMessages: 64 } };
  const sent = [];
  const qq = {
    call: async (action, args) => { sent.push({ action, args }); return { message_id: 40 }; },
    send: async (kind, target, text, options) => { sent.push({ kind, target, text, options }); return { message_id: 41 }; },
  };
  const tools = new SocialTools(config, store, qq, {});
  t.after(() => tools.components.close());
  const agent = new Agent(config, store, tools);
  const asset = tools.media.ingest('data:image/png;base64,aGFoYQ==', '表情包，大笑的猫', 'qq:group:555');
  tools.media.markSticker(asset.id);
  let requests = 0;
  agent.taskJSON = async () => {
    requests++;
    return { engage: true, replies: [{ ref: '1', sticker: asset.id }, { ref: '2', reply: '三点呀' }] };
  };
  const first = { sender: '123', id: '31', text: '你笑了吗？', mentioned: true };
  const second = { sender: '124', id: '32', text: '几点了？', mentioned: true };
  const msg = { ...second, kind: 'group', target: '555', session: 'qq:group:555', sources: [first, second], receivedAt: Date.now() };
  await handleQQMessage(msg, 'group-sticker', { agent, store, tools, qq, throttle: { wait: async () => {} }, log() {} });
  assert.equal(requests, 1);
  assert.equal(sent[0].args.message[0].data.id, '31');
  assert.equal(sent[0].args.message[1].type, 'image');
  assert.equal(sent[1].text, '三点呀');
  assert.equal(sent[1].options.replyTo, '32');
});

test('QQ 收藏同步识别一次后进入优先表情候选，重启后无需重下或额外识图', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fish-sticker-sync-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const config = { qq: { enabled: true }, agent: { maxOutgoingPerHour: 10, historyMessages: 64 } };
  const actions = [];
  const qq = { async call(action, args) {
    actions.push({ action, args });
    if (action === 'fetch_custom_face_detail') return [{ url: 'http://gchat.qpic.cn/test-favorite' }];
    return { message_id: 80 };
  } };
  const init = () => {
    const store = new Store(dir);
    const tools = new SocialTools(config, store, qq, {});
    t.after(() => tools.components.close());
    return { store, tools };
  };
  const request = t.mock.method(globalThis, 'fetch', async input => {
    assert.equal(String(input), 'https://gchat.qpic.cn/test-favorite');
    return new Response(Buffer.from('test-favorite-image'), { headers: { 'content-type': 'image/png' } });
  });
  const first = init();
  first.tools.inspectImage = async () => '表情包，猫咪笑出眼泪';
  await warmQQSticker(first.tools, () => {});
  assert.equal(actions[0].args.count, 200);
  const top = first.tools.media.stickers(6)[0];
  assert.match(top.cue, /猫咪笑出眼泪/);
  const second = init();
  second.tools.inspectImage = () => assert.fail('已有缓存不再识图');
  await warmQQSticker(second.tools, () => {});
  assert.deepEqual(second.tools.media.stickers(6)[0], top);
  assert.equal(request.mock.callCount(), 1);
  second.tools.begin('autonomous-social');
  second.tools.targets.add('group:555');
  await second.tools.call('qq_send_image', { kind: 'group', target: '555', imageId: top.id });
  assert.equal(actions.at(-1).action, 'send_group_msg');
  assert.equal(actions.at(-1).args.message[0].data.file, 'base64://' + Buffer.from('test-favorite-image').toString('base64'));
});

test('普通私聊可以自主收藏本轮喜欢的表情，但历史图片、聊天截图和收到的原图不会被发回', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fish-sticker-collect-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const store = new Store(dir);
  const config = { qq: { enabled: true, adminUsers: ['999'] }, agent: { maxOutgoingPerHour: 10, historyMessages: 64 } };
  const calls = [];
  const qq = { async call(action, args) {
    calls.push({ action, args });
    if (action === 'fetch_custom_face_detail') return [{ md5: calls[0].args.md5 }];
    return { result: 0 };
  } };
  const tools = new SocialTools(config, store, qq, {});
  t.after(() => tools.components.close());
  const agent = new Agent(config, store, tools);
  const msg = { kind: 'private', session: 'qq:user:123', target: '123', sender: '123', id: '51', text: '给你看看', receivedAt: Date.now() };
  const ingest = (value, detail) => tools.media.ingest('data:image/png;base64,' + Buffer.from(value).toString('base64'), detail, msg.session).id;
  const good = ingest('sticker', '表情包，卡通猫咪捂脸笑');
  const chat = ingest('screenshot', '聊天截图，里面有卡通表情包');
  const older = ingest('older', '表情包，卡通企鹅赞同');
  const env = { agent, tools, store, qq, throttle: { wait: async () => {} }, log() {} };
  let chosen = good;
  agent.taskJSON = async (prompt, material) => {
    assert.match(prompt, /saveSticker/);
    assert.match(material, /卡通猫咪捂脸笑/);
    assert.doesNotMatch(material, /聊天截图|企鹅赞同/);
    return { saveSticker: chosen, image: good };
  };
  const turn = { ...msg, incomingImageIds: [good, chat] };
  chosen = chat;
  await handleQQMessage(turn, 'reject-screenshot', env);
  chosen = older;
  await handleQQMessage({ ...turn, id: '52' }, 'reject-old', env);
  assert.equal(calls.length, 0);
  chosen = good;
  await handleQQMessage({ ...turn, id: '53' }, 'save-sticker', env);
  assert.deepEqual(calls.map(call => call.action), ['add_custom_face', 'fetch_custom_face_detail']);
  assert.ok(path.isAbsolute(calls[0].args.file));
  assert.equal(tools.media.stickers(6)[0].id, good);
});

test('管理员说存这两个表情包时逐张调用原生收藏并核验，收藏夹查询只读', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fish-save-explicit-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const store = new Store(dir);
  const config = { qq: { enabled: true, adminUsers: ['123'] }, agent: { maxOutgoingPerHour: 10, historyMessages: 64 } };
  const saved = [], replies = [];
  const qq = {
    async call(action, args) {
      if (action === 'fetch_custom_face_detail') return saved;
      assert.equal(action, 'add_custom_face');
      saved.push({ md5: args.md5 });
      return null;
    },
    async send(_kind, _target, text) { replies.push(text); return { message_id: replies.length }; },
  };
  const tools = new SocialTools(config, store, qq, {});
  t.after(() => tools.components.close());
  const agent = new Agent(config, store, tools);
  agent.planQQTurn = () => assert.fail('明确指令不交给闲聊模型');
  const msg = { kind: 'private', session: 'qq:user:123', target: '123', sender: '123', id: '51', text: '存这两个表情包' };
  const incomingImageIds = ['meme1', 'meme2'].map(bytes => tools.media.ingest(
    'data:image/png;base64,' + Buffer.from(bytes).toString('base64'), '一只棕熊托着下巴', msg.session).id);
  const env = { agent, tools, store, qq, throttle: { wait: async () => {} }, log() {} };
  await handleQQMessage({ ...msg, incomingImageIds }, 'save-batch', env);
  assert.equal(saved.length, 2);
  assert.match(replies[0], /2 张都存进 QQ 收藏/);
  await handleQQMessage({ ...msg, id: '52', text: '看看你的QQ表情包收藏夹' }, 'favorite-list', env);
  assert.match(replies[1], /读到 2 个表情/);
  assert.equal(saved.length, 2);
});

test('完整收藏超过一批时继续读取，排序可选中第48张之后的相关表情', async t => {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'fish-full-stickers-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const counts = [];
  const qq = { async call(action,{count}) {
    assert.equal(action,'fetch_custom_face_detail');
    counts.push(count);
    return Array.from({length: Math.min(201,count)}, (_, i) => ({
      md5: i.toString(16).padStart(32,'0'), url: 'https://gchat.qpic.cn/sticker-'+i,
    }));
  } };
  const tools = new SocialTools({qq:{enabled:true},agent:{}},new Store(dir),qq,{});
  t.after(()=>tools.components.close());
  tools.begin('qq-sticker-sync');
  assert.equal((await tools.call('qq_list_stickers',{})).length,201);
  assert.deepEqual(counts,[200,400]);
  const folder = 'qq-sticker-sync';
  for (let i=0;i<56;i++) {
    const asset=tools.media.ingest('data:image/png;base64,'+Buffer.from('asset-'+i).toString('base64'),'表情包，哈哈大笑',folder);
    tools.media.markSticker(asset.id);
  }
  const late = tools.media.ingest('data:image/png;base64,dW5hbXVzZWQ=','表情包，猫咪翻白眼，一脸嫌弃',folder);
  tools.media.markSticker(late.id);
  tools.media.markSent(late.id);
  assert.equal(tools.media.stickers(1, [], '去群里发个无语的表情包')[0].id,late.id);
});
