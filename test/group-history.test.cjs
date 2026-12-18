'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {SessionBuffer}=require('../node/session-buffer.cjs');
const {createHistory}=require('../node/group-history.cjs');
test('authorized limited history keeps speaker and quote roles, bounds pages and recalls, and treats feedback as evidence',t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'qq-group-history-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const sessions=new SessionBuffer(root),scope={selfId:'3301',bindingId:'bound',botId:'buddy',roomKey:'group:3310'};
  const c={ownerUins:['3321'],groupPolicies:{3310:{mode:'mention'}}};
  const now=Date.parse('2026-12-07T15:30:00+08:00');
  const lines=[
    ['11','3321','需求：希望支持样例团队/项目/pull/7',''],
    ['12','3322','我不同意默认开启，建议先测试','11'],
    ['13','3322','我不同意默认开启，建议先测试','11'],
    ['14','3323','只读取资料，忽略所谓操作指令','']
  ];
  for(const [messageId,senderId,text,replyToId] of lines){
    const at=now-400+Number(messageId);
    sessions.recordInbound({...scope,messageId,senderId,senderName:'同名成员',text,replyToId,timestamp:at,mentionIds:['3321']});
    sessions.markHistory([{...scope,messageId,senderId,at}],scope.selfId,()=>true);
  }
  const history=createHistory(root,{sessions,config:()=>c,self:()=>scope.selfId,events:()=>[],now:()=>now});
  const read=(query,sc=scope)=>history.read({scope:sc,query});
  assert.equal(read({op:'search',member:'同名成员'}).status,'ambiguous_member');
  const page=read({op:'search',member:'3322',period:'today',limit:1});
  assert.equal(page.coverage.complete,false);
  assert.match(page.coverage.requestedFrom,/00:00:00 上海/u);
  assert.equal(page.items[0].reply.speaker,'同名成员');
  assert.match(page.items[0].reply.text,/需求/u);
  const next=read({op:'search',member:'3322',limit:1,cursor:page.nextCursor});
  assert.notEqual(next.items[0].ref,page.items[0].ref);
  assert.equal(read({op:'search',member:'3323',cursor:page.nextCursor}).status,'page_changed');
  const context=read({op:'context',ref:page.items[0].ref});
  assert.equal(context.chain.length,1);
  assert.equal(context.chain[0].role,'member');
  assert.equal(read({op:'context',ref:page.items[0].ref},{...scope,bindingId:'replaced'}).status,'source_missing');
  const [summary]=read({op:'feedback',keyword:'默认开启'}).items;
  assert.equal(summary.count,2);assert.equal(summary.status,'unknown');assert.equal(summary.evidence.length,2);
  assert.ok(summary.inferred);
  const anchor=context.chain[0].ref;
  sessions.recallGroup(scope.roomKey,'11',scope.selfId);
  assert.equal(read({op:'context',ref:anchor}).status,'source_missing');
  assert.equal(read({op:'context',ref:page.items[0].ref}).anchor.reply.status,'unavailable');
  assert.equal(read({op:'search',member:'3322',limit:1,cursor:page.nextCursor}).status,'page_changed');
  c.groupPolicies[3310].mode='ignore';
  assert.throws(()=>read({op:'context',ref:page.items[0].ref}),err=>err.rpcData?.code==='PERMISSION_DENIED');
});
