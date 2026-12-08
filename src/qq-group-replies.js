import { sourceAddress } from './group-addressing.js';
import { qqIdentityReply } from './person-identity.js';
import { qqIllustrationPrompt, sendQQIllustration } from './qq-features.js';
import { confirmedMessage } from './qq-processing.js';

const question = /[?？]|[吗嘛呢][。！!~～\s]*$|怎么|为什么|为啥|什么|哪[个里儿些种]|多少|几点|多久|能不能|可不可以|有没有|是不是|要不要|会不会/;

// A short retort addresses the behavior and ends the exchange.
export function insultReply(affinity) {
  if (affinity <= -15) return '少他妈骂人，到此为止。';
  if (affinity <= -6) return '操，别蹬鼻子上脸。';
  return '靠，说话别这么欠。';
}

export function groupReplyTargets(msg, insults = new Map()) {
  if (msg.kind !== 'group' || msg.unreadReview) return [];
  const bySender = new Map();
  for (const source of msg.sources || [msg]) {
    const text = String(source.text || '').trim();
    const address = sourceAddress(source, msg);
    if (!['self', 'open'].includes(address) || !question.test(text)) continue;
    const sender = String(source.sender);
    let item = bySender.get(sender);
    if (!item) {
      item = { ref: String(bySender.size + 1), source, required: false, questions: [] };
      bySender.set(sender, item);
    }
    item.questions.push(text);
    if (address === 'self' || !item.required) item.source = source;
    item.required ||= address === 'self';
  }
  for (const [sender, { source, affinity }] of insults) {
    const item = bySender.get(sender) || { ref: String(bySender.size + 1), questions: [] };
    bySender.set(sender, { ...item, source, required: true, retort: insultReply(affinity) });
  }
  return bySender.size > 1 || insults.size ? [...bySender.values()] : [];
}

function collectReplies(proposed, targets, result, maySing, stickers) {
  if (!Array.isArray(proposed)) return;
  const allowed = new Set(targets.map(item => item.ref));
  let stickerSelected = [...result.values()].some(reply => reply.sticker);
  for (const item of proposed) {
    const ref = String(item?.ref);
    if (!allowed.has(ref) || result.has(ref)) continue;
    const hasVoice = typeof item.voice === 'string' && !!item.voice.trim();
    const sing = maySing && item?.sing === true && hasVoice;
    if (hasVoice) result.set(ref, { text: item.voice.trim(), sing, voice: true, skipIllustration: true });
    else {
      const text = typeof item.reply === 'string' ? item.reply.trim() : '';
      const sticker = !stickerSelected && stickers.has(item.sticker) ? item.sticker : undefined;
      stickerSelected ||= !!sticker;
      if (text || sticker) result.set(ref, { text, sticker, illustration: item.illustration });
    }
  }
}

export async function replyToGroupBatch(targets, result, msg, {
  agent, tools, throttle, policy, energyMode, epoch, validate, log, mayIllustrate,
}) {
  const replies = new Map();
  for (const item of targets) {
    if (!item.required) continue;
    if (item.retort) {
      replies.set(item.ref, { text: item.retort, skipIllustration: true });
      continue;
    }
    const text = qqIdentityReply({ ...msg, ...item.source, sources: [item.source] }, policy);
    if (text) replies.set(item.ref, { text, skipIllustration: true });
  }
  const relevant = targets.filter(item => item.required || result.engage === true);
  const maySing = energyMode !== 'fog' && tools.singingAllowed?.();
  const stickers = new Set(energyMode === 'fog' ? [] :
    (tools.media?.stickers(6, msg.incomingImageIds || [], msg.text) || []).map(item => item.id));
  collectReplies(result.replies, relevant, replies, maySing, stickers);
  const missing = relevant.filter(item => item.required && !replies.has(item.ref));
  if (missing.length) {
    validate();
    try {
      const supplement = await agent.taskJSON(
        '本轮群聊漏答了以下已确认对你提问的人。只回答他们，每个 ref 都要有简短独立的答复。依次回应同一人的多个问题；无法确认的如实说明。只返回 {"replies":[{"ref":"1","reply":"短回答"}]}。不透露私聊。',
        { questions: missing.map(item => ({ ref: item.ref, text: item.questions.join('\n').slice(0, 1600) })) },
        { kind: 'qq', maxTokens: Math.max(180, missing.length * 55 + 100) },
      );
      collectReplies(supplement.replies, missing, replies, maySing, stickers);
    } catch (error) {
      log('QQ 群聊补答生成未完成：' + error.message);
    }
    validate();
    for (const item of missing) {
      if (!replies.has(item.ref)) replies.set(item.ref, { text: '我看到啦，这个我还没想好。', skipIllustration: true });
    }
  }
  if (!replies.size) return false;

  await throttle.wait(msg.session);
  const original = tools.current;
  let sent = 0;
  let illustration;
  let stickerSent = false;
  try {
    for (const item of targets) {
      const reply = replies.get(item.ref);
      if (!reply) continue;
      validate();
      const source = item.source;
      const quote = !!source.id;
      tools.begin(msg.session, {
        ...msg, ...source, sources: [source], key: `qq-reply:${msg.session}:${source.id || item.ref}`, memoryEpoch: epoch,
      });
      try {
        let receipt;
        if (reply.voice) {
          receipt = await tools.call('qq_send_voice', { kind: msg.kind, target: String(msg.target), text: reply.text, quote, sing: reply.sing === true });
        } else if (reply.text) {
          receipt = await tools.call('qq_reply_current', { text: reply.text, quote, mentionSender: !quote });
        }
        let deliveredSticker = false;
        if (reply.sticker && !stickerSent) {
          const image = await tools.call('qq_send_image', { kind: msg.kind, target: String(msg.target), imageId: reply.sticker, quote: quote && !reply.text });
          deliveredSticker = stickerSent = !!image?.imageId;
        }
        if (!confirmedMessage(receipt) && !deliveredSticker) continue;
        sent++;
        if (!illustration && !reply.sticker && tools.config.mediaModels?.image && energyMode !== 'fog' &&
            !reply.skipIllustration && mayIllustrate(source)) {
          const prompt = qqIllustrationPrompt(source.text || '', reply.illustration);
          if (prompt) illustration = { current: tools.current, prompt, receipt };
        }
      } catch (error) {
        log('QQ 群聊逐人回复未完成：' + error.message);
      }
    }
    if (illustration && !stickerSent) {
      tools.begin(msg.session, illustration.current);
      await sendQQIllustration(tools, illustration.prompt, illustration.receipt, log);
    }
  } finally {
    tools.current = original;
  }
  log(`QQ 群聊逐人回复 · 已确认 ${sent}/${replies.size} 位`);
  return true;
}
