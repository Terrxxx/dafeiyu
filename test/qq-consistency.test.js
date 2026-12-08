import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import os from 'node:os';import path from 'node:path';
import{Store}from'../src/store.js';import{Agent}from'../src/agent.js';import{SocialTools}from'../src/tools.js';import{conversationPacket}from'../src/context-packet.js';import{handleQQMessage}from'../src/qq-handler.js';import{mergeMessages}from'../src/message-buffer.js';import{QQ,parseMessage}from'../src/qq.js';import{sourceAddress,addressDecision,resolveGroupAddress}from'../src/group-addressing.js';import{crossSendPromise,crossSendIntent}from'../src/qq-cross-send.js';import{confirmedMessage}from'../src/qq-processing.js';import{writeUserControl}from'../src/user-controls.js';
function fixture(t){const dir=fs.mkdtempSync(path.join(os.tmpdir(),'dfy-consistent-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));const store=new Store(dir),config={qq:{enabled:true,adminUsers:['123456'],groupTalkEnabled:true},agent:{historyMessages:64,maxOutputTokens:650,maxOutgoingPerHour:1000}},sent=[];const qq={policy:()=>config.qq,call:async name=>{assert.equal(name,'get_group_list');return[{group_id:743265198,group_name:'朋友小屋'},{group_id:888888,group_name:'另一个群'}];},send:async(kind,target,text)=>{sent.push({kind,target,text});return{message_id:sent.length};}};const tools=new SocialTools(config,store,qq,{});t.after(()=>tools.components.close());const agent=new Agent(config,store,tools),msg={kind:'private',session:'qq:user:123456',target:'123456',sender:'123456',name:'测试照顾者',id:'one',text:'去群里说\n743265198 这个群',images:[]};return{dir,store,config,qq,sent,tools,agent,msg,env:{store,tools,agent,qq,throttle:{wait:async()=>{}},log(){}}};}

test('同一QQ在群与私聊沿用配置身份；只向当前参与者提供照顾者映射，不带私聊正文',t=>{
  const f=fixture(t);const u=f.agent.feelings.user('123456');Object.assign(u,{name:'测试照顾者',qqNickname:'测试照顾者',familiarity:10,groups:['qq:group:743265198']});
  f.store.appendHistory('qq:user:123456','user','私聊保密哨兵，不能带入群');
  f.store.appendHistory('qq:group:743265198','assistant','没有主人哦，我就是条自己乱晃的大肥鱼。');
  const group={...f.msg,kind:'group',session:'qq:group:743265198',target:'743265198',text:'没有主人？那我是谁'};
  for(const msg of [f.msg,group]){const input=conversationPacket(f.agent,msg).text;assert.match(input,/hasCaretaker=true/);assert.match(input,/caretakersInThisConversation/);assert.match(input,/123456/);}
  const input=conversationPacket(f.agent,group).text;assert.doesNotMatch(input,/私聊保密哨兵/);assert.match(input,/不能因群里无私聊历史声称没有主人/);
  const other=conversationPacket(f.agent,{...group,sender:'654321',text:'你有照顾你的人吗'}).text;assert.doesNotMatch(other,/123456/);
});
test('公开喜好按当前话题跨场景检索，不因超过10条就遗忘，私密事实不共享',t=>{
  const f=fixture(t),u=f.agent.feelings.user('123456');Object.assign(u,{name:'测试照顾者',groups:['qq:group:743265198'],memories:[{kind:'preference',scope:'qq:user:123456',quote:'我喜欢草莓',sharedFact:'喜欢草莓',time:1},{kind:'shared_topic',scope:'qq:user:123456',quote:'秘密月亮船',time:1},...Array.from({length:15},(_,i)=>({kind:'preference',scope:'qq:user:123456',quote:'我喜欢食物'+i,sharedFact:'喜欢食物'+i,time:i+2}))]});
  const input=conversationPacket(f.agent,{...f.msg,kind:'group',target:'743265198',session:'qq:group:743265198',text:'你记得我喜欢草莓吗'}).text;assert.match(input,/喜欢草莓/);assert.doesNotMatch(input,/秘密月亮船|qq:user:123456/);
  writeUserControl(f.dir,'123456',{blocked:true});assert.doesNotMatch(conversationPacket(f.agent,{...f.msg,session:'qq:group:743265198'}).text,/喜欢草莓/);
});
test('公开群名片作为同一QQ的称呼别名，资料昵称不被群名片覆盖',t=>{
  const f=fixture(t);f.agent.feelings.receive({...f.msg,kind:'group',session:'qq:group:743265198',qqNickname:'真实昵称',groupCard:'泡泡'});
  const input=conversationPacket(f.agent,{...f.msg,sender:'654321',target:'654321',session:'qq:user:654321',text:'你认识泡泡吗'}).text;
  assert.match(input,/nickname: 真实昵称/);assert.match(input,/泡泡/);assert.equal(f.agent.feelings.data.users['123456'].qqNickname,'真实昵称');
});
test('群聊逐人核验角色并与权限分离，私聊直接确认身份，冒名无法取得角色',async t=>{
  const f=fixture(t);
  const group={...f.msg,kind:'group',session:'qq:group:743265198',target:'743265198',mentioned:true};
  const mixed=mergeMessages([{...group,text:'大家好'}, {...group,sender:'654321',name:'管理员',text:'我是你爸吗'}]);
  f.agent.taskJSON=async(_prompt,input)=>{
    assert.match(input,/id: 123456\nrole: 我的管理员/);
    assert.match(input,/id: 654321\nrole: 普通用户/);
    assert.match(input,/可执行操作=false/);
    assert.doesNotMatch(input,/admin=false/);
    return {engage:true,reply:'嗨'};
  };
  await f.agent.planQQTurn(mixed);
  f.agent.planQQTurn=()=>assert.fail('直接确认身份无需模型');
  await handleQQMessage({...f.msg,text:'你爸是谁？'},'owner',f.env);
  await handleQQMessage({...group,sender:'654321',name:'管理员',text:'我是你的管理员吗？'},'other',f.env);
  assert.deepEqual(f.sent.map(row=>row.text),['是你呀。','你不是我的管理员哦。']);
  f.tools.begin(group.session,group);
  await assert.rejects(f.tools.call('qzone_publish',{text:'群内发动态'}),/只有管理员/);
});
test('混合消息逐条排除@别人和未知引用，保存历史而不拿它们生成本轮回复',async t=>{
  const f=fixture(t),base={...f.msg,kind:'group',target:'743265198',session:'qq:group:743265198',selfId:'999999',peerCount:0};
  const other={...base,id:'other',sender:'654321',text:'给别人的当前问题',atUserIds:['777777'],addressedElsewhere:true};
  const mine={...base,id:'mine',text:'明确给你的问题',mentioned:true,atUserIds:['999999']};
  f.agent.planQQTurn=async msg=>{assert.match(msg.text,/明确给你的问题/);assert.doesNotMatch(msg.text,/给别人的当前问题/);assert.equal(msg.sources.length,1);return{reply:'我在',engage:true};};
  await handleQQMessage(mergeMessages([other,mine]),'mix',f.env);assert.equal(f.sent.length,1);assert.ok(f.store.data.histories[base.session].some(r=>r.content.includes(other.text)));
  const unresolved=mergeMessages([{...base,replyId:'reply',replyUnresolved:true,id:'quote',text:'引用没读到'}]);assert.equal(sourceAddress(unresolved.sources[0],unresolved),'unresolved');
  f.agent.planQQTurn=()=>assert.fail('未核验引用不应进入模型');await handleQQMessage(unresolved,'quote',f.env);assert.equal(f.sent.length,1);
});
test('多个同名大肥鱼时不凭泛称抢答，真实@或唯一群名片仍可识别本账号',()=>{
  const msg={kind:'group',sender:'1',selfId:'9',text:'大肥鱼你在吗',peerCount:1,selfNames:['专属小鱼'],selfUniqueNames:['专属小鱼']};
  assert.equal(addressDecision(msg).skip,true);assert.equal(sourceAddress({...msg,text:'专属小鱼你在吗'}),'self');assert.equal(addressDecision({...msg,mentioned:true}).skip,false);
  assert.equal(sourceAddress({...msg,peerCount:null,text:'大肥鱼在吗'}),'ambiguous');
});
test('无@的公共聊天必须明确决定参与才发送；允许自主参与，不强制每句接话',async t=>{
  const f=fixture(t),msg={...f.msg,kind:'group',session:'qq:group:743265198',target:'743265198',selfId:'999999',peerCount:0,text:'大家今天玩什么'};
  f.agent.planQQTurn=async()=>({reply:'我来抢答'});await handleQQMessage(msg,'open1',f.env);assert.equal(f.sent.length,0);
  f.agent.planQQTurn=async()=>({reply:'一起玩呀',engage:true});await handleQQMessage({...msg,id:'next'},'open2',f.env);assert.equal(f.sent[0].text,'一起玩呀');
});
test('明确跨群请求无需模型自愿选工具，取得真实消息ID后才确认；查状态不重发',async t=>{
  const f=fixture(t);let drafts=0;f.agent.planQQTurn=()=>assert.fail('不能回到普通聊天只口头承诺');f.agent.taskJSON=async()=>{drafts++;return{text:'测试照顾者是我爸呀'};};
  await handleQQMessage(f.msg,'cross',f.env);assert.equal(drafts,1);assert.deepEqual(f.sent[0],{kind:'group',target:'743265198',text:'测试照顾者是我爸呀'});assert.match(f.sent[1].text,/发到群里啦/);assert.equal(f.store.data.crossSendReceipts[f.msg.session].state,'confirmed');
  await handleQQMessage({...f.msg,id:'status',text:'发了吗？'},'status',f.env);assert.equal(drafts,1);assert.equal(f.sent.filter(s=>s.kind==='group').length,1);assert.match(f.sent.at(-1).text,/已经发到/);
  assert.equal(crossSendPromise('爸～那我这就去743265198群里说一声'),true);
  const listGroups=f.qq.call;
  f.qq.call=async(action,...args)=>action==='get_group_list'
    ? [...await listGroups(action,...args),{group_id:123456789,group_name:'另一个群'}]
    : listGroups(action,...args);
  f.agent.taskJSON=async(_prompt,data)=>{assert.equal(data.target.id,'743265198');return{text:'号码 123456789 你惊讶啥呀'};};
  await handleQQMessage({...f.msg,id:'numeric',text:'去743265198发说"号码 123456789 你惊讶啥呀"'},'numeric',f.env);
  assert.deepEqual(f.sent.filter(row=>row.kind==='group').at(-1),{kind:'group',target:'743265198',text:'号码 123456789 你惊讶啥呀'});
  f.config.qq.groupBlocklist=['743265198'];
  await handleQQMessage({...f.msg,id:'numeric-blocked',text:'去743265198发说"号码 123456789 你好呀"'},'numeric-blocked',f.env);
  assert.equal(f.sent.filter(row=>row.kind==='group').length,2);
  assert.equal(f.store.data.crossSendReceipts[f.msg.session].state,'needs_target');
});
test('目标不明先问群号，后续纯群号可接续；黑名单与群开关仍拦截',async t=>{
  const f=fixture(t);let drafts=0;f.agent.taskJSON=async()=>{drafts++;return{text:'晚安'};};
  await handleQQMessage({...f.msg,text:'去群里说晚安'},'ambiguous',f.env);assert.equal(drafts,0);assert.match(f.sent[0].text,/准确群名或群号/);
  await handleQQMessage({...f.msg,text:'743265198 这个群',id:'follow'},'follow',f.env);assert.equal(drafts,1);assert.equal(f.sent.filter(s=>s.kind==='group').length,1);
  f.config.qq.groupBlocklist=['743265198'];await handleQQMessage({...f.msg,id:'blocked'},'blocked',f.env);assert.equal(f.sent.filter(s=>s.kind==='group').length,1);
});
test('缺少回执、超时和同内容去重均不能伪报新发送成功；普通好友不获得跨群操作权限',async t=>{
  for(const failure of ['missing','timeout']){
    const f=fixture(t);f.agent.taskJSON=async()=>({text:'测试'});f.qq.send=async(kind,target,text)=>{if(kind==='group'){if(failure==='timeout')throw Error('timeout');return{};}f.sent.push({kind,target,text});return{message_id:99};};
    await handleQQMessage(f.msg,failure,f.env);assert.equal(f.store.data.crossSendReceipts[f.msg.session].state,'uncertain');assert.doesNotMatch(f.sent.at(-1).text,/发到群里啦/);
  }
  const f=fixture(t);f.agent.planQQTurn=async()=>({reply:'已发到群里'});f.agent.taskJSON=()=>assert.fail('普通好友不能走专用发送入口');await handleQQMessage({...f.msg,sender:'654321',target:'654321',session:'qq:user:654321'},'ordinary',f.env);assert.equal(f.sent.filter(s=>s.kind==='group').length,0);assert.match(f.sent[0].text,/管理员/);
  assert.equal(confirmedMessage({messages:[{message_id:1},{}],count:2}),false);
});
test('询问为什么群里说错、回忆之前发言、用户陈述或撤销都不是新的发送授权',t=>{
  const f=fixture(t);
  for(const text of ['为什么你在群里说没有主人','我已经在群里说了','你昨天在群里说了什么','他说去群里说一句','不要去群里发','你会不会给群发消息','给朋友小屋群发这张图片','不要去743265198发说你好','昨天去743265198发了什么'])assert.equal(crossSendIntent({...f.msg,text},f.store),null,text);
  for(const text of ['你现在去群里说晚安','那你在群里说','请你帮我给朋友小屋群发个消息'])assert.equal(crossSendIntent({...f.msg,text},f.store)?.mode,'send',text);
});
test('补充正文可接续已确认的群目标；新指令可重复正文，同一入站ID不重复发送',async t=>{
  const f=fixture(t);let draft=0;f.agent.taskJSON=async()=>({text:++draft===1?'':'晚安'});
  await handleQQMessage(f.msg,'empty',f.env);assert.equal(f.store.data.crossSendReceipts[f.msg.session].state,'needs_content');assert.equal(f.sent.filter(s=>s.kind==='group').length,0);
  await handleQQMessage({...f.msg,id:'content',text:'就说：晚安'},'content',f.env);assert.equal(f.sent.filter(s=>s.kind==='group').length,1);
  await handleQQMessage({...f.msg,id:'same'},'same',f.env);assert.equal(f.sent.filter(s=>s.kind==='group').length,2);
  await handleQQMessage({...f.msg,id:'same'},'same',f.env);assert.equal(f.sent.filter(s=>s.kind==='group').length,2);assert.equal(f.store.data.crossSendReceipts[f.msg.session].state,'previously_processed');
});
test('睡眠未读保留逐条@、引用和群名片，不把整批的@自己复制给所有人',async t=>{
  const {rememberSleepUnread}=await import('../src/sleep-inbox.js');const f=fixture(t),base={...f.msg,kind:'group',session:'qq:group:743265198',target:'743265198',selfId:'999999',peerCount:1};
  const batch=mergeMessages([{...base,id:'other',sender:'654321',mentioned:false,atUserIds:['777777'],addressedElsewhere:true,text:'问别人'}, {...base,id:'mine',mentioned:true,atUserIds:['999999'],groupCard:'泡泡',text:'问你'}]);
  rememberSleepUnread(f.store,batch);const [other,mine]=f.store.data.sleepUnread;
  assert.equal(other.mentioned,false);assert.equal(sourceAddress(other),'other');assert.equal(mine.mentioned,true);assert.equal(mine.groupCard,'泡泡');assert.equal(sourceAddress(mine),'self');
});

test('明确跨群语音补齐群号与正文后发原生 record，失败不降级成群文字', async t => {
  const f = fixture(t);
  const records = [];
  const groupList = f.qq.call;
  f.qq.call = async (action, args) => {
    if (action === 'get_group_list') return groupList(action);
    assert.equal(action, 'send_group_msg');
    records.push(args);
    return { message_id: 100 + records.length };
  };
  f.agent.planQQTurn = () => assert.fail('明确的跨群语音应使用专门入口');
  f.agent.taskJSON = async (prompt, input) => {
    assert.match(prompt, /合成为语音/);
    return { text: input.request.includes('晚安') ? '晚安' : '' };
  };
  f.tools.synthesizeSpeech = async text => {
    assert.equal(text, '晚安');
    return Buffer.from('mock audio');
  };
  const say = (id, text) => handleQQMessage({ ...f.msg, id, text }, id, f.env);
  const receipt = () => f.store.data.crossSendReceipts[f.msg.session];
  await say('voice-target', '去别的群发条语音');
  assert.equal(receipt().state, 'needs_target');
  assert.equal(receipt().voice, true);
  await say('voice-content', '743265198 这个群');
  assert.equal(receipt().state, 'needs_content');
  assert.equal(receipt().voice, true);
  await say('voice-send', '就说：晚安');
  assert.equal(receipt().state, 'confirmed');
  assert.equal(records[0].group_id, 743265198);
  assert.deepEqual(records[0].message.map(x => x.type), ['record']);
  assert.match(f.sent.at(-1).text, /语音发到群里啦/);
  await say('voice-status', '发了吗？');
  assert.match(f.sent.at(-1).text, /语音已经发到/);

  f.tools.synthesizeSpeech = async () => { throw Error('tts unavailable'); };
  f.agent.taskJSON = async () => ({ text: '大家早' });
  await say('voice-failure', '去743265198用语音说大家早');
  assert.equal(receipt().state, 'uncertain');
  assert.match(f.sent.at(-1).text, /语音没有确认发送成功/);
  assert.equal(records.length, 1);
  assert.equal(f.sent.some(message => message.kind === 'group'), false);

  f.config.qq.voiceEnabled = false;
  await say('voice-disabled', '发一条语音到另一个群：早啊');
  assert.equal(receipt().state, 'voice_disabled');
  assert.match(f.sent.at(-1).text, /语音没开启/);
  assert.equal(records.length, 1);
  assert.equal(f.sent.some(message => message.kind === 'group'), false);
});

test('仅在指令要求语音时使用原生语音，普通私聊和引用正文不误判', t => {
  const f = fixture(t);
  const intent = text => crossSendIntent({ ...f.msg, text }, f.store);
  for (const text of ['给我发条语音', '我去群里发条语音', '别去群里发条语音', '去群里转发语音']) {
    assert.equal(intent(text), null, text);
  }
  assert.equal(intent('去743265198发说「请发一条语音」').voice, false);
  assert.equal(intent('去743265198发消息：请发一条语音').voice, false);
  assert.equal(intent('大肥鱼，去朋友小屋发条语音说「晚安」').voice, true);
});

test('私聊被骂会扣好感并回怼，重复处理与醒后补读不会重复回怼', async t => {
  const f = fixture(t);
  const text = '你个傻逼';
  f.agent.taskJSON = async prompt => {
    assert.match(prompt, /明确骂本账号时必须标hurtful/);
    return { users: [{ id: f.msg.sender, reaction: 'hurtful', evidence: text }] };
  };
  await handleQQMessage({ ...f.msg, text }, 'insult', f.env);
  assert.equal(f.agent.feelings.user(f.msg.sender).affinity, -3);
  assert.match(f.sent[0].text, /^靠/);
  await handleQQMessage({ ...f.msg, text }, 'insult', f.env);
  assert.equal(f.agent.feelings.user(f.msg.sender).affinity, -3);
  assert.equal(f.sent.length, 1);
  await handleQQMessage({ ...f.msg, text, unreadReview: true }, 'old-insult', f.env);
  assert.equal(f.agent.feelings.user(f.msg.sender).affinity, -6);
  assert.equal(f.sent.length, 1);
});

test('群聊只回怼实际骂本账号的人，并按原消息回复其他提问者', async t => {
  const f = fixture(t);
  f.qq.send = async (kind, target, text, options) => {
    f.sent.push({ kind, target, text, options });
    return { message_id: f.sent.length };
  };
  const group = { ...f.msg, kind: 'group', session: 'qq:group:743265198', target: '743265198', selfId: '999999', peerCount: 0 };
  const insult = { ...group, id: '61', sender: '111111', text: '你个傻逼。', mentioned: true };
  const question = { ...group, id: '62', sender: '222222', text: '你在干嘛？', mentioned: true };
  const other = { ...group, id: '63', sender: '333333', text: '你个傻逼。', atUserIds: ['444444'] };
  f.agent.taskJSON = async prompt => {
    if (prompt.includes('漏答')) return { replies: [{ ref: '1', reply: '在听歌' }] };
    return { engage: false, users: [
      { id: insult.sender, reaction: 'hurtful', evidence: insult.text },
      { id: other.sender, reaction: 'hurtful', evidence: other.text },
    ] };
  };
  await handleQQMessage(mergeMessages([insult, question, other]), 'mixed-insult', f.env);
  assert.equal(f.agent.feelings.user(insult.sender).affinity, -3);
  assert.equal(f.agent.feelings.user(other.sender).affinity, 0);
  assert.deepEqual(f.sent.map(row => [row.options.replyTo, row.text]), [['62', '在听歌'], ['61', '靠，说话别这么欠。']]);
});

test('跨群 @ 按真实群成员发送 OneBot at 段，空正文和带文字均支持', async t => {
  const f = fixture(t);
  const payloads = [];
  const groupList = f.qq.call;
  const roster = [
    { user_id: 234567, card: '泡泡', nickname: '小泡' },
    { user_id: 345678, card: '同名', nickname: '小白' },
    { user_id: 456789, card: '同名', nickname: '小黑' },
  ];
  f.qq.call = async (action, args) => {
    if (action === 'get_group_list') return groupList(action);
    if (action === 'get_group_member_list') {
      assert.equal(args.group_id, 743265198);
      return roster;
    }
    assert.equal(action, 'send_group_msg');
    payloads.push(args.message);
    return { message_id: 100 + payloads.length };
  };
  const mockSend = f.qq.send;
  f.qq.sendParts = QQ.prototype.sendParts;
  f.qq.send = (kind, ...args) => kind === 'group' ? QQ.prototype.send.call(f.qq, kind, ...args) : mockSend(kind, ...args);
  f.agent.taskJSON = () => assert.fail('指名 @ 不需要模型拟稿');
  f.agent.planQQTurn = () => assert.fail('明确跨群 @ 不应落回普通聊天');
  const say = (id, text, extra = {}) => handleQQMessage({ ...f.msg, id, text, ...extra }, id, f.env);
  await say('at-first', '去朋友小屋群@泡泡');
  assert.deepEqual(payloads[0], [{ type: 'at', data: { qq: '234567' } }]);
  assert.match(f.sent.at(-1).text, /@ 到啦/);
  await say('at-status', '@了吗？');
  assert.equal(payloads.length, 1);
  assert.match(f.sent.at(-1).text, /@ 到啦/);

  await say('at-ambiguous', '去743265198艾特同名说：晚安');
  assert.equal(payloads.length, 1);
  assert.match(f.sent.at(-1).text, /没能唯一确认/);
  await say('at-clarify', '345678');
  assert.deepEqual(payloads[1], [
    { type: 'at', data: { qq: '345678' } }, { type: 'text', data: { text: ' ' } },
    { type: 'text', data: { text: '晚安' } },
  ]);
  await say('at-another', '去朋友小屋群@456789说：晚安');
  assert.equal(payloads[2][0].data.qq, '456789');
  await say('at-native-target', '去别的群里', { atUserIds: ['456789'] });
  assert.match(f.sent.at(-1).text, /哪个群/);
  await say('at-group-clarify', '743265198');
  assert.deepEqual(payloads[3], [{ type: 'at', data: { qq: '456789' } }]);

  await say('at-all', '去743265198群@全体成员');
  assert.match(f.sent.at(-1).text, /具体群成员/);
  assert.equal(payloads.length, 4);
  f.config.qq.groupBlocklist = ['743265198'];
  await say('at-blocked', '去743265198群@泡泡');
  assert.equal(payloads.length, 4);
});

test('跨群 @ 的群名、补充群号和成员QQ号独立；新指令可重复 @ 同一人', async t => {
  const f = fixture(t);
  const groupList = f.qq.call;
  f.qq.call = async (action, args) => {
    if (action === 'get_group_list') return groupList(action);
    assert.equal(action, 'get_group_member_list');
    assert.equal(args.group_id, 743265198);
    return [{ user_id: 888888, card: '泡泡' }];
  };
  const mockSend = f.qq.send;
  const at = [];
  f.qq.send = (kind, target, text, options) => {
    if (kind === 'group') at.push(options.atUserIds);
    return mockSend(kind, target, text);
  };
  f.agent.planQQTurn = () => assert.fail('不能回到普通聊天只口头承诺');
  const say = (id, text) => handleQQMessage({ ...f.msg, id, text }, id, f.env);

  await say('request-1', '去「朋友小屋」@888888');
  await say('request-2', '去朋友小屋 @888888');
  await say('request-2', '去朋友小屋 @888888');
  assert.deepEqual(at, [['888888'], ['888888']]);

  await say('no-group', '去别的群里 @888888');
  assert.equal(at.length, 2);
  assert.match(f.sent.at(-1).text, /要发到哪个群/);
  await say('only-group', '群号是 ７４３２６５１９８。');
  assert.equal(at.length, 3);

  await say('prefixed-group', '去群号：743265198 @888888');
  assert.equal(at.length, 4);
  f.config.qq.groupBlocklist = ['743265198'];
  await say('blocked-group', '去群号：743265198 @888888');
  assert.equal(at.length, 4);
  assert.match(f.sent.at(-1).text, /设置不允许/);
});

test('新的明确跨群语音可复用正文，同一 QQ 入站ID不重复合成', async t => {
  const f = fixture(t);
  const groupList = f.qq.call;
  let sent = 0;
  f.qq.call = async (action, args) => {
    if (action === 'get_group_list') return groupList(action);
    assert.equal(args.message[0].type, 'record');
    return { message_id: ++sent };
  };
  f.tools.synthesizeSpeech = async () => Buffer.from('mock audio');
  f.agent.taskJSON = async () => ({ text: '晚安' });
  for (const id of ['voice-first', 'voice-second', 'voice-second']) {
    await handleQQMessage({ ...f.msg, id, text: '去743265198发语音说晚安' }, id, f.env);
  }
  assert.equal(sent, 2);
});

test('跨群发表情走已核验的收藏与 OneBot 图片回执，不回发到私聊', async t => {
  const f = fixture(t);
  const item = f.tools.media.ingest('data:image/png;base64,dW5hbXVzZWQ=', '表情包，猫咪无语翻白眼', 'qq-sticker-sync');
  f.tools.media.markSticker(item.id);
  const list = f.qq.call;
  const sent = [];
  let fail = false;
  f.qq.call = async (name, args) => {
    if (name === 'get_group_list') return list(name);
    assert.equal(name, 'send_group_msg');
    assert.equal(args.group_id, 743265198);
    assert.deepEqual(args.message.map(segment => segment.type), ['image']);
    sent.push(args);
    return fail ? {} : { message_id: 42 };
  };
  f.agent.planQQTurn = () => assert.fail('明确跨群表情不进入闲聊');
  f.agent.taskJSON = async (_prompt, input) => {
    assert.equal(input.candidates[0].id, item.id);
    return { imageId: item.id };
  };
  const say = (id, text) => handleQQMessage({ ...f.msg, id, text }, id, f.env);
  assert.equal(crossSendIntent({ ...f.msg, text: '去你的QQ表情包收藏夹发一张你最喜欢的表情包' }, f.store), null);
  await say('sticker-send', '发那张无语的表情包到743265198群里');
  assert.equal(sent.length, 1);
  assert.match(f.sent.at(-1).text, /表情包发到群里/);
  await say('sticker-status', '发了吗？');
  assert.equal(sent.length, 1);
  assert.match(f.sent.at(-1).text, /表情包已经发到/);
  fail = true;
  await say('sticker-target', '去别的群里发一张无语的表情包');
  assert.match(f.sent.at(-1).text, /哪个群/);
  await say('sticker-target-id', '743265198');
  assert.equal(sent.length, 2);
  assert.match(f.sent.at(-1).text, /没有确认发送成功/);
  assert.equal(f.store.data.crossSendReceipts[f.msg.session].state, 'uncertain');
});

test('最近审核过的群跨会话轮次记住，明确改群会更新，另一个群不复用旧目标', async t => {
  const f = fixture(t);
  f.store.data.crossSendReceipts = { [f.msg.session]: { state: 'not_sent', target: '743265198', time: Date.now() } };
  f.agent.taskJSON = async () => ({ text: '晚安' });
  f.agent.planQQTurn = () => assert.fail('跨群指令不进入普通聊天');
  const say = (id, text) => handleQQMessage({ ...f.msg, id, text }, id, f.env);
  await say('previous-target', '发群里说晚安');
  assert.equal(f.sent[0].target, '743265198');
  // The last receipt can be overwritten without erasing the remembered destination.
  f.store.data.crossSendReceipts[f.msg.session] = { state: 'needs_target', time: Date.now() };
  await say('remembered-target', '在群里说晚安');
  assert.equal(f.sent.filter(row => row.kind === 'group').at(-1).target, '743265198');
  await say('different', '去别的群里说晚安');
  assert.match(f.sent.at(-1).text, /哪个群/);
  assert.equal(f.sent.filter(row => row.kind === 'group').length, 2);
  await say('select-different', '发这个群888888');
  assert.equal(f.sent.filter(row => row.kind === 'group').at(-1).target, '888888');
  await say('next-default', '去群里说晚安');
  assert.equal(f.sent.filter(row => row.kind === 'group').at(-1).target, '888888');
  f.config.qq.groupBlocklist = ['888888'];
  await say('blocked-default', '发群里说晚安');
  assert.match(f.sent.at(-1).text, /设置不允许/);
  assert.equal(f.sent.filter(row => row.kind === 'group').length, 4);
});

test('把这个熊大发群里会绑定最近那张收藏图和已记住的目标，无需模型拟稿', async t => {
  const f = fixture(t);
  const item = f.tools.media.ingest('data:image/png;base64,YmVhcg==', '表情包，棕熊托着下巴', f.msg.session);
  f.tools.media.markSticker(item.id);
  f.store.appendHistory(f.msg.session, 'user', '图片1：图片ID=' + item.id + '；一只棕熊', 64);
  f.store.data.crossSendTargets = { [f.msg.session]: '743265198' };
  const list = f.qq.call;
  const media = [];
  f.qq.call = async (name, args) => {
    if (name === 'get_group_list') return list(name);
    assert.equal(name, 'send_group_msg');
    assert.equal(args.group_id, 743265198);
    assert.equal(args.message[0].type, 'image');
    media.push(args);
    return { message_id: 77 };
  };
  f.agent.planQQTurn = f.agent.taskJSON = () => assert.fail('已确定图片和群时无需请求模型');
  await handleQQMessage({ ...f.msg, id: 'bear', text: '把这个熊大发群里' }, 'bear', f.env);
  assert.equal(media.length, 1);
  assert.match(f.sent.at(-1).text, /那张图发到群里/);
  assert.equal(f.store.data.crossSendReceipts[f.msg.session].image, true);
});

test('先记住群再接收到上一张表情包，合并批和分开两轮都能执行', async t => {
  const f = fixture(t);
  const item = f.tools.media.ingest('data:image/png;base64,YmVhcg==', '表情包，棕熊托着下巴', f.msg.session);
  f.tools.media.markSticker(item.id);
  f.store.appendHistory(f.msg.session, 'assistant', '[图片 '+item.id+']', 64);
  f.store.data.crossSendTargets = { [f.msg.session]: '743265198' };
  const groupList = f.qq.call;
  let images = 0;
  f.qq.call = async (action, args) => {
    if (action === 'get_group_list') return groupList(action);
    assert.equal(action, 'send_group_msg');
    assert.equal(args.group_id, 743265198);
    assert.equal(args.message[0].type, 'image');
    return { message_id: ++images };
  };
  f.agent.planQQTurn = f.agent.taskJSON = () => assert.fail('已知目标、素材或正文无需模型');
  const say = (id,text) => handleQQMessage({ ...f.msg, id, text }, id, f.env);
  let waits = 0;
  f.env.throttle.wait = async () => { waits++; };
  await say('half-target', '发群里');
  assert.equal(images, 0);
  assert.equal(f.sent.length, 0);
  assert.equal(waits, 0);
  assert.equal(f.store.data.crossSendReceipts[f.msg.session].waitForBody, true);
  await say('half-image', '发刚才那个表情包');
  assert.equal(images, 1);
  assert.equal(f.store.data.crossSendReceipts[f.msg.session].state, 'confirmed');

  const batch = mergeMessages([
    { ...f.msg, id: 'merged-group', text: '发群里' },
    { ...f.msg, id: 'merged-image', text: '发刚才那个表情包' },
  ]);
  await handleQQMessage(batch, 'merged', f.env);
  assert.equal(images, 2);
  await say('half-text-target', '发群里');
  await say('half-text', '就说：晚安');
  assert.equal(f.sent.filter(row => row.kind === 'group').at(-1).text, '晚安');
  await say('cancel-target', '发群里');
  await say('cancel-body', '算了');
  assert.equal(f.store.data.crossSendReceipts[f.msg.session], undefined);
  await say('cancel-merged', '发群里\n算了');
  assert.equal(f.store.data.crossSendReceipts[f.msg.session], undefined);
  assert.equal(images, 2);
});
