'use strict';
const assert=require('node:assert/strict');
const {once}=require('node:events');
const {spawn}=require('node:child_process');
const {createHash,randomUUID}=require('node:crypto');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),readline=require('node:readline');
const {test}=require('node:test');
const {createLedger}=require('../lib/companion-ledger.cjs');
const {LedgerStore,createLedgerTransfers}=require('../node/ledger-store.cjs');
const limit=256*1024;
const bytes=value=>Buffer.byteLength(JSON.stringify(value));
const digest=text=>createHash('sha256').update(text).digest('hex');
const key=JSON.stringify(['1','synthetic-binding','group:2','3']);
const receipt=JSON.stringify(['1','synthetic-binding','group:2','inbound','4',0]);
const seed={tickets:[],quota:{},deliveries:{[receipt]:{at:123,state:'unknown'}},social:{},
  life:{events:[]},memoryResets:{all:false,groups:[]},nativeAttempts:{}};

function sized(size){
  const state=structuredClone(seed);
  // The first chunk crosses a surrogate boundary. Quotes also grow again on the wire.
  for(let i=0;i<16;i++)state.tickets.push({text:('测😀"').repeat(2000),id:'item-'+i});
  for(let i=0;i<20&&bytes(state)>size;i++)state.tickets.pop();
  const remaining=size-bytes(state);
  while(bytes(state)<size){
    const last=state.tickets.at(-1);
    const extra=Math.min(10000,size-bytes(state));
    if(last.text.length+extra<=32000)last.text+='x'.repeat(extra);
    else {state.tickets.push({text:''});assert.ok(bytes(state)<=size);}
  }
  assert.ok(remaining>=0);
  assert.equal(bytes(state),size);
  return state;
}

function directory(t){
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'qq-ledger-fixture-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  return dir;
}

async function worker(t,root){
  const child=spawn(process.execPath,[path.join(__dirname,'../node/worker.cjs')],{
    stdio:['pipe','pipe','pipe'],env:{...process.env,USERPROFILE:root,HOME:root,QQ_BRIDGE_DATA_DIR:path.join(root,'data')}});
  const exited=once(child,'exit');
  const pending=new Map(),wire=[];
  let id=0;
  readline.createInterface({input:child.stdout}).on('line',line=>{
    const {id,result,error}=JSON.parse(line);
    const request=pending.get(id);
    if(request){pending.delete(id);error?request.reject(Object.assign(Error(error.message),{code:error.data?.code})):request.resolve(result);}
  });
  const stop=async()=>{if(child.exitCode==null){child.stdin.end();await exited;}};
  t.after(()=>{if(child.exitCode==null)child.kill();});
  async function call(method,params={}){
    const n=bytes(params);
    wire.push([method,n]);
    if(n>limit)throw Object.assign(Error('params 不能超过 262144 字节'),{code:'INVALID_REQUEST'});
    const serial=++id;
    return new Promise((resolve,reject)=>{
      pending.set(serial,{resolve,reject});
      child.stdin.write(JSON.stringify({jsonrpc:'2.0',id:serial,method,params})+'\n');
    });
  }
  await call('config/load');
  return {call,wire,stop};
}

test('installed host size gate rejects the old whole request, then real stdio preserves a large ledger and attempt after restart', {timeout:20000},async t=>{
  const root=directory(t);
  const store=await worker(t,root);
  const overhead=bytes({conversationState:{},expectedRevision:0})-2;
  for(const n of [262143,262144,262145]){
    const value=sized(n-overhead);
    if(n>limit)await assert.rejects(store.call('ledger/save',{conversationState:value,expectedRevision:0}),{code:'INVALID_REQUEST'});
    else await assert.rejects(store.call('ledger/save',{conversationState:value,expectedRevision:1}),{code:'REVISION_CONFLICT'});
  }
  const old=sized(262093-overhead);
  await store.call('ledger/save',{conversationState:old,expectedRevision:0});
  const appended={...old,nativeAttempts:{[key]:1797603055140}};
  await assert.rejects(store.call('ledger/save',{conversationState:appended,expectedRevision:1}),{code:'INVALID_REQUEST'});
  const db=createLedger({rpc:store.call,changed(){}});
  const loaded=await db.open(null);
  await db.save(loaded,()=>{loaded.nativeAttempts[key]=1797603055140;});
  assert.deepEqual((await store.call('ledger/load')).conversationState,appended);
  const larger=sized(448*1024);
  Object.assign(loaded,{...larger,nativeAttempts:appended.nativeAttempts});
  await db.save(loaded);
  assert.ok(store.wire.filter(([m])=>m==='ledger/chunk').every(([,n])=>n<=limit));
  const interrupted=randomUUID(),unwritten=JSON.stringify(seed);
  const savedRevision=(await store.call('ledger/status')).revision;
  await store.call('ledger/begin',{id:interrupted,digest:digest(unwritten),bytes:Buffer.byteLength(unwritten),parts:2,expectedRevision:savedRevision});
  await store.call('ledger/chunk',{id:interrupted,index:0,text:unwritten.slice(0,20)});
  await store.stop();
  const reopened=await worker(t,root);
  const final=await reopened.call('ledger/load');
  assert.deepEqual(final.conversationState,loaded);
  assert.equal(final.conversationState.deliveries[receipt].state,'unknown');
  assert.equal(final.conversationState.nativeAttempts[key],1797603055140);
  assert.equal(final.revision,savedRevision);
  await assert.rejects(reopened.call('ledger/commit',{id:interrupted}),{code:'LEDGER_TRANSFER_EXPIRED'});
  await reopened.stop();
});

test('ledger transfers validate chunks, exact duplicate, expiry and compare-and-swap without altering the original file',t=>{
  const root=directory(t),disk=new LedgerStore(root);
  let now=0;
  const transport=createLedgerTransfers({now:()=>now,ttl:1000});
  t.after(()=>transport.clear());
  const run=(m,p)=>transport.run('ledger/'+m,p,disk);
  const text=JSON.stringify(seed),mid=30;
  const id=randomUUID(), begin={id,digest:digest(text),bytes:Buffer.byteLength(text),parts:2,expectedRevision:0};
  const part=(index,text)=>({id,index,text});
  const first=part(0,text.slice(0,mid)),last=part(1,text.slice(mid));
  run('begin',begin);run('begin',begin);
  assert.throws(()=>run('chunk',last),{code:'LEDGER_TRANSFER_INVALID'});
  run('chunk',first);run('chunk',first);
  assert.throws(()=>run('chunk',{...first,text:'different'}),{code:'LEDGER_TRANSFER_INVALID'});
  assert.throws(()=>run('commit',{id}),{code:'LEDGER_TRANSFER_INVALID'});
  assert.equal(disk.load().revision,0);
  run('chunk',last);
  assert.deepEqual(run('commit',{id}),{revision:1});
  assert.deepEqual(run('commit',{id}),{revision:1});
  assert.deepEqual(disk.load().conversationState,seed);
  const stale=randomUUID(),invalid=randomUUID();
  run('begin',{...begin,id:stale});
  run('begin',{...begin,id:invalid,expectedRevision:1,digest:'0'.repeat(64)});
  for(const next of [stale,invalid])for(const row of [first,last])run('chunk',{...row,id:next});
  assert.throws(()=>run('commit',{id:stale}),{code:'REVISION_CONFLICT'});
  assert.throws(()=>run('commit',{id:invalid}),{code:'LEDGER_TRANSFER_INVALID'});
  now=1001;
  assert.throws(()=>run('commit',{id:stale}),{code:'LEDGER_TRANSFER_EXPIRED'});
  assert.equal(disk.load().revision,1);
});

test('unknown commits are read back without reissuing a write and definite rejection rolls back only the staged attempt',async t=>{
  const disk=new LedgerStore(directory(t));
  const transport=createLedgerTransfers();
  t.after(()=>transport.clear());
  let mode='reject',writes=0;
  const rpc=async(method,input={})=>{
    if(method==='ledger/load')return disk.load(input);
    if(method==='ledger/save'||method==='ledger/commit'){
      writes++;
      if(mode==='reject')throw Object.assign(Error('rejected'),{code:'INVALID_REQUEST'});
      if(mode==='unknown')throw Error('lost send');
      if(mode==='landed'){
        if(method==='ledger/save')disk.save(input);
        else transport.run(method,input,disk);
        throw Error('lost response');
      }
    }
    return transport.run(method,input,disk);
  };
  const ledger=createLedger({rpc,changed(){}});
  const state=await ledger.open(null);
  const prepare=()=>{
    state.nativeAttempts??={};
    state.nativeAttempts[key]=123;
    return ()=>delete state.nativeAttempts[key];
  };
  await assert.rejects(ledger.save(state,prepare),{code:'INVALID_REQUEST',notCommitted:true});
  assert.equal(state.nativeAttempts[key],undefined);
  mode='landed';
  await ledger.save(state,prepare);
  assert.equal(disk.load().conversationState.nativeAttempts[key],123);
  mode='unknown';
  await assert.rejects(ledger.save(state),{code:'LEDGER_OUTCOME_UNKNOWN'});
  await assert.rejects(ledger.save(state),{code:'LEDGER_OUTCOME_UNKNOWN'});
  assert.equal(writes,3);
  assert.equal(disk.load().revision,1);
});
