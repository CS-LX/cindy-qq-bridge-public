'use strict';

const assert=require('node:assert/strict');
const test=require('node:test');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {randomUUID,createHash}=require('node:crypto');
const {spawn}=require('node:child_process');
const {once}=require('node:events');
const readline=require('node:readline');
const {Batch2Store}=require('../node/batch2-store.cjs');
const {createConfigStore}=require('../lib/config-store.cjs');
process.env.QQ_BRIDGE_NO_AUTOSTART='1';
const {createWorker}=require('../node/worker.cjs');
delete process.env.QQ_BRIDGE_NO_AUTOSTART;

const scope={selfId:'42',bindingId:'binding-a',botId:'bot-a',roomKey:'private:42'};
const date='2026-12-16';
function fixture(t){
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'qq-review-repair-'));
  t.after(()=>{
    assert.equal(path.dirname(fs.realpathSync(dir)),fs.realpathSync(os.tmpdir()));
    fs.rmSync(dir,{recursive:true,force:true});
  });
  return dir;
}
function stdio(t,home) {
  const child=spawn(process.execPath,[path.join(__dirname,'../node/worker.cjs')],{
    env:{...process.env,USERPROFILE:home,HOME:home,QQ_BRIDGE_NO_AUTOSTART:'',QQ_BRIDGE_DATA_DIR:''},
    stdio:['pipe','pipe','pipe'],windowsHide:true,
  });
  const exit=once(child,'exit'), pending=new Map();
  t.after(()=>child.kill());
  readline.createInterface({input:child.stdout}).on('line',line=>{
    const row=JSON.parse(line);
    pending.get(row.id)?.(row);
    pending.delete(row.id);
  });
  return {
    call(method,params={}){
      const id=randomUUID();
      return new Promise(resolve=>{
        pending.set(id,resolve);
        child.stdin.write(JSON.stringify({jsonrpc:'2.0',id,method,params})+'\n');
      });
    },
    async stop(){
      child.stdin.end();
      assert.deepEqual(await exit,[0,null]);
    },
  };
}

test('real Worker JSON-RPC accepts a Chinese ledger over 64 KiB, keeps unknown receipts, and rejects stale writes',async t=>{
  const home=fixture(t);
  const original=stdio(t,home);
  const initial=(await original.call('config/load')).result;
  const config=(await original.call('config/patch',{
    expectedConfigVersion:initial.configVersion,patch:{globalPersona:'可公开的机灵人设'},
  })).result;
  assert.equal((await original.call('config/snapshot')).result.config.globalPersona,'可公开的机灵人设');
  assert.deepEqual((await original.call('ledger/load')).result,{conversationState:null,revision:0});
  const key=JSON.stringify(['42','binding-a','group:123','run-id','output-id',0]);
  const snapshot={tickets:[],deliveries:{[key]:{state:'unknown',at:1725}},quota:{},social:{},life:{events:
    Array.from({length:280},(_,i)=>({id:'qq:group:123:message-'+i,selfId:'42',bindingId:'binding-a',botId:'bot-a',at:i,
      text:'测试这一段中文账本与普通群消息经过同一个持久存储入口。'.repeat(5)}))},memoryResets:{all:false,groups:[]}};
  assert.ok(Buffer.byteLength(JSON.stringify(snapshot))>64*1024);
  const save=await original.call('ledger/save',{conversationState:snapshot,expectedRevision:0});
  assert.deepEqual(save.result,{revision:1});
  const dirty={conversationState:{...snapshot,unexpected:'never write this'},expectedRevision:1};
  assert.equal((await original.call('ledger/save',dirty)).error.data.code,'INVALID_INPUT');
  assert.deepEqual((await original.call('ledger/load')).result,{conversationState:snapshot,revision:1});
  const changes=await Promise.all([1,2].map(at=>original.call('ledger/save',{
    expectedRevision:1,conversationState:{...snapshot,life:{...snapshot.life,last:at}},
  })));
  assert.equal(changes.filter(row=>row.result?.revision===2).length,1);
  assert.equal(changes.find(row=>row.error).error.data.code,'REVISION_CONFLICT');

  const moved=path.join(home,'other-ledger');
  const switchResult=await original.call('config/patch',{expectedConfigVersion:config.configVersion,patch:{dataDir:moved}});
  assert.ok(switchResult.result);
  assert.deepEqual((await original.call('ledger/load')).result,{conversationState:null,revision:0});
  await original.call('ledger/save',{conversationState:{tickets:[],life:{}},expectedRevision:0});
  await original.stop();

  const restarted=stdio(t,home);
  const stored=await restarted.call('config/load');
  assert.equal(stored.result.config.dataDir,moved);
  assert.equal(stored.result.config.globalPersona,'可公开的机灵人设');
  assert.deepEqual((await restarted.call('ledger/load')).result,{conversationState:{tickets:[],life:{}},revision:1});
  assert.ok((await restarted.call('config/patch',{expectedConfigVersion:stored.result.configVersion,patch:{dataDir:''}})).result);
  const recovered=(await restarted.call('ledger/load')).result;
  assert.equal(recovered.revision,2);
  assert.equal(recovered.conversationState.deliveries[key].state,'unknown');
  assert.equal(recovered.conversationState.life.events.length,280);
  await restarted.stop();
});

test('an unsuccessful atomic ledger replacement leaves the old receipt and revision intact',t=>{
  const home=fixture(t), {LedgerStore}=require('../node/ledger-store.cjs');
  const ledger=new LedgerStore(home);
  const first={conversationState:{life:{},tickets:[],deliveries:{
    [JSON.stringify(['42','binding','group:123','run','out',0])]:{state:'unknown',at:1},
  }},expectedRevision:0};
  ledger.save(first);
  const failure=Object.assign(Error('fixture disk unavailable'),{code:'EIO'});
  t.mock.method(fs,'renameSync',()=>{throw failure;});
  assert.throws(()=>ledger.save({conversationState:{tickets:[]},expectedRevision:1}),failure);
  assert.deepEqual(ledger.load(),{conversationState:first.conversationState,revision:1});
  assert.deepEqual(fs.readdirSync(home),['conversation-ledger.json']);
});

test('canonical diary projection edits and deletes the original, never claims unscoped legacy Markdown',t=>{
  const home=fixture(t);
  const directory=path.join(home,'diaries');fs.mkdirSync(directory);
  const known='经过归属确认的旧正文';
  const source=path.join(directory,date+'-self.md');
  fs.writeFileSync(source,known);
  fs.writeFileSync(source+'.scope.json',JSON.stringify({format:1,scope,sha256:createHash('sha256').update(known).digest('hex')}));
  fs.writeFileSync(path.join(directory,date+'-for-owner.md'),'未知归属的旧日记');
  const open=()=>createWorker({home,dataDir:home,write(){}});
  let worker=open();t.after(()=>worker.close());
  let call=(name,input)=>worker.methods[name](input);
  const lookup={scope,day:date,kind:'self'};
  assert.equal(call('diary/read',{...lookup,scope:{...scope,bindingId:'other'}}).diary,null);
  assert.equal(call('diary/read',{...lookup,scope:{...scope,selfId:'43',roomKey:'private:43'}}).diary,null);
  assert.equal(call('diary/read',{...lookup,kind:'for-owner'}).diary,null);
  assert.equal(call('diary/read',lookup).diary.text,known);
  const timeline=()=>call('memory/timeline',{scope,filter:'diary'});
  assert.equal(timeline().total,1);
  const item=timeline().items[0];
  assert.equal(item.editable,true);
  const modified=call('memory/correct',{scope,kind:'diary',id:item.id,content:'经旧视图改过',expectedRevision:item.revision});
  assert.equal(modified.item.revision,2);
  assert.equal(call('diary/read',lookup).diary.text,'经旧视图改过');
  assert.equal(call('life/read_doc',{scope,path:item.id.slice(4)}).content,'经旧视图改过');
  const patch={...lookup,expectedRevision:2,requestId:'update',text:'由新 API 写入',sourceIds:[],reason:'正常修订'};
  call('diary/revise',patch);
  assert.equal(timeline().items[0].content,patch.text);
  assert.throws(()=>call('memory/correct',{scope,kind:'diary',id:item.id,content:'旧编辑',expectedRevision:2}),{code:'REVISION_CONFLICT'});
  assert.equal(call('memory/forget',{scope,kind:'diary',id:item.id}).deleted,true);
  worker.close();worker=open();
  assert.deepEqual(call('diary/read',lookup),{diary:null});
  assert.deepEqual(call('diary/revise',patch),{diary:null});
  assert.throws(()=>call('diary/revise',{...patch,requestId:'late',expectedRevision:0}),{code:'REVISION_CONFLICT'});
  assert.equal(call('life/read_doc',{scope,path:item.id.slice(4)}).content,'');
  assert.equal(call('life/snapshot',{scope}).diaries.length,0);
  assert.equal(timeline().total,0);
  assert.equal(call('memory/timeline',{scope,groupId:'123',filter:'diary'}).total,0);
  assert.equal(fs.readFileSync(source,'utf8'),known);
  assert.doesNotMatch(JSON.stringify(call('life/export_bundle',{scope})),/未知归属的旧日记|经过归属确认的旧正文|由新 API 写入/u);
});

test('late evidence reopens skipped diary or review across Shanghai midnight and preserves lease exclusion',t=>{
  const home=fixture(t);
  let now=Date.parse(date+'T22:00:00+08:00');
  const open=()=>new Batch2Store(home,{now:()=>now});
  const base={scope,slot:date,kind:'diary',requestId:'first',now};
  const first=open().claimCycle(base).cycle;
  open().finishCycle({scope,id:first.id,attempt:1,state:'skipped',evidenceIds:[]});
  assert.equal(open().claimCycle({...base,requestId:'no-evidence'}).granted,false);
  now=Date.parse('2026-12-17T01:00:00+08:00');
  const read=open().claimCycle({...base,now,requestId:'late',reopenNoEvidence:true});
  assert.equal(read.granted,true);
  assert.equal(read.cycle.attempt,2);
  assert.equal(open().claimCycle({...base,now,requestId:'concurrent',reopenNoEvidence:true}).granted,false);
  assert.throws(()=>open().finishCycle({scope,id:first.id,attempt:1,state:'done',evidenceIds:['stale']}),{code:'IDEMPOTENCY_CONFLICT'});
  open().finishCycle({scope,id:first.id,attempt:2,state:'done',evidenceIds:['late-experience']});
  assert.equal(open().claimCycle({...base,now,requestId:'closed',reopenNoEvidence:true}).granted,false);
});

test('old persona text remains private and new settings survive import, reset, and reopen with CAS',t=>{
  const home=fixture(t), defaults=require('../defaults.json');
  const old='Private instructions without recognizable headings.\n不要改原字。';
  const open=()=>createConfigStore({dataDir:home,defaults});
  const initial=open();
  const before=initial.load({legacyConfig:{personaPrompt:old}});
  assert.equal(before.config.systemPrompt,old);
  assert.doesNotMatch(before.config.globalPersona,/Private instructions/u);
  const saved=initial.patch(before.configVersion,{globalPersona:'健谈但会留白，喜欢公开的游戏设计。'});
  assert.throws(()=>initial.patch(before.configVersion,{globalPersona:'stale'}),{code:'CONFIG_VERSION_CONFLICT'});
  assert.equal(open().load().config.globalPersona,saved.config.globalPersona);
  const imported=initial.importSettings({systemPrompt:old,globalPersona:'只明确公开这一段。'});
  const next=initial.patch(saved.configVersion,imported);
  assert.equal(open().load().config.globalPersona,imported.globalPersona);
  initial.patch(next.configVersion,{globalPersona:''});
  assert.equal(open().load().config.globalPersona,before.config.globalPersona);
  assert.equal(open().load().config.systemPrompt,old);
});

test('night archive projects current scoped diary text and drops it on forget',t=>{
  const home=fixture(t);
  const worker=createWorker({home,dataDir:home,write() {}});t.after(()=>worker.close());
  const m=worker.methods, day=now=>new Date(now+28_800_000).toISOString().slice(0,10);
  m.config({autoConnect:false,life:{sleepConsolidationEnabled:true,sleepHour:0}});
  const yesterday=day(Date.now()-86_400_000), today=day(Date.now());
  const archive='memory/nightly/'+today+'.md';
  const diary='diaries/'+yesterday+'-self.md';
  fs.mkdirSync(path.join(home,'memory/nightly'),{recursive:true});
  fs.writeFileSync(path.join(home,archive),'旧归档归属未知');
  m['life/write_diary']({scope,date:yesterday,kind:'self',content:'已记录睡前原文'});
  assert.equal(m['life/consolidate_night']({scope}).sources,1);
  assert.equal(m['life/consolidate_night']({scope}).skipped,true);
  assert.match(m['life/read_doc']({scope,path:archive}).content,/已记录睡前原文/u);
  assert.equal(m['life/read_doc']({scope:{...scope,bindingId:'other'},path:archive}).content,'');
  assert.equal(m['life/read_doc']({path:archive}).content,'');
  m['life/write_doc']({scope,path:diary,content:'归档动态显示修订正文',expectedRevision:1});
  assert.match(m['life/read_doc']({scope,path:archive}).content,/动态显示修订/u);
  assert.equal(m['memory/forget']({scope,id:'doc:'+diary,kind:'diary'}).deleted,true);
  assert.equal(m['life/read_doc']({scope,path:archive}).content,'');
  assert.equal(fs.readFileSync(path.join(home,archive),'utf8'),'旧归档归属未知');
});

test('browser bridge uses a separate IM capability, keeps native ACP, and supports explicit clear',async t=>{
  const channel=globalThis.BroadcastChannel;
  globalThis.BroadcastChannel=undefined;
  const route={agentKind:'acp',providerId:'acp-plugin:antigravity',model:'gemini',effort:'medium',fastMode:false};
  const remote={...route,agentDeviceId:'other-device'};
  let options, outcome={ok:true,route};
  globalThis.window={location:{search:''},cindyUI:{supportsClearOption:true,async pickModel(input){options=input;return outcome;}}};
  t.after(()=>{globalThis.BroadcastChannel=channel;delete globalThis.window;});
  const {supportsRemoteRoutes,oneshotRoutes,integration,pickLocalModel}=await import('../ui-src/src/lib/bridge.ts');
  const snap={runtime:{remoteRoutes:true},companion:{capabilities:{remoteRoutes:{available:true},
    imRemoteRoutes:{available:false,reason:'群仅本机'},oneshotRoutes:{available:false,reason:'宿主未提供'}}}};
  assert.equal(supportsRemoteRoutes(snap,'tasks'),true);
  assert.equal(supportsRemoteRoutes(snap,'im'),false);
  assert.equal(oneshotRoutes(snap).available,false);
  assert.equal(integration(snap,'harness').available,false);
  assert.deepEqual((await pickLocalModel(null,remote,'跟随默认',supportsRemoteRoutes(snap,'im'))).route,route);
  assert.equal(options.allowRemote,false);
  assert.equal(options.initial,undefined);
  assert.equal(options.clearOption.selected,true);
  outcome={ok:true,route:remote};
  await assert.rejects(pickLocalModel(null,route,'跟随默认',false),/只支持本机/u);
  outcome={ok:true,cleared:true};
  assert.deepEqual(await pickLocalModel(null,route,'跟随默认',false),{ok:true,cleared:true,route:null});
});
