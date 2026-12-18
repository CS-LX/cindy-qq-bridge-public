'use strict';

const assert = require('node:assert/strict');
const {test} = require('node:test');
const {createIntegration} = require('../lib/companion-host.cjs');

const taskId='owned-work',runId='work-run',outputMessageId='final-message';
const acceptedAt=1797470000000,completedAt=acceptedAt+60000;
const run={taskId,runId,status:'completed',outputMessageId,acceptedAt,completedAt,
  inputMessageId:'plugin-task:'+runId,execution:{instanceId:'instance',generation:3}};
const result=(overrides={})=>({id:outputMessageId,role:'assistant',content:'本轮的最终结论',
  createdAt:acceptedAt+30000,...overrides});
const invalid={code:'INVALID_HOST_RECEIPT'};
const ids=[taskId,runId];

function setup(pages=[], options={}){
  const calls={read:[],run:[],cancel:[]};
  let current=structuredClone(options.run??run);
  const setRun=next=>{current=structuredClone(next);};
  const tasks={
    create:async()=>({task:{taskId,revision:1}}),
    send:async()=>({accepted:true,run:{taskId,runId}}),
    getRun:async request=>{
      calls.run.push(request);
      assert.deepEqual(request,{runId});
      const value=options.getRun ? await options.getRun(calls.run.length,current) : current;
      return {run:structuredClone(value)};
    },
    readMessages:async request=>{
      assert.deepEqual(Object.keys(request).sort(),
        request.after===undefined?['limit','taskId']:['after','limit','taskId']);
      assert.equal(request.taskId,taskId);
      assert.equal(request.limit,100);
      const index=calls.read.push(request)-1;
      return typeof pages==='function' ? pages(request,index,setRun) : pages[index];
    },
    cancel:async request=>{
      assert.deepEqual(request,{runId});
      calls.cancel.push(request);
      setRun({...current,status:options.cancelStatus??'cancelled'});
    },
  };
  const {harness,capabilities}=createIntegration({tasks,guard:async()=>{}});
  return {harness,capabilities,calls,setRun};
}

test('the harness capability requires matching completed output, beyond an accepted submission',async()=>{
  let valid=false;
  const {harness,capabilities,setRun}=setup(()=>({items:[result({id:valid?outputMessageId:'wrong-message'})]}),
    {run:{...run,status:'running'}});
  assert.equal(capabilities().harness.state,'pending_real_host');
  await harness.submit({id:'preview-work',kind:'work',brief:'本地样例'}, {});
  assert.equal((await harness.inspect(...ids)).status,'running');
  assert.equal(capabilities().harness.state,'pending_real_host');
  setRun(run);
  await assert.rejects(harness.inspect(...ids),invalid);
  assert.equal(capabilities().harness.state,'pending_real_host');
  valid=true;
  assert.equal((await harness.inspect(...ids)).verified,true);
  assert.equal(capabilities().harness.state,'supported');
});

test('owned work looks up an exact output ID on the ordinary history homepage',async()=>{
  const {harness,calls}=setup([{items:[result({id:'previous',content:'上一轮资料',createdAt:acceptedAt-1}),
    result({createdAt:acceptedAt}),result({id:'later',content:'不能猜测下一轮',createdAt:completedAt+1})],nextCursor:null}]);
  assert.deepEqual(await harness.inspect(...ids),{hostTaskId:taskId,hostRunId:runId,status:'completed',
    verified:true,evidenceRefs:[outputMessageId],artifactIds:[],ownerResult:'本轮的最终结论'});
  assert.equal(calls.run.length,2);
  assert.deepEqual(calls.read,[{taskId,limit:100}]);
  assert.deepEqual(calls.cancel,[]);
});

test('Cindy ordinary history reaches page three, even when the run has no progress and uses content blocks',async()=>{
  const recent=Array.from({length:235},(_,i)=>({id:'row-'+i,role:i%2?'assistant':'user',
    content:'与当前运行最终结论无关',createdAt:acceptedAt-1000+i}));
  const cursor=(index)=>JSON.stringify({createdAt:recent[index].createdAt,id:recent[index].id,rowid:index+1});
  const final=result({createdAt:completedAt,content:[
    {type:'thinking',text:'不应读取的过程'},
    {type:'text',text:'完成结论'},
    {type:'tool_result',text:'不应读取的工具文本'},
    {type:'text',text:'验证依据'},
    {type:'text',text:{value:'无效块'}},
  ]});
  const {harness,calls}=setup((request,index)=>{
    assert.equal(request.after,[undefined,cursor(99),cursor(199)][index]);
    if(index<2)return {items:recent.slice(index*100,index*100+100),nextCursor:cursor(index*100+99)};
    return {items:[...recent.slice(200),final],nextCursor:null};
  });
  const verified=await harness.inspect(...ids);
  assert.equal(verified.ownerResult,'完成结论\n验证依据');
  assert.deepEqual(verified.evidenceRefs,[outputMessageId]);
  assert.equal(calls.read.length,3);
  assert.equal(calls.run.length,2);
});

test('existing wrapped history with legacy text stays compatible and owner output is bounded',async()=>{
  const {harness}=setup([{messages:[{messageId:outputMessageId,role:'assistant',text:'大'.repeat(5500)}]}],
    {run:{taskId,runId,status:'completed',outputMessageId}});
  const reply=await harness.inspect(...ids);
  assert.equal(reply.ownerResult,'大'.repeat(4000));
  assert.deepEqual(reply.evidenceRefs,[outputMessageId]);
});

test('wrong, missing, or ambiguous receipt fields cannot confirm an output',async t=>{
  for(const [name,pages,options] of [
    ['wrong initial task',[],{run:{...run,taskId:'another-task'}}],
    ['wrong initial run',[],{run:{...run,runId:'another-run'}}],
    ['missing output ID',[],{run:{...run,outputMessageId:''}}],
    ['history from another task',[{taskId:'another-task',items:[result()]}]],
    ['only wrong ID',[{items:[result({id:'another-output'})]}]],
    ['wrong role',[{items:[result({role:'user'}),result({id:'assistant-decoy'})]}]],
    ['contradictory IDs',[{items:[result({messageId:'other-legacy-ID'})]}]],
    ['wrong row task',[{items:[result({taskId:'another-task'})]}]],
    ['wrong row session',[{items:[result({sessionId:'another-task'})]}]],
    ['wrong row run',[{items:[result({runId:'another-run'})]}]],
    ['ambiguous match',[{items:[result(),result({content:'矛盾的重复记录'})]}]],
    ['output before acceptance',[{items:[result({createdAt:acceptedAt-1})]}]],
    ['output after completion',[{items:[result({createdAt:completedAt+1})]}]],
    ['missing window on official shape',[{items:[result({createdAt:undefined})]}],
      {run:{taskId,runId,status:'completed',outputMessageId}}],
    ['missing row timestamp on official shape',[{items:[result({createdAt:undefined})]}]],
    ['wrong type of timestamp',[{items:[result({createdAt:String(acceptedAt)})]}]],
    ['no visible output text',[{items:[result({content:[{type:'thinking',text:'不能作为回执'}]})]}]],
  ]){
    await t.test(name,async()=>{
      const {harness,calls}=setup(pages,options);
      await assert.rejects(harness.inspect(...ids),invalid);
      if(!pages.length)assert.equal(calls.read.length,0);
    });
  }
});

test('pages without forward progress cannot expose a later unverified match',async t=>{
  const page=(i,nextCursor)=>({items:[result({id:'history-'+i})],nextCursor});
  for(const [name,pages,num] of [
    ['empty final page',[{items:[],nextCursor:null}],1],
    ['empty page with cursor',[{items:[],nextCursor:'unused'}, {items:[result()]}],1],
    ['repeated cursor',[page(0,'a'),page(1,'a'),{items:[result()]}],2],
    ['cursor cycle',[page(0,'a'),page(1,'b'),page(2,'a'),{items:[result()]}],3],
    ['new cursors with identical rows',[page(0,'a'),page(0,'b'),{items:[result()]}],2],
    ['invalid cursor',[page(0,{next:'a'}),{items:[result()]}],1],
    ['cursor exceeds host request limit',[page(0,'a'.repeat(1025)),{items:[result()]}],1],
  ]){
    await t.test(name,async()=>{
      const {harness,calls}=setup(pages);
      await assert.rejects(harness.inspect(...ids),invalid);
      assert.equal(calls.read.length,num);
      assert.equal(calls.run.length,1);
    });
  }
  await t.test('page limit stops a growing history',async()=>{
    const {harness,calls}=setup((request,index)=>index>=32?{items:[result()]}:page(index,'cursor-'+index));
    await assert.rejects(harness.inspect(...ids),invalid);
    assert.equal(calls.read.length,32);
  });
});

test('a hung history lookup expires and does not continue on a late page',async t=>{
  t.mock.timers.enable({apis:['Date','setTimeout'],now:acceptedAt});
  let resolvePage;
  const {harness,calls}=setup(()=>new Promise(resolve=>{resolvePage=resolve;}));
  const read=harness.inspect(...ids);
  const rejected=assert.rejects(read,invalid);
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(calls.read.length,1);
  t.mock.timers.tick(4000);
  await rejected;
  resolvePage({items:[result({id:'late-unrelated'})],nextCursor:'next'});
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(calls.read.length,1);
  assert.equal(calls.run.length,1);
});

test('run changes and authorization loss during pagination invalidate the read',async t=>{
  for(const [name,after,error] of [
    ['status changed',{...run,status:'cancelled'}],
    ['task changed',{...run,taskId:'another-task'}],
    ['run changed',{...run,runId:'another-run'}],
    ['output changed',{...run,outputMessageId:'new-output'}],
    ['input changed',{...run,inputMessageId:'replacement-input'}],
    ['acceptance window changed',{...run,acceptedAt:acceptedAt+1}],
    ['execution changed',{...run,execution:{...run.execution,generation:4}}],
    ['permissions revoked',null,{code:'PERMISSION_DENIED'}],
  ]){
    await t.test(name,async()=>{
      const {harness,calls}=setup((request,index,setRun)=>{
        if(!index)return {items:[result({id:'preceding'})],nextCursor:'next'};
        assert.equal(request.after,'next');
        if(after)setRun(after);
        return {items:[result()]};
      },{getRun:(index,current)=>{
        if(error&&index===2)throw Object.assign(Error('host denied'),error);
        return current;
      }});
      await assert.rejects(harness.inspect(...ids),error??invalid);
      assert.equal(calls.read.length,2);
      assert.equal(calls.run.length,2);
    });
  }
});

test('non-completed queries and cancellation use run receipts without opening any history',async()=>{
  const active={...run,status:'running',outputMessageId:undefined};
  const {harness,calls}=setup([],{run:active});
  assert.deepEqual(await harness.inspect(...ids),{hostTaskId:taskId,hostRunId:runId,status:'running'});
  assert.deepEqual(await harness.cancel(...ids),{hostTaskId:taskId,hostRunId:runId,cancelled:true});
  assert.deepEqual(await harness.inspect(...ids),{hostTaskId:taskId,hostRunId:runId,status:'cancelled'});
  assert.deepEqual(calls.read,[]);
  assert.deepEqual(calls.cancel,[{runId}]);
  const terminal=setup([],{run:{...run,outputMessageId:undefined}});
  assert.equal((await terminal.harness.cancel(...ids)).cancelled,false);
  assert.deepEqual(terminal.calls.cancel,[]);
  assert.deepEqual(terminal.calls.read,[]);
  const unconfirmed=setup([],{run:active,cancelStatus:'reconciling'});
  assert.equal((await unconfirmed.harness.cancel(...ids)).cancelled,false);
  assert.deepEqual(unconfirmed.calls.read,[]);
});
