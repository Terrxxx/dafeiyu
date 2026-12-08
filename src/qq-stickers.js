import { createHash } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';

const memeCue = /表情包|斗图|反应梗图|反应表情|(?:卡通|动漫|手绘|像素).{0,12}表情/;
export const isStickerDescription = description => memeCue.test(description);
const sensitiveCue = /截图|聊天记录|二维码|账号|手机号|电话|身份证|地址|私密|密码|水印|真人|自拍|合照|个人信息|证件|不是表情包|不确定|无法辨认/;

export function incomingStickerCandidates(media, msg, { explicit = false } = {}) {
  if (msg.unreadReview) return [];
  return (msg.incomingImageIds || []).flatMap(id => {
    const item = media?.item(id);
    if (!item || (!explicit && item.savedSticker) || !item.scopes.includes(msg.session)) return [];
    const fresh = msg.incomingImageDescriptions?.[id];
    const description = fresh || item.description;
    if (!description || sensitiveCue.test(description) || sensitiveCue.test(item.description)) return [];
    if (!explicit && !isStickerDescription(description)) return [];
    return [{ id, cue: description.slice(0, 48) }];
  });
}

export async function warmQQSticker(tools, log) {
  if (!tools.inspectImage || tools.sleep?.windDown?.()?.active) return;
  tools.begin('qq-sticker-sync');
  try {
    const list = await tools.call('qq_list_stickers', {});
    const pending = list.filter(item => !item.imageId);
    if (!pending.length) return;
    // Rotate past unavailable CDN entries instead of blocking the next favorite.
    const cursor = tools.stickerSyncCursor || 0;
    const item = pending[cursor % pending.length];
    try {
      const result = await tools.call('qq_inspect_sticker', { id: item.id });
      if (result.imageId) log('QQ 收藏表情已加入候选 · 图片 ID ' + result.imageId);
      else tools.stickerSyncCursor = cursor + 1;
    } catch (error) {
      tools.stickerSyncCursor = cursor + 1;
      throw error;
    }
  } catch (error) {
    log('QQ 收藏表情暂未同步 · ' + error.message);
  }
}

export function stickerCollectionIntent(msg) {
  const command = (msg.sources || [msg]).map(source => String(source.text || '').trim()).filter(Boolean).at(-1) || '';
  const text = command.replace(/^(?:(?:大肥鱼|鱼鱼|帮我|麻烦你|请|你|把|将)[，,：:\\s]*)+/, '');
  if (/^(?:看看|看一下|查看|打开|给我看看).{0,16}(?:收藏夹|收藏的表情|表情收藏)/.test(text)) return 'list';
  if (/^(?:给我|帮我)?(?:收藏|保存|存下|收下|存|加到收藏).{0,24}(?:表情包|表情|这(?:两|三|几|一)?(?:张|个))/.test(text) ||
      /^(?:这|刚发的).{0,14}(?:表情包|表情|张图).{0,8}(?:帮我)?(?:收藏|保存|存一下|存起来)/.test(text)) return 'save';
  return null;
}

export async function readQQStickerFavorites(qq) {
  // NapCat accepts a count, rather than a page cursor. Grow until the list fits.
  for (let count = 200; ; count *= 2) {
    const entries = await qq.call('fetch_custom_face_detail', { count });
    if (!Array.isArray(entries)) throw new Error('QQ 表情收藏列表格式无效');
    if (entries.length < count) return entries;
  }
}

const tones = [
  /哈哈|笑|好笑|搞笑|欢笑|逗|捂脸|乐死/,
  /无语|白眼|嫌弃|沉默|眼神呆|呆滞|茫然/,
  /难过|哭|委屈|伤心|泪|抱抱|安慰/,
  /喜欢|可爱|贴贴|爱心|害羞|撒娇|脸红/,
  /生气|发火|愤怒|炸毛|恼火/,
  /同意|赞同|好耶|好呀|赞|点头|比勾|收到/,
  /震惊|惊讶|吓|瞪眼|惊呆|不敢相信/,
  /疑惑|困惑|问号|奇怪|纳闷|思考/,
  /困了|晚安|睡|打哈欠|累/,
];
function terms(text) {
  const normalized = String(text || '').normalize('NFKC').toLowerCase();
  return new Set([...normalized.matchAll(/(?=([\p{Script=Han}]{2}))/gu)].map(match => match[1])
    .concat(normalized.match(/[a-z0-9]{2,}/g) || []));
}

export function stickerRanking(query) {
  const words = terms(query);
  const mood = tones.filter(pattern => pattern.test(query));
  return item => {
    const cue = String(item.description || '');
    const tokens = terms(cue);
    let score = words.has(item.shortId) ? 50 : 0;
    for (const word of words) if (tokens.has(word)) score += 2;
    for (const pattern of mood) if (pattern.test(cue)) score += 5;
    return score;
  };
}

export async function isQQStickerFavorite(qq, md5) {
  return (await readQQStickerFavorites(qq)).some(entry => String(entry.md5 || entry.fileMd5 || '').toLowerCase() === md5);
}

export async function saveQQStickerToFavorites(qq, file, bytes, { checkFirst = false } = {}) {
  const md5 = createHash('md5').update(bytes).digest('hex');
  const found = () => isQQStickerFavorite(qq, md5);
  if (checkFirst && await found()) return { alreadySaved: true };
  const result = await qq.call('add_custom_face', { file, md5, is_origin: true });
  if ((typeof result === 'number' && result !== 0) ||
      (result?.result !== undefined && Number(result.result) !== 0)) throw new Error('QQ 拒绝了表情收藏请求');
  for (let i = 0; i < 3; i++) {
    if (i) await delay(500);
    if (await found()) return { alreadySaved: false };
  }
  throw new Error('QQ 收藏列表尚未出现这张表情');
}
