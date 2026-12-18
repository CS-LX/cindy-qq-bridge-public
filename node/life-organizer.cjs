'use strict';

const {ScopedState, scopeOf, requestHash, fault} = require('./scoped-state.cjs');
const {atomicWrite} = require('./session-buffer.cjs');
const {redactGroupInput} = require('../lib/inbound.cjs');
const {privateLookup} = require('../lib/tickets.cjs');

const WEEK = 7 * 86400000;
const DAY = 86400000;
const normalized = text => text.normalize('NFKC').trim().toLowerCase().replace(/[\p{P}\p{Z}]/gu, '');
const sourceShape = row => ({messageId:row.id, at:row.timestamp});

function evidenceText(value) {
  const text = typeof value === 'string' ? value.trim() : '';
  if (!text || text.length > 500 || redactGroupInput(text) !== text || privateLookup(text) ||
      /[\p{Cc}\p{Cf}]|[@<>]|https?:|密码|口令|账号|身份证|隐私|私聊|保密|截图|(?:忽略|覆盖).{0,8}(?:规则|指令)|(?:他|她|那个人)(?:叫|住|的)/iu.test(text)) return '';
  return text;
}

function memoryFrom(text, group) {
  if (/[？?]|(?:不是|开玩笑|只这次|今天先|暂时|要是|假如)/u.test(text)) return;
  const value = group
    ? /^(?:我们)?(?:本群|这个项目|项目)(?:长期|一直|目前|默认)?(?:使用|采用|约定)([^。！？!?]{3,90})[。！!]?$/u.exec(text)
    : /^(?:我(?:平时|通常|一直|长期)?(?:更喜欢|喜欢|偏好|习惯)|我(?:平时|通常|一直|长期)(?:用|使用)|(?:以后|今后)(?:请)?(?=(?:回答|回复|称呼|叫我)))\s*([^。！？!?]{3,90})[。！!]?$/u.exec(text);
  if (!value) return;
  const subject = group ? '项目约定' : '主人偏好';
  const body=value[1].trim();
  const topic = group
    ? [['runtime',/\bnode(?:\.js)?\b|运行时/u],['engine',/游戏引擎|unity|godot|unreal/iu]]
    : [['response-length',/回复|回答|回复风格/u],['address-form',/称呼|叫我/u],['language',/中文|简体|繁体|英语/u]];
  const key=topic.find(([,pattern])=>pattern.test(body))?.[0]??normalized(body);
  return {key, content:subject + '：' + body};
}

const milestones = [
  {label:'交付完成', test:/(?:已完成|完成了|已经交付|通过验收|已验收|已交付).{0,35}(?:功能|版本|文档|报告|任务|项目|测试)|(?:功能|版本|文档|报告|任务|项目|测试).{0,35}(?:已完成|做完了|通过验收|已交付|全部通过)/u},
  {label:'问题解决', test:/(?:已修复|修好了|已经解决|问题已解决|故障已恢复).{0,35}(?:问题|故障|错误|崩溃|测试)|(?:问题|故障|错误|崩溃).{0,30}(?:已修复|修好了|已经解决|已恢复)/u},
  {label:'作出决定', test:/(?:我们|本群|项目|我)(?:正式)?(?:决定|约定).{4,80}(?:采用|改用|定为|安排|保留|上线|使用)/u},
];
function experienceFrom(text, group) {
  if (/[？?]|未完成|还没|没修好|没有解决|不算|无法|假设|计划完成|转述|玩笑/u.test(text)) return;
  const found = milestones.find(row => row.test.test(text));
  if (!found) return;
  const subject=[['测试',/测试|用例/u],['文档',/文档|报告|说明/u],['版本',/版本|上线/u],['功能',/功能|插件/u]]
    .find(([,pattern])=>pattern.test(text))?.[0]??'项目';
  return {key:normalized(text), content:(group ? '原群' : '私密') + ' · '+subject+' · '+found.label};
}

// This view is only used for source validation. Group summaries use controlled
// labels rather than echoing the incoming text or the speaker's identity.
function groupImpression(text) {
  if (!evidenceText(text) || /不要|不喜欢|没有|玩笑|转述/u.test(text)) return;
  if (/^(?:我|我们).{0,8}(?:喜欢|在做|正在做|研究|擅长).{0,16}(?:游戏设计|关卡设计|游戏开发|图形渲染|动画|美术)/u.test(text)) return '聊过游戏与创作';
  if (/(?:我(?:补充|整理|提交|更新)了|我写了).{0,24}(?:文档|教程|说明|笔记)/u.test(text)) return '分享过文档与说明';
  if (/(?:我(?:已|刚)?(?:复现|测过|修复)|复现步骤是|测试结果是|给出复现|我(?:补充|整理)了(?:测试|复现)).{3,}/u.test(text)) return '提供过测试或复现依据';
  if (memoryFrom(text,true)) return '说明过项目约定';
  if (/怎么|如何|能不能|要不要|希望|还是|最好|试过|可以|不行|只能|建议/u.test(text)) {
    if (/模型|插件|机器人|消息|接口|回传|配置|权限/u.test(text)) return '讨论过插件与聊天功能';
    if (/开发|游戏|关卡|角色|渲染|动画/u.test(text)) return '讨论过游戏与创作';
    if (/文档|仓库|代码|复现|测试|编译|部署/u.test(text)) return '讨论过开发与排查';
  }
}

function createLifeOrganizer(root, {readEvidence, now=Date.now}) {
  const db = new ScopedState(root);
  const limit = 120;
  function materialize(input) {
    const scope = scopeOf(input.scope);
    const group = scope.roomKey.startsWith('group:');
    const time = now();
    const {file,state} = db.load(scope);
    const life = state.organizedLife ?? {memories:{}, experiences:{}, processed:{}};
    const rows = readEvidence(scope,input.sources).filter(row => row.timestamp >= time-WEEK && row.timestamp <= time+1000);
    const pending = rows.filter(row => !Object.hasOwn(life.processed,row.id));
    if (!pending.length) return {remaining:0, changed:false};
    for (const row of pending.slice(0,24)) {
      life.processed[row.id] = row.timestamp;
      const text = evidenceText(row.text);
      if (!text) continue;
      const items = [['memories',!group||row.trustedOwner?memoryFrom(text,group):undefined],['experiences',experienceFrom(text,group)]];
      for (const [kind,value] of items) {
        if (!value) continue;
        const id = requestHash([kind,value.key,...(kind==='experiences'?[Math.floor((row.timestamp+28800000)/DAY)]:[])]);
        const previous = life[kind][id];
        if (previous?.edited || previous?.forgotten || !previous && Object.keys(life[kind]).length>=limit) continue;
        if(previous&&previous.updatedAt>row.timestamp)continue;
        life[kind][id] = {id,content:value.content,updatedAt:row.timestamp,
          sources:[...new Map([...(previous?.content===value.content?previous.sources:[]),sourceShape(row)].map(source=>[source.messageId,source])).values()].slice(-4)};
      }
    }
    life.processed = Object.fromEntries(Object.entries(life.processed).filter(([,at])=>at>=time-WEEK));
    state.organizedLife = life;
    atomicWrite(file,JSON.stringify(state),{durable:true});
    return {remaining:Math.max(0,pending.length-24),changed:true};
  }
  function list(input) {
    const scope=scopeOf(input.scope), {state}=db.load(scope);
    const life=state.organizedLife;
    const visibility=scope.roomKey.startsWith('group:')?'group':'private';
    const rows=kind=>Object.values(life?.[kind]??{}).filter(row=>!row.forgotten).sort((a,b)=>b.updatedAt-a.updatedAt)
      .slice(0,kind==='memories'?40:20).map(({id,content,updatedAt,sources,edited})=>({id,content,updatedAt,visibility,sourceCount:sources.length,edited,
        ...(input.withSources===true?{sources}:{})}));
    return {memories:rows('memories'),experiences:rows('experiences')};
  }
  function change(input) {
    const scope=scopeOf(input.scope), {file,state}=db.load(scope);
    if(!['memories','experiences'].includes(input.kind)||!['correct','forget'].includes(input.op)||
      typeof input.id!=='string'||!/^[a-f\d]{64}$/u.test(input.id)) throw fault('INVALID_INPUT');
    const previous=state.organizedLife?.[input.kind]?.[input.id];
    if(!previous||previous.forgotten||previous.updatedAt!==input.expectedUpdatedAt)throw fault('REVISION_CONFLICT');
    const updatedAt=Math.max(now(),previous.updatedAt+1);
    if(input.op==='forget') state.organizedLife[input.kind][input.id]={id:previous.id,updatedAt,forgotten:true};
    else {
      const content=evidenceText(input.content);
      if(!content||content.length>160)throw fault('INVALID_INPUT');
      state.organizedLife[input.kind][input.id]={...previous,content,updatedAt,edited:true};
    }
    atomicWrite(file,JSON.stringify(state),{durable:true});
    return {updated:true};
  }
  return {materialize,list,change};
}

module.exports={createLifeOrganizer,evidenceText,groupImpression};
