const path = require('node:path');
const {randomBytes} = require('node:crypto');
const {atomicWrite, readJson, clip, qqId, roomOf, invalid, jsonBytes} = require('./session-buffer.cjs');

const CAPACITY = 100;
const TTL = 30 * 60_000;
const resolvers = new Set(['ui', 'dm']);

class ApprovalQueue {
  constructor(dataDir, onChange, now = Date.now) {
    this.file = path.join(dataDir, 'approvals.json');
    this.items = readJson(this.file, {items: []}).items;
    this.onChange = onChange;
    this.now = now;
  }

  save(items) {
    atomicWrite(this.file, JSON.stringify({items}));
    this.items = items;
    this.onChange();
  }

  expire() {
    const now = this.now();
    if (this.items.some(item => item.status === 'pending' && item.expiresAt <= now)) {
      this.save(this.items.map(item => item.status === 'pending' && item.expiresAt <= now
        ? {...item, status: 'expired', resolvedAt: now} : item));
    }
  }

  list(status = 'pending') {
    if (!['pending', 'all'].includes(status)) throw invalid('审批列表状态无效。');
    this.expire();
    return this.items.filter(item => status === 'all' || item.status === 'pending');
  }

  create(input) {
    const room = roomOf(input.roomKey);
    const requesterId = qqId(input.requesterId);
    const summary = clip(input.summary, 512).trim();
    if (!requesterId || !summary || (input.groupId !== undefined &&
        (room.roomType !== 'group' || qqId(input.groupId) !== room.id))) throw invalid('审批请求无效。');
    this.expire();
    const items = this.items.slice();
    if (items.length >= CAPACITY) {
      const discard = items.findLastIndex(item => item.status !== 'pending');
      if (discard < 0) throw invalid('审批队列已满，请先处理待审批请求。');
      items.splice(discard, 1);
    }
    let id;
    do { id = randomBytes(3).toString('hex').toUpperCase(); }
    while (items.some(item => item.id === id));
    const now = this.now();
    const item = {id, roomKey: input.roomKey, requesterId, requesterName: clip(input.requesterName, 100) || requesterId,
      summary, originalText: clip(input.originalText, 1500), status: 'pending', createdAt: now, expiresAt: now + TTL};
    if (room.roomType === 'group') item.groupId = room.id;
    if (input.groupName) item.groupName = clip(input.groupName, 100);
    if (input.reason) item.reason = clip(input.reason, 512);
    if (input.simulated === true) item.simulated = true;
    if (input.payload !== undefined) item.payload = input.payload;
    if (jsonBytes([item, ...items]) > 460 * 1024) throw invalid('审批记录超过 RPC 大小限制。');
    this.save([item, ...items]);
    return item;
  }

  resolve({id, decision, resolvedBy, note, executionTaskId}) {
    if (!resolvers.has(resolvedBy) || !['approved', 'rejected'].includes(decision)) throw invalid('审批处理参数无效。');
    this.expire();
    const index = this.items.findIndex(item => item.id === id);
    const previous = this.items[index];
    if (!previous || previous.status !== 'pending') throw invalid('该条审批已处理、已过期或不存在。');
    const item = {...previous, status: decision, resolvedBy, resolvedAt: this.now()};
    if (note) item.note = clip(note, 512);
    if (decision === 'approved' && executionTaskId) item.executionTaskId = clip(executionTaskId, 200);
    const next = this.items.with(index, item);
    this.save(next);
    return item;
  }

  rejectAll(resolvedBy) {
    if (!resolvers.has(resolvedBy)) throw invalid('审批处理来源无效。');
    this.expire();
    const resolvedAt = this.now();
    let count = 0;
    const next = this.items.map(item => {
      if (item.status !== 'pending') return item;
      count++;
      return {...item, status: 'rejected', resolvedAt, resolvedBy};
    });
    if (count) this.save(next);
    return count;
  }
}

module.exports = {ApprovalQueue};
