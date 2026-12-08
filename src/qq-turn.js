import { canOperateQQ, incomingAllowed } from './qq-policy.js';
import { acceptedSource, assertMemoryEpoch } from './user-controls.js';
import { chatFamilies } from './tool-routing.js';
import { conversationPacket } from './context-packet.js';
import { explicitVideoRequest, replyToVideoRequest } from './qq-video-request.js';
import { operationToolNames } from './tool-routing.js';
import {publicationPromise,handlePublication} from './publication-turn.js';
import { qzoneReadIntent, readRequestedSpace, qzoneReadMaterial } from './qzone-read-turn.js';
import {messageStage} from './qq-processing.js';
import {sourceAddress} from './group-addressing.js';
import {crossSendIntent,handleCrossSend,crossSendPromise} from './qq-cross-send.js';
import { groupReplyTargets, insultReply, replyToGroupBatch } from './qq-group-replies.js';
import { qqIllustrationPrompt, tryQQIllustration } from './qq-features.js';
import { incomingStickerCandidates, readQQStickerFavorites, stickerCollectionIntent } from './qq-stickers.js';

function explicitImagePrompt(text) {
  const prompt = String(text || '').trim();
  if (/(?:先不|暂时不|别|不要)(?:发图|发送|发给|发到|发出来)|(?:只|仅)(?:描述|提供提示词|写提示词)/.test(prompt)) return '';
  const command = prompt.replace(/^(?:大肥鱼|鱼鱼|请|麻烦|拜托|你|能不能|可以|帮我|给我|用生图功能|用生图模型|再|[，,：:\s])+/, '');
  const asksToDraw = /^(?:生图(?:[，,：:\s]|$)|画(?:一[张幅]|个|只|张|幅|一下))/.test(command);
  const asksToGenerate = /^(?:生成|制作|绘制|做|出)(?!了|的)[^。！？\n]{0,64}(?:图片|图像|插画|海报|头像|表情包|一张图|一幅画)/.test(command);
  return asksToDraw || asksToGenerate ? prompt : '';
}

export async function handlePlannedQQ(msg,key,{agent,store,tools,qq,throttle,log},pictures,energyMode,epoch,{publication,identityReply}={}) {
  // Save source text before any model call, including silent turns and provider failures.
  store.appendHistory(msg.session,'user',`${msg.name||msg.sender}（${msg.sender}）：${msg.text}${pictures?'\n'+pictures:''}`,agent.config.agent.historyMessages);
  msg={...msg,historyEntryId:store.data.histories[msg.session].at(-1).id};
  tools.begin(msg.session,{...msg,key,memoryEpoch:epoch});
  for(const source of msg.sources||[msg])tools.sleep?.noteChat?.(`qq-incoming:${msg.session}:${source.id}`,{kind:msg.kind,target:msg.target,direction:'incoming'});
  const validate=()=>{assertMemoryEpoch(store,epoch);tools.sleep?.assertAwake();if((msg.sources||[msg]).some(s=>!incomingAllowed(qq.policy?.()||agent.config.qq||{},msg.kind,msg.target,s.sender)||!acceptedSource(store,s,msg.receivedAt)))throw Error('会话权限已变化，本轮回复已取消');};
  const policy = qq.policy?.() || agent.config.qq;
  const admin = canOperateQQ(msg, policy);
  if (!admin) publication = null;
  const send = async text => {
    await throttle.wait(msg.session);
    validate();
    await tools.call('qq_reply_current', { text });
  };
  if (identityReply) { await send(identityReply); return; }
  const stickerIntent = admin && energyMode !== 'fog' ? stickerCollectionIntent(msg) : null;
  if (stickerIntent) {
    messageStage(store, msg, 'tools');
    validate();
    if (stickerIntent === 'list') {
      let rows;
      try { rows = await readQQStickerFavorites(qq); }
      catch (error) { log('QQ 表情收藏夹读取未完成 · ' + error.message); }
      await send(rows ? '刚查了 QQ 自带的收藏，读到 ' + rows.length + ' 个表情。' : 'QQ 收藏夹暂时没读到。');
      return;
    }
    const requested = [...new Set(msg.incomingImageIds || [])];
    if (!requested.length) {
      await send('把要存的表情和这句话一起发过来呀。');
      return;
    }
    const candidates = incomingStickerCandidates(tools.media, msg, { explicit: true });
    if (!candidates.length) {
      log('QQ 表情收藏：本轮没有通过检查的图片');
      await send('这批图片没有通过收藏检查，QQ 收藏里还没新增表情。');
      return;
    }
    const total = Math.max(requested.length, msg.images?.length || 0);
    let confirmed = 0;
    for (const imageId of requested) {
      if (!candidates.some(item => item.id === imageId)) continue;
      try {
        validate();
        const saved = await tools.call('qq_save_sticker', { imageId });
        if (saved.saved === true) confirmed++;
        if (saved.saved && !saved.skipped) log('QQ 表情已加入收藏 · 图片 ID ' + imageId);
      } catch (error) { log('QQ 表情未能收藏 · ' + error.message); }
    }
    if (confirmed === total) await send('这 ' + confirmed + ' 张都存进 QQ 收藏啦。');
    else if (confirmed) await send('QQ 收藏里确认了 ' + confirmed + ' 张，另外 ' + (total - confirmed) + ' 张还没确认。');
    else await send('这次没能在 QQ 收藏列表里核实到。');
    return;
  }
  const handlePublish = async () => {
    messageStage(store,msg,'tools');
    const validatePublish = () => {
      validate();
      if (!canOperateQQ(msg, qq.policy?.() || agent.config.qq)) throw Error('管理员权限已变化，本轮发布已取消');
    };
    validatePublish();
    await send(await handlePublication(publication,msg,{agent,store,tools,log,validate:validatePublish}));
  };
  const spaceIntent=admin&&energyMode!=='fog'?qzoneReadIntent(msg,store):null;
  if (publication?.explicit && (publication.mode === 'publish' || publication.mode === 'status' && !spaceIntent)) {
    await handlePublish();
    return;
  }
  const crossSend=admin&&energyMode!=='fog'?crossSendIntent(msg,store):null;
  if(crossSend){
    messageStage(store,msg,'tools');
    const text=await handleCrossSend(crossSend,msg,{agent,store,tools,log,validate});
    if (text === null) { messageStage(store, msg, 'awaiting_content'); return; }
    await send(text);
    return;
  }
  if(publication&&!spaceIntent&&['publish','status','choose-platform'].includes(publication.mode)&&energyMode!=='fog'){
    await handlePublish();
    return;
  }
  const video=admin&&energyMode!=='fog'&&!(msg.images||[]).length?explicitVideoRequest(msg,store):null;
  if(video)return replyToVideoRequest(video,msg,key,{agent,store,tools,throttle,log,validate});
  const qzoneRead=spaceIntent?await readRequestedSpace(spaceIntent,{tools,log,validate}):null;
  log('QQ：合并判断与回复生成');
  messageStage(store,msg,'generating');
  const result=await agent.planQQTurn(msg,{pictures,energyMode,qzoneRead});
  if(!admin&&crossSendIntent(msg,store)?.mode==='send')result.reply='跨群发消息这件事，要由我的管理员在私聊里发起。';
  if (admin && crossSendPromise(result.reply || '')) {
    result.reply = '这轮还没有取得跨群发送回执，暂时不能说已经发出。';
    if (/(?:发|转发|发送).{0,35}群|群.{0,15}(?:发|转发)/s.test(msg.text)) {
      result.image = '';
      result.voice = '';
    }
  }
  if(msg.kind==='group'&&(result.engage===false||!(msg.sources||[msg]).some(s=>sourceAddress(s,msg)==='self')&&result.engage!==true)){
    result.reply='';result.image='';result.voice='';result.capabilities=[];result.summary='群聊未确认适合本账号参与，保持安静';
  }
  validate();
  let insults;
  try { insults = agent.feelings.applyChat(msg,{users:Array.isArray(result.users)?result.users:[]},'chat:'+key); }
  catch(error){store.audit('chat-analysis-rejected',{reason:error.message});}
  if (energyMode !== 'fog' && typeof result.saveSticker === 'string' &&
      incomingStickerCandidates(tools.media, msg).some(item => item.id === result.saveSticker)) {
    try {
      const saved = await tools.call('qq_save_sticker', { imageId: result.saveSticker });
      if (saved.saved && !saved.skipped) log('QQ 表情已加入收藏 · 图片 ID ' + saved.imageId);
    } catch (error) { log('QQ 表情未能收藏 · ' + error.message); }
  }
  if(Array.isArray(result.style)&&result.style.length){agent.personality.applyReflection(msg.session,result.style,(msg.sources||[msg]).map(s=>({role:'user',content:s.text||''})));}
  const mayIllustrate = source => !explicitImagePrompt(source.text) &&
    !/(?:发|转发|发送)(?:到|给).{0,20}(?:群|好友|空间|动态)/.test(source.text || '');
  const privateInsult = msg.kind === 'private' && !msg.unreadReview && insults?.get(String(msg.sender));
  if (privateInsult) {
    await send(insultReply(privateInsult.affinity));
    return;
  }
  const groupTargets = groupReplyTargets(msg, insults);
  if (groupTargets.length && await replyToGroupBatch(groupTargets, result, msg, {
    agent, tools, throttle, policy, energyMode, epoch, validate, log, mayIllustrate,
  })) return;
  const imagePrompt = admin && energyMode !== 'fog'
    ? (msg.sources || [msg]).map(source => explicitImagePrompt(source.text)).findLast(Boolean) || '' : '';
  const planned = result.generate;
  const validPlan = ['image', 'music', 'effect'].includes(planned?.kind) &&
    typeof planned.prompt === 'string' && !!planned.prompt.trim() && planned.prompt.length <= 1000;
  let generation = validPlan ? planned : null;
  if (imagePrompt && generation?.kind !== 'image') generation = { kind: 'image', prompt: imagePrompt };
  if (admin && energyMode !== 'fog' && generation) {
    const { kind, prompt } = generation;
    if (!tools.generationKinds().includes(kind)) {
      await send('这项媒体生成没开启。可以在「密钥与安全」里配置。');
      return;
    }
    await throttle.wait(msg.session);
    validate();
    try {
      const sent = await tools.call('qq_generate_media', { mediaKind: kind, prompt, quote: result.quote === true });
      if (sent?.imageId) log('QQ 生图：已收到图片发送回执，图片 ID ' + sent.imageId);
    } catch (error) {
      log('QQ 媒体生成或发送未完成：' + error.message);
      if (!tools.currentAttempted) await send('这次没生成成功。' + error.message);
    }
    return;
  }
  const families=Array.isArray(result.capabilities)?[...new Set(result.capabilities)].filter(x=>[...chatFamilies,'qq'].includes(x)):[];
  if(spaceIntent?.operations&&qzoneRead?.state==='read'&&qzoneRead.count>0&&!families.includes('qzone'))families.push('qzone');
  if(admin&&families.length&&energyMode!=='fog'){
    messageStage(store,msg,'tools');
    log('QQ：进入工具流程，将按需追加请求');
    tools.chatFamilies=families.filter(x=>x!=='qq');
    tools.chatToolNames=operationToolNames(families,msg.text);
    if (publication) {
      tools.chatToolNames.delete('qzone_publish');
      tools.chatToolNames.delete('bili_publish_dynamic');
    }
    tools.deferVideoAnalysis=true;
    const packet=conversationPacket(agent,msg);
    const publicationsBefore=new Set(Object.keys(store.data.actions).filter(k=>k.startsWith('qzone:')||k.startsWith('bili-dynamic:')));
    const text=await agent.run(msg.session,'执行当前要求：'+msg.text+'\n仅使用本任务已开放的工具，资料已读取就复用；不为情绪和偏好单独调用工具。操作成功后仅给简短结果，不重复发送。',true,{remember:false,history:false,taskContext:packet.text+qzoneReadMaterial(qzoneRead),replySummary:true});
    validate();
    const confirmedPublication=Object.entries(store.data.actions).some(([k,a])=>(k.startsWith('qzone:')||k.startsWith('bili-dynamic:'))&&!publicationsBefore.has(k)&&a.state==='sent');
    const response=crossSendPromise(text)&&!tools.crossSendConfirmed?.some(r=>r.kind==='group')?'这轮还没有取得跨群发送回执，暂时不能说已经发出。':publication&&publicationPromise(text)&&!confirmedPublication?'这轮还没有取得发布成功回执。要提交发布，请明确说“发出去”。':text;
    if(response.trim()&&!tools.currentTextAttempted){await throttle.wait(msg.session);validate();await tools.call('qq_reply_current',{text:response});}
    log('QQ：工具流程已结束，以回执为准');return;
  }
  const reply=publication&&publicationPromise(result.reply||'')?'这轮还没有取得发布成功回执。要提交发布，请明确说“发出去”。':typeof result.reply==='string'?result.reply.trim():'';
  const image=energyMode!=='fog'&&typeof result.image==='string'?result.image:'';
  const voice=energyMode!=='fog'&&typeof result.voice==='string'?result.voice.trim():'';
  agent.reportDecision(msg.session,result.summary||((reply||image||voice)?'已生成当前会话表达':'选择安静'),'合并回复');
  if(!reply&&!image&&!voice){messageStage(store,msg,'silent');store.data.actions[key]={state:'silent',time:Date.now()};store.save();log('QQ：保持安静，原话已保存');return;}
  await throttle.wait(msg.session);validate();
  const sources = msg.sources || [msg];
  const singing = !!voice && result.sing === true && !msg.unreadReview && tools.singingAllowed?.();
  if (!voice && !image && energyMode !== 'fog' && reply && sources.every(mayIllustrate)) {
    const prompt = qqIllustrationPrompt(sources.at(-1).text || '', result.illustration);
    if (prompt && await tryQQIllustration(tools, {
      prompt, text: reply, quote: result.quote === true, mentionSender: result.mention === true, log,
    })) return;
  }
  if(image){try{await tools.call('qq_send_image',{kind:msg.kind,target:String(msg.target),imageId:image,quote:result.quote===true});}catch(error){log('QQ 图片未发送：'+error.message);}}
  if(voice){await tools.call('qq_send_voice',{kind:msg.kind,target:String(msg.target),text:voice,quote:result.quote===true,sing:!!singing});}
  else if(reply){await tools.call('qq_reply_current',{text:reply,quote:result.quote===true,mentionSender:result.mention===true});}
  log('QQ：本轮表达已处理');
}
