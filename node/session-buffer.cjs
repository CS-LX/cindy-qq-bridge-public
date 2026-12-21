const fs = require('node:fs');
const path = require('node:path');
const {randomUUID} = require('node:crypto');
const {incomplete} = require('../lib/inbound.cjs');

const RPC_BYTES = 470 * 1024;
const PAGE_BYTES = 200 * 1024;
const CLIP_MESSAGE = 8000;
const FORWARD_LABEL = '[合并转发]';
const jsonBytes = value => Buffer.byteLength(JSON.stringify(value));
const clip = (value, size) => typeof value === 'string' ? value.slice(0, size).toWellFormed() : '';

function inboundText(event) {
  if (incomplete(event)) return '';
  const rawText = typeof event?.text === 'string' ? event.text : '';
  const forward = typeof event?.forwardText === 'string' ? event.forwardText.trim() : '';
  if (!forward) return clip(rawText || (event?.poke ? '[戳一戳]' : ''), CLIP_MESSAGE);
  const trimmed = rawText.trim();
  const block = forward.startsWith('[合并转发') ? forward : `${FORWARD_LABEL}\n${forward}`;
  if (trimmed && trimmed.includes(block)) return clip(trimmed, CLIP_MESSAGE);
  const cleaned = trimmed
    .replaceAll(FORWARD_LABEL, ' ')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n[ \t]+/g, '\n')
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  return clip(cleaned ? `${cleaned}\n${block}` : block, CLIP_MESSAGE);
}
const qqId = value => (typeof value === 'string' || Number.isSafeInteger(value)) && /^\d{1,16}$/.test(String(value)) &&
  Number(value) > 0 ? String(value) : '';
const messageId = value => /^-?\d{1,16}$/.test(String(value)) && Number.isSafeInteger(Number(value)) ? String(value) : '';
const limitOf = (value, fallback, max) => Number.isFinite(value) ? Math.max(0, Math.min(max, Math.trunc(value))) : fallback;
const record = value => value && typeof value === 'object' && !Array.isArray(value);

function invalid(message) {
  return Object.assign(new Error(message), {rpcCode: -32602, definite: true});
}

function readText(file) {
  try { return fs.readFileSync(file, 'utf8'); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
}

function readJson(file, fallback) {
  const contents = readText(file);
  return contents === undefined ? fallback : JSON.parse(contents);
}

function atomicWrite(file, data, {exclusive = false, durable = false} = {}) {
  fs.mkdirSync(path.dirname(file), {recursive: true});
  const temporary = `${file}.${randomUUID()}.tmp`;
  try {
    fs.writeFileSync(temporary, data, {flag: 'wx', mode: 0o600, flush:durable});
    if (exclusive) fs.linkSync(temporary, file);
    else fs.renameSync(temporary, file);
  } finally {
    fs.rmSync(temporary, {force: true});
  }
}

function roomOf(roomKey) {
  if (typeof roomKey !== 'string' || roomKey.length > 400) throw invalid('会话编号无效。');
  // v2 room keys can remain in imported Cindy room mappings.
  const suffix = roomKey.split('|').at(-1);
  const [prefix, id, extra] = suffix.split(':');
  if (extra === undefined && (prefix === 'private' || prefix === 'group') && qqId(id)) {
    return {roomKey, roomType: prefix, id};
  }
  if (suffix !== roomKey && qqId(suffix)) return {roomKey, roomType: 'group', id: suffix};
  throw invalid('会话编号应为 group:<QQ 群号> 或 private:<QQ 号>。');
}

function takeRows(rows, limit, budget = PAGE_BYTES) {
  const result = [];
  let bytes = 2;
  for (const row of rows) {
    const size = jsonBytes(row) + 1;
    if (result.length >= limit || bytes + size > budget) break;
    result.push(row);
    bytes += size;
  }
  return result;
}

function safeHistoryFile(file) {
  if (file && (/\.docx\s*$/iu.test(file.name ?? '') || file.previewKind === 'docx-text' ||
    /^\.?docx$/iu.test(file.ext ?? '') || /^application\/vnd\.openxmlformats-officedocument\.wordprocessingml\.document(?:\s*;|$)/iu.test(file.mimeType ?? file.mime ?? file.contentType ?? ''))) {
    return {name: clip(file.name, 160), size: Number.isSafeInteger(file.size) ? file.size : null,
      textPreview: '', previewKind: 'unavailable', previewReason: 'docx_metadata_only'};
  }
  if (!file || !(/\.pdf\s*$/iu.test(file.name ?? '') || /^pdf-/iu.test(file.previewKind ?? '') ||
    /^\.?pdf$/iu.test(file.ext ?? '') || /^application\/pdf(?:\s*;|$)/iu.test(file.mimeType ?? file.mime ?? file.contentType ?? ''))) return file;
  const pdfVersion = /^\d\.\d$/u.test(file.pdfVersion ?? '') ? file.pdfVersion : '';
  return {name: clip(file.name, 160), size: Number.isSafeInteger(file.size) ? file.size : null,
    textPreview: '', previewKind: pdfVersion ? 'pdf-info' : 'unavailable', previewReason: 'pdf_metadata_only',
    ...(pdfVersion ? {pdfVersion} : {})};
}

// Old inbox rows lacked a flag. At the old limit the retained text might
// be just a prefix, including one missing UTF-16 code unit at its end.
function incompleteHistory(row) {
  return row?.direction !== 'out' && (row?.textTruncated || row?.missingPrior) ||
    row?.direction === 'in' && row.textComplete !== true && row.text?.length >= 3999;
}

function historyMessage(row) {
  if (!row) return row;
  if (incompleteHistory(row)) {
    const {id, roomKey, direction, selfId, senderId, senderName, timestamp, simulated} = row;
    return {id, roomKey, direction, selfId, senderId, senderName, timestamp, simulated, text:'', textTruncated:true};
  }
  const files = Array.isArray(row.files) && row.files.map(safeHistoryFile);
  const quote = record(row.quote) && historyMessage(row.quote);
  return {...row, ...(files ? {files} : {}), ...(quote ? {quote} : {})};
}

function compactMedia({files, videos}) {
  const compactFiles = Array.isArray(files) ? files.slice(0, 6).map(file => {
    const safe = safeHistoryFile(file);
    if (safe !== file) return safe;
    const name = clip(file?.name, 160);
    return {name, size: Number.isSafeInteger(file?.size) ? file.size : null,
      textPreview: clip(file?.textPreview, 800),
      ...(['zip-list', 'unavailable'].includes(file?.previewKind) ? {previewKind: file.previewKind} : {})};
  }) : [];
  const compactVideos = Array.isArray(videos) ? videos.slice(0, 4).map(video => ({name: clip(video?.name, 160),
    ...(/^[a-f0-9]{24}\.png$/.test(video?.frameImage) ? {frameImage: video.frameImage} : {}),
    ...(['contact-sheet', 'first-frame'].includes(video?.frameKind) ? {frameKind: video.frameKind} : {})})) : [];
  return {...(compactFiles.length ? {files: compactFiles} : {}), ...(compactVideos.length ? {videos: compactVideos} : {})};
}

class SessionBuffer {
  constructor(dataDir, {onEvict = () => {},persistTraces=true} = {}) {
    this.file = path.join(dataDir, 'sessions.json');
    this.traceFile = path.join(dataDir, 'traces.jsonl');
    this.metaFile = path.join(dataDir, 'runtime-meta.json');
    this.rooms = new Map(Object.entries(readJson(this.file, {rooms: {}}).rooms));
    this.traces = (readText(this.traceFile) || '').split('\n').filter(Boolean).slice(-1000).map(line => JSON.parse(line));
    this.meta = readJson(this.metaFile, {rooms: {}}).rooms;
    this.contextLimit = 30;
    this.onEvict = onEvict;
    this.persistTraces=persistTraces;
  }

  saveRooms(rooms) {
    atomicWrite(this.file, JSON.stringify({rooms: Object.fromEntries(rooms)}));
    this.rooms = rooms;
  }

  setLimit(limit) {
    const rooms = new Map(this.rooms);
    const evicted = [];
    for (const [key, room] of rooms) {
      if (room.messages.length <= limit) continue;
      rooms.set(key, {...room, messages: room.messages.slice(-limit)});
      evicted.push(...room.messages.slice(0, -limit));
    }
    if (evicted.length) {
      this.saveRooms(rooms);
      for (const row of evicted) this.onEvict(row);
    }
    this.contextLimit = limit;
  }

  remember(roomKey, name, message) {
    const descriptor = roomOf(roomKey);
    const previous = this.rooms.get(roomKey);
    const roomName = clip(name, 100) || previous?.name || descriptor.id;
    if (!message && previous?.name === roomName) return;
    const rooms = new Map(this.rooms);
    const messages = previous?.messages || [];
    const inbound = message?.direction === 'in' ? 1 : 0;
    rooms.set(roomKey, {...descriptor, name: roomName,
      unreadCount: (previous?.unreadCount || 0) + inbound,
      messages: message ? [...messages, message].slice(-this.contextLimit) : messages});
    this.saveRooms(rooms);
    if (message) {
      const count = Math.max(0, messages.length + 1 - this.contextLimit);
      for (const row of messages.slice(0, count)) this.onEvict(row);
    }
  }

  markHistory(sources,account,allowed) {
    const rooms=new Map(this.rooms);
    let changed=false;
    for(const source of sources.slice(0,32)){
      const {roomKey,selfId,bindingId,botId,messageId,senderId,at}=source;
      if(selfId!==account||!allowed(roomKey)||![bindingId,botId].every(s=>typeof s==='string'&&s.length&&s.length<=160))continue;
      const room=rooms.get(roomKey);
      const index=room?.messages.findIndex(row=>row.id===messageId&&row.direction==='in'&&!row.simulated&&
        row.selfId===selfId&&row.senderId===senderId&&row.timestamp===at);
      if(!(index>=0))continue;
      const row=room.messages[index];
      if(row.historyBinding)continue;
      const messages=room.messages.slice();
      messages[index]={...row,historyBinding:{bindingId,botId}};
      rooms.set(roomKey,{...room,messages});changed=true;
    }
    if(changed)this.saveRooms(rooms);
  }
  recallGroup(roomKey,id,selfId) {
    const room=this.rooms.get(roomKey);
    if(!room||!room.messages.some(row=>row.id===id&&row.direction==='in'&&row.selfId===selfId||row.id===id&&row.direction==='out'&&row.senderId===selfId))return;
    const messages=room.messages.filter(row=>!(row.id===id&&(row.direction==='in'?row.selfId:row.senderId)===selfId))
      .map(row=>row.replyToId===id&&(row.direction==='in'?row.selfId:row.senderId)===selfId?{...row,quote:undefined}:row);
    this.saveRooms(new Map(this.rooms).set(roomKey,{...room,messages}));
  }

  recordInbound(event) {
    const {roomKey, senderId, senderName, isOwner, images, links, reactions, quote, replyToId, simulated, timestamp} = event;
    const message = {id: event.messageId || event.eventId, roomKey, direction: 'in', ...(qqId(event.selfId)?{selfId:qqId(event.selfId)}:{}), senderId, senderName, isOwner,
      text: inboundText(event), timestamp, textComplete:!incomplete(event),
      ...(event.textTruncated || event.text?.length>4000 ? {textTruncated:true} : {}),
      ...(event.missingPrior ? {missingPrior:true} : {}),
      images: Array.isArray(images) ? images.slice(0, 8) : [], ...compactMedia(event),
      ...(quote?.textTruncated ? {quote:{textTruncated:true}} : quote ? {quote: {senderName: clip(quote.senderName, 100), ...(qqId(quote.senderId) ? {senderId: qqId(quote.senderId)} : {}), text: clip(quote.text, 1000),
        images: Array.isArray(quote.images) ? quote.images.slice(0, 8) : [], ...compactMedia(quote)}} : {}),
      ...(replyToId ? {replyToId} : {}),
      ...(event.at===true&&!simulated?{at:true}:{}),
      ...(!simulated&&['at','reply'].includes(event.qqTrigger)?{qqTrigger:event.qqTrigger}:{}),
      ...(!simulated&&event.qqTrigger==='reply'&&event.replyToSelf===true?{replyToSelf:true}:{}),
      ...(event.mentionIds?.length?{mentionIds:event.mentionIds.filter(qqId).slice(0,8)}:{}),
      ...(event.memberLabels?.role?{memberRole:event.memberLabels.role}:{}),
      ...(event.hasAttachment===true?{hasAttachment:true}:{}),
      ...(links?.length ? {links: links.slice(0, 3)} : {}), ...(reactions?.length ? {reactions: reactions.slice(0, 100)} : {}),
      ...(simulated ? {simulated: true} : {})};
    const stored = incomplete(event) ? historyMessage(message) : message;
    this.remember(roomKey, event.groupName || (event.roomType === 'private' ? senderName : ''), stored);
    return stored;
  }

  recordOutbound({roomKey, text, messageId: id, media, simulated}, sender) {
    const previous = id && this.rooms.get(roomKey)?.messages.findLast(row => row.direction === 'out' && row.id === id);
    if (previous) return historyMessage(previous);
    const message = {id: clip(id, 100) || randomUUID(), roomKey, direction: 'out', ...sender,
      text: clip(text, CLIP_MESSAGE), timestamp: Date.now(), ...(simulated === true ? {simulated: true} : {})};
    if (record(media)) {
      if (Array.isArray(media.images)) message.images = media.images.map(image => clip(image, 2100)).filter(Boolean).slice(0, 4);
      if (record(media.sticker) && typeof media.sticker.id === 'string') {
        message.sticker = {id: clip(media.sticker.id, 100), caption: clip(media.sticker.caption, 400)};
      }
      if (messageId(media.replyToId)) message.replyToId = messageId(media.replyToId);
    }
    this.remember(roomKey, '', message);
    return message;
  }

  quote(roomKey, id, selfId) {
    if (!qqId(selfId)) return;
    return historyMessage(this.rooms.get(roomKey)?.messages.findLast(row => row.roomKey === roomKey && row.id === id && !row.simulated &&
      (row.direction === 'in' && row.selfId === selfId || row.direction === 'out' && row.senderId === selfId)));
  }

  reactionTarget(id, roomKey, simulated) {
    const keys = roomKey ? [roomKey] : this.rooms.keys();
    let target;
    for (const key of keys) {
      const room = this.rooms.get(key);
      const index = room?.messages.findLastIndex(row => row.id === id && (simulated || !row.simulated)) ?? -1;
      if (index < 0) continue;
      if (target) throw invalid('消息编号关联多个会话，请指定会话。');
      target = {roomKey: key, index};
    }
    return target;
  }

  recordReaction(roomKey, id, {emojiId, timestamp}, set, simulated) {
    const target = this.reactionTarget(id, roomKey, simulated);
    if (!target) return;
    const rooms = new Map(this.rooms), room = rooms.get(roomKey);
    const messages = room.messages.slice(), message = messages[target.index];
    const reactions = (message.reactions || []).filter(row => !(row.bySelf && row.emojiId === emojiId));
    if (set) reactions.push({emojiId, bySelf: true, timestamp});
    messages[target.index] = {...message, reactions: reactions.slice(-100)};
    rooms.set(roomKey, {...room, messages});
    this.saveRooms(rooms);
  }

  summaries(config, knownGroups) {
    const roomDescriptions = new Map(this.rooms);
    for (const id of new Set([...knownGroups.keys(), ...Object.keys(config.groupPolicies)])) {
      const roomKey = `group:${id}`;
      if (!roomDescriptions.has(roomKey)) roomDescriptions.set(roomKey, {...roomOf(roomKey), messages: []});
    }
    for (const id of config.ownerUins) {
      const roomKey = `private:${id}`;
      if (!roomDescriptions.has(roomKey)) roomDescriptions.set(roomKey, {...roomOf(roomKey), messages: []});
    }
    const summaries = Array.from(roomDescriptions.values(), room => {
      const {roomKey, roomType, id, name, messages, unreadCount = 0} = room;
      const group = roomType === 'group';
      const policy = group ? config.groupPolicies[id] : undefined;
      const last = messages.at(-1);
      return {roomKey, roomType, id, name: clip(policy?.label, 100) || (group && knownGroups.get(id)) || name || id,
        policyMode: group ? policy?.mode || 'ignore' : 'mention', bufferedCount: messages.length,
        lastMessageAt: last?.timestamp ?? null, lastPreview: incompleteHistory(last) ? '' : clip(last?.text, 140), unreadCount,
        mappedTaskId: this.meta[roomKey]?.taskId || null};
    });
    return summaries.sort((a, b) => (b.lastMessageAt || 0) - (a.lastMessageAt || 0));
  }

  replyHistory(roomKey,selfId,excludeId){
    roomOf(roomKey);
    const entries=this.rooms.get(roomKey)?.messages||[];
    const limit=entries.findLastIndex(row=>row.id===excludeId&&row.selfId===selfId);
    if(limit<0) return {roomKey,messages:[]};
    const rows=entries.slice(0,limit).filter(row=>!row.simulated&&!incompleteHistory(row)&&row.id!==excludeId&&
      (row.selfId===selfId||row.direction==='out'&&row.senderId===selfId));
    return {roomKey,messages:takeRows(rows.slice().reverse().map(historyMessage),100).reverse()};
  }

  messages(roomKey, limit) {
    roomOf(roomKey);
    const room = this.rooms.get(roomKey);
    const rows = (room?.messages || []).map(historyMessage).reverse();
    if (room?.unreadCount) {
      const rooms = new Map(this.rooms);
      rooms.set(roomKey, {...room, unreadCount: 0});
      this.saveRooms(rooms);
    }
    return {roomKey, messages: takeRows(rows, limitOf(limit, this.contextLimit, 100)).reverse(),
      traces: this.listTraces({roomKey, limit})};
  }

  clear(roomKey) {
    roomOf(roomKey);
    const room = this.rooms.get(roomKey);
    if (!room?.messages.length) return;
    const rooms = new Map(this.rooms);
    rooms.set(roomKey, {...room, messages: [], unreadCount: 0});
    this.saveRooms(rooms);
  }

  appendTrace(input) {
    if (input.roomKey !== 'runtime') roomOf(input.roomKey);
    if (!['inbound', 'judge', 'route', 'tool', 'approval', 'outbound', 'life', 'error'].includes(input.kind)) {
      throw invalid('跟踪记录类型无效。');
    }
    const trace = {id: clip(input.id, 100) || randomUUID(), timestamp: Number.isFinite(input.timestamp) ? input.timestamp : Date.now(),
      roomKey: input.roomKey, kind: input.kind, stage: clip(input.stage, 100), summary: clip(input.summary, 1000)};
    for (const key of ['decision', 'reason', 'model']) if (typeof input[key] === 'string') trace[key] = clip(input[key], 1000);
    if (Number.isFinite(input.latencyMs)) trace.latencyMs = input.latencyMs;
    if (input.simulated === true) trace.simulated = true;
    if (record(input.meta) && jsonBytes(input.meta) <= 4096) trace.meta = input.meta;
    const next = [...this.traces, trace].slice(-1000);
    if(this.persistTraces)atomicWrite(this.traceFile, next.map(row => JSON.stringify(row)).join('\n') + '\n');
    this.traces = next;
    return trace;
  }

  listTraces({roomKey, kind, limit, source, problem}) {
    const category=row=>{
      const detail=[row.decision,row.reason,row.meta?.code].join(' ');
      if(/TIMEOUT|超时/iu.test(detail))return 'timeout';
      if(/IM_(?:BINDING|RUN|SESSION|OUTPUT|OWNER|SCOPE)/u.test(detail))return 'session';
      if(row.stage==='sticker_vlm'&&(row.kind==='error'||row.decision==='error'))return 'media';
      if(row.kind==='error'||row.decision==='error'||row.decision==='invalid')return 'error';
      return 'none';
    };
    const rows = this.traces.filter(row => (!roomKey || roomKey === row.roomKey) && (!kind || kind === row.kind) &&
      (!source || (source==='runtime'?row.roomKey==='runtime':row.roomKey.startsWith(source+':'))) &&
      (!problem || (problem==='all_errors'?category(row)!=='none':category(row)===problem))).reverse();
    return takeRows(rows, limitOf(limit, 50, 1000));
  }

  saveMeta(rooms) {
    if (!record(rooms) || Object.values(rooms).some(room => !record(room))) throw invalid('会话映射无效。');
    for (const key of Object.keys(rooms)) roomOf(key);
    if (jsonBytes({rooms}) > RPC_BYTES - 2048) throw invalid('会话映射超过 RPC 大小限制。');
    atomicWrite(this.metaFile, JSON.stringify({rooms}));
    this.meta = rooms;
  }
}

module.exports = {SessionBuffer, RPC_BYTES, PAGE_BYTES, atomicWrite, readJson, jsonBytes, clip, inboundText, qqId, messageId,
  invalid, limitOf, record, roomOf, takeRows, incompleteHistory};
