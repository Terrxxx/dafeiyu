import {confirmedMessage} from './qq-processing.js';
import {chatAllowed} from './qq-policy.js';
import { mediaReceipt } from './image-description.js';

const groupMention = /^(?:(?:大肥鱼|鱼鱼|麻烦你|帮我|替我|请|你|现在|那就|可以|能不能)[，,：:\s]*)*(?:去|到|在|进|给)?\s*((?:(?:QQ\s*)?群号?\s*[:：]?\s*)?[1-9１-９][0-9０-９]{4,14}(?:\s*群)?|[“「『"][^”」』"\n]{1,60}[”」』"](?:群)?|[^，,：:\n@＠“「『"]{0,50}?群)(?:里面|里|内)?\s*(?:帮我|替我|去)?\s*(?:给我)?\s*(?:[@＠]|艾特)\s*(.*)$/su;
const namedGroupMention = /^(?:(?:大肥鱼|鱼鱼|麻烦你|帮我|替我|请|你|现在|那就|可以|能不能)[，,：:\s]*)*(?:去|到|在|进)\s*([^，,：:\n@＠“「『"]{1,60}?)\s*(?:[@＠]|艾特)\s*(.*)$/su;
const normalize = value => String(value ?? '').normalize('NFKC').trim().toLowerCase();

function explicitGroupMention(text, msg) {
  const nativeIds = (msg.sources || [msg]).flatMap(source => source.atUserIds || [])
    .map(String).filter(id => id !== String(msg.selfId));
  const instruction = text.trim();
  const match = instruction.match(groupMention) || instruction.match(namedGroupMention) ||
    (nativeIds.length && (instruction + ' @').match(groupMention));
  if (!match || /^(?:别(?!的)|不要|不用)|(?:私聊|当前会话|这里|这边)$|(?:发|说|转发)$/.test(match[1].trim())) return null;
  const tail = match[2].replace(/^(?:一下|一声)\s*/, '');
  const delimiter = /说\s*[:：]|[:：]|[，,]\s*(?=说|告诉)|\s+说\s*/.exec(tail);
  const person = delimiter ? tail.slice(0, delimiter.index) : tail;
  const body = delimiter ? tail.slice(delimiter.index + delimiter[0].length) : '';
  return {
    group: match[1].trim(),
    selectors: [...new Set([...nativeIds, ...person.split(/[@＠、，,]/).map(value => normalize(value).replace(/^[“「『"]|[”」』"。！!]$/g, '')).filter(Boolean)])],
    text: body.trim().replace(/^(?:说)?[：:\s]*/, '').replace(/^[“「『"]|[”」』"]$/g, ''),
  };
}

function groupLabel(label) {
  return normalize(label).replace(/^[“「『"]|[”」』"](?=群?$)/g, '').replace(/^(?:qq\s*)?群号?\s*(?:是\s*|[:：]\s*)?(?=\d)/, '');
}

function groupNumber(label) {
  return groupLabel(label).match(/^([1-9]\d{4,14})(?:\s*(?:这个|的)?群)?[。.!！]?$/)?.[1];
}

function groupForMention(groups, label) {
  const name = groupLabel(label);
  const id = groupNumber(label);
  if (id) return groups.find(group => group.id === id);
  const exact = groups.filter(group => normalize(group.name) === name);
  const matches = exact.length ? exact : groups.filter(group => normalize(group.name).replace(/群$/, '') === name.replace(/群$/, ''));
  return matches.length === 1 ? matches[0] : undefined;
}

function explicitGroupSticker(text) {
  const instruction = text.trim().replace(/^(?:(?:大肥鱼|鱼鱼|帮我|替我|麻烦你|请|你|现在|那就|能不能|可以)[，,：:\s]*)+/, '');
  const before = /^(?:去|到|在|给|往)\s*(.{1,65}?)(?:里面|里|内)?\s*(?:帮我|替我)?\s*(?:发送|发)([^。！？\n]{0,45}?)表情包[吧嘛呀。！!？?\s]*$/u.exec(instruction);
  if (before && !/收藏夹|^(?:我|我这边|私聊|这里|当前聊天)$/.test(before[1].trim()) &&
      (!instruction.startsWith('给') || /群/.test(before[1]) || groupNumber(before[1]))) {
    return { group: before[1].trim(), cue: before[2].trim() };
  }
  const after = /^(?:发送|发)([^。！？\n]{0,45}?)表情包\s*(?:到|给|去)\s*(.{1,60}?)(?:里面|里|内)?[吧嘛呀。！!？?\s]*$/u.exec(instruction);
  if (after && (/群/.test(after[2]) || groupNumber(after[2]))) return { group: after[2].trim(), cue: after[1].trim() };
  return null;
}

const genericGroup = /^(?:群|(?:这个|那个|原来那个|上次那个|刚才那个|之前那个|同一个|默认)(?:群|群聊)?)(?:里面|里|内)?$/u;
const groupFollowup = /^(?:那就|就|还是)?\s*(?:发(?:送)?(?:到|给)?|去|到|在)\s*(?:这个群|那个群|群号)?\s*[:：]?\s*([1-9１-９][0-9０-９]{4,14})(?:\s*(?:群|里|群里))?[。！!\s]*$/u;

function namedGroup(text) {
  const command = text.trim().replace(/^(?:(?:大肥鱼|鱼鱼|帮我|替我|麻烦你|请|你|现在|那就|可以|能不能)[，,：:\s]*)+/, '');
  const before = /^(?:去|到|在|给|向)\s*(.{1,65}?)(?:里面|里|内)?\s*(?:发|说|讲|通知|告诉)/u.exec(command);
  if (before) return before[1].trim();
  if (/^(?:发(?:送)?(?:到|去|给)?|通知|告诉)群(?:里面|里|内)/u.test(command) ||
      /^(?:发(?:送)?|通知|告诉).{0,40}?(?:给|到)?群(?:里面|里|内)(?:[：:\s]|$)/u.test(command)) return '群';
  return null;
}

function referencedGroupImage(text, msg) {
  const command = text.trim().replace(/^(?:(?:大肥鱼|鱼鱼|帮我|替我|麻烦你|请|你|现在|那就)[，,：:\s]*)+/, '');
  const forward = /^(?:把|将)?\s*((?:这个|这张|这幅|刚才那张|刚刚那张|上一张|刚才发的那张)[^“”「」"\n，。！？]{0,24}?)\s*(?:发到|发去|发送到|发给|发|转发到|转发给)\s*(.{1,60}?)[。！!吧呀\s]*$/u.exec(command);
  if (!forward || !/群|^[1-9]\d{4,14}$/.test(forward[2])) return null;
  return { group: forward[2].trim(), sourceIds: [...new Set(msg.incomingImageIds || [])] };
}

function recentImageIds(store, msg) {
  const latest = (store.data.histories[msg.session] || []).findLast(row =>
    row.id !== msg.historyEntryId && Date.now() - Date.parse(row.time) < 10 * 60000 &&
    (row.role === 'user' && /图片ID=[a-f0-9]{6}\b/i.test(row.content) ||
      row.role === 'assistant' && /^\[图片 [a-f0-9]{6}\]$/i.test(row.content)));
  return latest ? [...new Set([...latest.content.matchAll(/(?:图片ID=|\[图片 )([a-f0-9]{6})\b/gi)].map(match => match[1]))] : [];
}

function destinationOnly(text) {
  const match = /^(?:(?:大肥鱼|鱼鱼|帮我|请|你|那就)[，,：:\s]*)*(?:把它)?(?:发送到|发到|发给|发|送到)\s*(.{1,65}?)[。！!吧呀\s]*$/u.exec(text);
  if (!match) return null;
  const label = match[1];
  return groupNumber(label) || genericGroup.test(groupLabel(label)) || /^[^，。！？：:\n]{1,45}群(?:里面|里|内)?$/.test(label) && !/表情|图片|发到|送到|到.*群/.test(label) ? label : null;
}

function pendingBody(text, msg, store) {
  const reference = /^(?:(?:就|那就|把|帮我)\s*)*(?:(?:发|发送|转发)\s*)?(?:刚才|刚刚|上面|上一条)?(?:的)?(?:那|这)(?:个|张|幅|一张)?(?:表情包|表情|图|图片)(?:发一下|发|吧|呀)?[。！!]*$/u;
  if (reference.test(text)) return {
    image: { sourceIds: msg.incomingImageIds?.length ? [...new Set(msg.incomingImageIds)] : recentImageIds(store, msg) },
  };
  const sticker = /^(?:那就|就|帮我)?\s*(?:发|发送)((?:(?:一)?(?:张|个)|.{1,30}的)?)表情包[。！!吧呀]*$/u.exec(text);
  if (sticker) return { sticker: { cue: sticker[1] } };
  const voice = /^(?:就|那就|帮我)?\s*(?:用语音说|发(?:一条|条|个)?语音说)\s*[:：]?\s*(.+)$/su.exec(text);
  if (voice) return { voice: true, body: voice[1] };
  const message = /^(?:(?:就说|就发|正文[:：]?|发这句|说[:：]|发[:：])\s*([^]+)|[“「『"]([^]+)[”」』"])$/u.exec(text);
  return message ? { body: (message[1] || message[2]).replace(/^[：:\s]+/, '') } : null;
}

const raw=msg=>(msg.sources||[msg]).map(s=>String(s.text||'')).join('\n');
export function crossSendIntent(msg,store){
  const text=raw(msg),previous=store.data.crossSendReceipts?.[msg.session];
  if(/(?:发|发送)(?:出去|过去|出|过)?了(?:吗|没)|(?:[@＠]|艾特)(?:了|到)(?:吗|没)|发没发|有没有发|(?:怎么|为什么).{0,8}(?:没发|没看到|看不到)/.test(text)&&(/群/.test(text)||previous&&Date.now()-previous.time<30*60000))return{mode:'status'};
  const commandText=text.replace(/“[^”]*”|「[^」]*」|『[^』]*』|"[^"]*"/g,'');
  const fragments = text.split('\n').map(fragment => fragment.trim()).filter(Boolean);
  const contextText = fragments.at(-1) || '';
  const batchGroup = fragments.length > 1 ? destinationOnly(fragments.at(-2)) : null;
  if ((previous?.waitForBody || batchGroup) && /^(?:算了|取消|别发了|不用发了|不要发了)[。！!吧\s]*$/.test(contextText)) return { mode: 'cancel-body' };
  if(/不要|别发|别说|不用发|取消|假如|如果|他说|她说|举个例子|如何发|怎么发/.test(commandText))return null;
  if(/转发.{0,6}语音/.test(commandText))return null;
  const correctedGroup = contextText.match(groupFollowup)?.[1]?.normalize('NFKC') || groupNumber(contextText);
  if (correctedGroup && previous?.state === 'needs_target' && Date.now() - previous.time < 15 * 60000) {
    return { mode: 'send', request: previous.request, target: correctedGroup, voice: previous.voice,
      sticker: previous.sticker, mention: previous.mention, image: previous.image, body: previous.body, waitForBody: previous.waitForBody };
  }
  const directGroup = destinationOnly(contextText);
  if (directGroup) return { mode: 'send', group: directGroup, waitForBody: true, request: text };
  const body = pendingBody(contextText, msg, store);
  if (body && (batchGroup || previous?.waitForBody && Date.now() - previous.time < 15 * 60000)) {
    const group = batchGroup || previous.group;
    return { mode: 'send', ...body, group, target: batchGroup ? undefined : previous.target,
      request: batchGroup ? text : previous.request + '\n' + contextText };
  }
  const image = referencedGroupImage(contextText, msg);
  if (image) return { mode: 'send', image: { ...image, sourceIds: image.sourceIds.length ? image.sourceIds : recentImageIds(store, msg) }, request: text };
  if (msg.images?.length) return null;
  if (/^(?:我(?:现在)?去|我在|(?:你)?(?:为什么|为啥|怎么|是不是|有没有|记得))/.test(commandText.trim())) return null;
  const sticker = explicitGroupSticker(text.split('\n').at(-1));
  if (sticker) return { mode: 'send', sticker, request: text };
  if (previous?.sticker?.group && Date.now() - previous.time < 15 * 60000 && previous.state === 'needs_target' &&
      /^[\p{L}\p{N}\s_.\-、，,:：“”「」()（）!！。]{1,80}$/u.test(text.trim())) {
    return { mode: 'send', request: previous.request, sticker: { ...previous.sticker, group: text.trim() } };
  }
  if (previous?.image && previous.state === 'needs_target' && Date.now() - previous.time < 15 * 60000 && groupNumber(text)) {
    return { mode: 'send', request: previous.request, image: previous.image, target: groupNumber(text) };
  }
  const mention = explicitGroupMention(text, msg);
  if (mention) return { mode: 'send', mention, request: text };
  if (previous?.mention && Date.now() - previous.time < 15 * 60000 &&
      ['needs_target', 'needs_mention'].includes(previous.state) &&
      (/^[\p{L}\p{N}@＠\s_.\-、，,:：“”「」()（）!！。]{1,80}$/u.test(text.trim()) || !text.trim() && msg.atUserIds?.length)) {
    const reply = text.trim().replace(/^(?:群(?:号|名)?|QQ(?:号)?|成员|@|＠)\s*[:：]\s*/i, '');
    return {
      mode: 'send', request: previous.request, target: previous.target,
      mention: previous.state === 'needs_target' ? { ...previous.mention, group: reply }
        : { ...previous.mention, selectors: [...(msg.atUserIds || []), ...reply.split(/[@＠、，,]/).map(normalize).filter(Boolean)] },
    };
  }
  const instruction=commandText.replace(/^(?:大肥鱼|鱼鱼)\s*[:：]\s*/, '').split(/[:：]/,1)[0];
  const voice=/(?:发(?:送)?\s*(?:一?(?:条|段|个|句)\s*)?语音|(?:用|以)\s*语音|语音\s*(?:说|讲|发))/.test(instruction);
  if(!voice&&/图片|照片|表情包|视频文件|转发聊天记录/.test(commandText))return null;
  if(/^(?:你)?(?:为什么|为啥|怎么|是不是|有没有|记得)|^(?:我|你)(?:已经|刚才|昨天|之前)|你在群.{0,20}(?:说了什么|说没有)/.test(text))return null;
  const pending=['needs_target','needs_content'].includes(previous?.state)&&Date.now()-previous.time<15*60000;
  const followup=pending&&(/^[\s\d，,。!！这是个群群号\p{L}_-]{1,80}$/u.test(text)||previous.state==='needs_content'&&/^(?:就说|说[:：]|发[:：]|正文[:：]?|发这句|[“「『"])/.test(text));
  const command=/(?:^|[\n，。])\s*(?:那|好|现在|赶紧|快|你|请|麻烦你|帮我|替我|帮忙|能不能|可以|能否){0,5}(?:(?:去|到|在|给|向).{0,50}群.{0,20}(?:发|说|讲|通知|告诉)|(?:发|说|讲).{0,20}(?:群里|群聊|群内)|(?:通知|告诉).{0,25}群)/s.test(commandText)||
    voice&&/(?:^|[\n，。])\s*(?:(?:大肥鱼|鱼鱼)[，,：:\s]*)?(?:那|好|现在|赶紧|快|你|请|麻烦你|帮我|替我|帮忙|能不能|可以|能否){0,5}\s*(?:(?:去|到|在)\s*(?!这(?:里|边)|私聊|当前会话)[^，。！？\n]{1,50}?(?:发(?:送)?\s*(?:一?(?:条|段|个|句)\s*)?语音|(?:用|以)?语音\s*(?:说|讲))|(?:发(?:送)?\s*(?:一?(?:条|段|个)\s*)?语音|用语音).{0,24}(?:到|给|在).{0,30}群)/s.test(commandText);
  const numericTarget = text.match(/(?:^|[\n，。])\s*(?:那|好|现在|赶紧|快|你|请|麻烦你|帮我|替我|帮忙|能不能|可以|能否){0,5}\s*(?:去|到|在|给|向)\s*(?:QQ群|群号)?\s*([1-9]\d{4,14})(?!\d)\s*(?:群(?:里|内)?)?\s*(?:(?:用|以)?语音(?:方式)?\s*)?(?:发|说|讲|通知|告诉)/u)?.[1];
  if(!command&&!numericTarget&&!followup)return null;
  if(/你(?:会不会|能不能).{0,15}(?:发(?:送)?消息|群发)/.test(text)&&!/帮我|替我|[:：“「『]/.test(text))return null;
  const useFollowup=followup&&!command&&!numericTarget;
  const additionalIds = [...new Set(text.split('\n').map(groupNumber).filter(Boolean))];
  const target=numericTarget||(!useFollowup&&additionalIds.length===1?additionalIds[0]:undefined)||(useFollowup?previous.target:undefined);
  return{mode:'send',group:useFollowup&&previous.state==='needs_target'?text:namedGroup(contextText),voice:voice||useFollowup&&previous.voice===true,request:useFollowup?previous.request+'\n'+(previous.state==='needs_content'?'正文补充：':'目标补充：')+text:text,...(target?{target}:{})};
}
export const crossSendPromise=text=>/(?:已经|刚刚|已|这就|马上|现在|立刻|稍后).{0,25}(?:发|说|传|通知).{0,15}群|(?:已经|刚刚|这就|马上|现在|立刻|稍后).{0,35}群.{0,15}(?:发|说|传|通知)|(?:群里|群内|群聊).{0,15}(?:发了|说了|发好|收到)/.test(text);
function targetGroup(groups,request){
  const ids=groups.filter(g=>new RegExp(`(^|[^0-9])${g.id}([^0-9]|$)`).test(request));
  if(ids.length===1)return ids[0];if(ids.length>1)return null;
  const names=groups.filter(g=>g.name.length>=2&&request.normalize('NFKC').includes(g.name.normalize('NFKC')));
  return names.length===1?names[0]:null;
}
export async function handleCrossSend(intent,msg,{agent,tools,store,log,validate}){
  store.data.crossSendReceipts||={};const receipts=store.data.crossSendReceipts;
  if (intent.mode === 'cancel-body') {
    delete receipts[msg.session];
    store.save();
    return '好，这条先不发。';
  }
  if(intent.mode==='status'){
    const previous=receipts[msg.session];
    if(previous?.state==='confirmed')return previous.mention?'已经在那个群里 @ 到啦～':previous.voice?'语音已经发到那个群啦～':previous.sticker?'表情包已经发到那个群啦～':previous.image?'那张图已经发到群里啦～':'已经发到那个群啦～';
    if(previous?.state==='previously_processed')return'这条内容之前处理过，本次没有重复发，也没有新的发送回执。';
    if(previous?.state==='uncertain')return'上次没有取得完整发送回执，暂时不能确认送达，我没有重复发。';
    if(previous?.state==='voice_disabled')return'QQ 语音没开启，上次没发。';
    if(previous?.state==='needs_target')return'还没发，要先确认发到哪个群呀。';
    if(previous?.state==='needs_mention')return'还没发，要先确认 @ 谁。';
    if(previous?.state==='needs_content')return'还没发，要先确认发哪句话呀。';
    return'这边没有那条消息的发送成功回执，暂时不能说发好了。';
  }
  validate();
  const voice=intent.voice===true;
  const sticker = intent.sticker;
  const image = intent.image;
  const tool=sticker||image?'qq_send_image':voice?'qq_send_voice':'qq_send_message';
  if(voice&&((tools.qq.policy?.()||tools.config.qq)?.voiceEnabled===false||!tools.components.allowed(tool))){
    receipts[msg.session]={state:'voice_disabled',time:Date.now(),voice};store.save();
    return'QQ 语音没开启，这次没发。';
  }
  if(!tools.schemas.some(s=>s.function.name===tool))return voice?'当前账号没有开放跨群语音。':'当前账号没有开放跨会话发送功能。';
  const mention = intent.mention;
  const policy = tools.qq.policy?.() || tools.config.qq;
  const label = (image || sticker || mention)?.group || intent.group;
  const implicit = !!label && genericGroup.test(groupLabel(label));
  const preferences = store.data.crossSendTargets ||= {};
  const remembered = preferences[msg.session];
  const previous = receipts[msg.session];
  const previousVerified = ['confirmed', 'not_sent', 'needs_content', 'needs_mention', 'previously_processed', 'uncertain'].includes(previous?.state) ? previous.target : undefined;
  const targetId = intent.target || (label && groupNumber(label)) || (implicit && (remembered || previousVerified));
  if (intent.waitForBody) {
    receipts[msg.session] = { state: targetId ? 'needs_content' : 'needs_target', time: Date.now(), target: targetId || undefined,
      group: label, request: intent.request.slice(0, 1500), waitForBody: true };
    store.save();
    return null;
  }
  const askForGroup = () => {
    receipts[msg.session] = { state: 'needs_target', time: Date.now(), voice, mention, sticker, image, group: label, waitForBody: intent.waitForBody, body: intent.body, request: intent.request.slice(0, 1500) };
    store.save();
  };
  if (targetId && !chatAllowed(policy, 'group', targetId)) {
    askForGroup();
    return '设置不允许我在这个群发言，还没发。请换个群或检查 QQ 群聊设置。';
  }
  let groups;
  try{
    groups=(await tools.qq.call('get_group_list')).map(g=>({id:String(g.group_id),name:String(g.group_name||g.group_id)})).filter(g=>/^[1-9]\d*$/.test(g.id)&&chatAllowed(tools.qq.policy?.()||tools.config.qq,'group',g.id));
  }catch(error){log('跨群发送：目标列表读取失败 · '+error.message);return'群列表暂时没读到，还没发送。';}
  validate();
  if(!groups.length)return'当前没有允许发言的群，还没发送；请检查群聊开关和黑白名单。';
  const target = targetId ? groups.find(group => group.id === targetId)
    : label ? groupForMention(groups, label) : targetGroup(groups, intent.request);
  if (!target) {
    askForGroup();
    return targetId ? '可发言的 QQ 群列表里找不到这个群号，还没发。请核对群号。'
      : '要发到哪个群呀？请给准确群名或群号，我还没发送。';
  }
  // Keep the verified destination even if drafting or sending fails later.
  preferences[msg.session] = target.id;
  store.save();
  let atUserIds;
  if (mention) {
    const retry = () => {
      receipts[msg.session] = { state: 'needs_mention', time: Date.now(), target: target.id, mention, request: intent.request.slice(0, 1500) };
      store.save();
    };
    if (!mention.selectors.length) {
      retry();
      return '群找到了，要 @ 谁呀？给我群名片或 QQ 号。';
    }
    if (mention.selectors.some(value => /^(?:all|全体(?:成员)?|所有人|大家)$/i.test(value))) {
      retry();
      return '请给我具体群成员的名字或 QQ 号，我还没发。';
    }
    let members;
    try {
      members = await tools.qq.call('get_group_member_list', { group_id: Number(target.id) });
      if (!Array.isArray(members)) throw Error('成员列表格式无效');
    } catch (error) {
      retry();
      log('跨群 @：成员列表读取失败 · ' + error.message);
      return '暂时没查到群成员，还没 @。';
    }
    validate();
    const ids = mention.selectors.map(value => {
      const selector = value === '我' ? String(msg.sender) : value.replace(/^qq(?:号)?\s*[:：]?\s*(?=\d)/i, '');
      const matches = new Set(members.filter(member => /^[1-9]\d*$/.test(String(member.user_id)) &&
        (/^\d+$/.test(selector) ? String(member.user_id) === selector
          : [member.card, member.nickname].some(name => normalize(name) === selector)))
        .map(member => String(member.user_id)));
      return matches.size === 1 ? [...matches][0] : null;
    });
    atUserIds = [...new Set(ids)];
    if (atUserIds.includes(null) || atUserIds.length > 3) {
      retry();
      return '有成员没能唯一确认，或超过三人。给我准确的 QQ 号，我还没发。';
    }
  }
  let imageId;
  if (image) {
    const refs = image.sourceIds;
    if (refs.length !== 1) return refs.length ? '我看到不止一张图，把要发的那一张单独发给我呀。' : '没找到你说的那张图，发给我一下呀。';
    try {
      const asset = tools.media.get(refs[0], msg.session);
      if (!asset.savedSticker && !asset.publicAsset) return '这张图还不能跨群发。是表情包的话，先让我收藏一下。';
      imageId = asset.id;
    } catch (error) {
      log('跨群发送图片：素材不可用 · ' + error.message);
      return '那张图现在取不到，没发到群里。';
    }
  }
  if (sticker) {
    const session = 'qq:group:' + target.id;
    const context = (store.data.histories[session] || []).slice(-3).map(row => row.content.slice(0, 160)).join('\n');
    const query = sticker.cue.replace(/^\s*(?:一?(?:个|张|种|枚))\s*/, '').trim() || context;
    const candidates = tools.media?.stickers(8, [], query) || [];
    if (!candidates.length) {
      receipts[msg.session] = { state: 'not_sent', time: Date.now(), target: target.id };
      store.save();
      return 'QQ 收藏里暂时没有同步好的表情，这次还没发。';
    }
    const exact = query.match(/\b[a-f0-9]{6}\b/i)?.[0]?.toLowerCase();
    if (exact && candidates.some(item => item.id === exact)) imageId = exact;
    else {
      const draft = await agent.taskJSON('根据管理员请求从已收藏表情中选择一张。只返回 {"imageId":"候选ID"}。有明确情绪要求时选符合的图；都不合适就留空。群聊近期内容仅供理解语境，不复述。', {
        request: intent.request, context, candidates,
      }, { kind: 'qq', maxTokens: 70 });
      if (candidates.some(item => item.id === draft.imageId)) imageId = draft.imageId;
    }
    if (!imageId) {
      receipts[msg.session] = { state: 'not_sent', time: Date.now(), target: target.id };
      store.save();
      return '没在 QQ 收藏候选里选到适合的表情，这次没发。';
    }
  }
  const history=mention||sticker||image?[]:(store.data.histories[msg.session]||[]).filter(r=>r.id!==msg.historyEntryId&&Date.now()-Date.parse(r.time)<15*60000).slice(-8).map(r=>({role:r.role,content:r.content.slice(0,500)}));
  const draft=sticker||image ? null : mention ? { text: mention.text } : intent.body ? {text: intent.body} : await agent.taskJSON('根据当前发送者明确要求及本私聊中已确认要公开的内容，拟一条发往已核验QQ群的消息。只返回{"text":"拟发正文"}。只能使用本人授权公开的内容；不披露其他私聊，不把口头承诺当作已经发送。目标已由程序确定，不另选群、不编群号、不自行@任何人。用户已给正文则保持原意，缺少要说的具体内容就text留空。'+(voice?'这条正文会合成为语音，只写实际要说的话，限200字。':''),{request:intent.request,target,speaker:msg.qqNickname||msg.name,history},{kind:'qq',maxTokens:400});
  if(!sticker&&!image&&(typeof draft.text!=='string'||(!mention&&!draft.text.trim())||draft.text.trim().length>(voice?200:1000))){receipts[msg.session]={state:'needs_content',time:Date.now(),target:target.id,voice,request:intent.request.slice(0,1500)};store.save();return'群找到了，具体要说哪句话呀？我还没发送。';}
  validate();tools.targets.add('group:'+target.id);
  const operationKey = 'qq-cross-command:' + msg.session + ':' + (msg.id || tools.current.key);
  receipts[msg.session]={state:'pending',time:Date.now(),target:target.id};store.save();
  try{
    if (sticker && !tools.media.get(imageId, msg.session).savedSticker) throw Error('选中的表情不在 QQ 收藏中');
    const args = sticker||image ? { imageId } : { text: draft.text.trim(), ...(atUserIds ? { atUserIds } : {}) };
    const result=await tools.call(tool,{kind:'group',target:target.id,...args}, { operationKey });
    if(result?.skipped){receipts[msg.session]={state:result.state==='sent'?'previously_processed':'uncertain',time:Date.now(),target:target.id};store.save();return result.state==='sent'?'这条 QQ 指令已经执行过啦，没有重复发送。':'这条内容此前的发送状态不明，这次没有重复发。';}
    const receipt = result?.[mediaReceipt] || result;
    if(!confirmedMessage(receipt))throw Error('QQ未返回完整消息ID');
    receipts[msg.session]={state:'confirmed',time:Date.now(),target:target.id,voice,mention:!!mention,sticker:!!sticker,image:!!image,messageIds:(receipt.messages||[receipt]).map(r=>String(r.message_id))};store.save();
    log('跨群发送：'+(mention?'@ 成员':voice?'语音':sticker?'表情包':image?'图片':'文字')+' · 已核验群目标并取得发送消息ID');return mention?'已经在那个群里 @ 到啦～':voice?'语音发到群里啦～':sticker?'表情包发到群里啦～':image?'那张图发到群里啦～':'发到群里啦～';
  }catch(error){receipts[msg.session]={state:'uncertain',time:Date.now(),target:target.id};store.save();log('跨群发送：未确认送达 · '+error.message);return mention?'这次没收到 QQ 的 @ 发送回执。':voice?'这次语音没有确认发送成功。':'这次没有确认发送成功，先别当作已经送达，我不会自动重发。';}
}
