(() => {
'use strict';
const empty=()=>({tickets:[],quota:{},deliveries:{},social:{},life:{},memoryResets:{all:false,groups:[]}});
function bytes(text){
  let n=0;
  for(const ch of text){const cp=ch.codePointAt(0);n+=cp<128?1:cp<2048?2:cp<65536?3:4;}
  return n;
}
function compact(state){
  // Preserve unconfirmed receipts. Trim reconstructible context first.
  const copy=JSON.parse(JSON.stringify(state));
  const fits=()=>bytes(JSON.stringify(copy))<=448*1024;
  if(fits())return copy;
  const life=copy.life;
  while(life.events?.length>32){life.events.splice(0,Math.min(40,life.events.length-32));if(fits())return copy;}
  for(const room of Object.values(copy.social)){
    if(room.recent?.length)room.recent=room.recent.slice(-2);
    if(room.people)room.people={};
  }
  if(!fits())throw Error('会话账本空间不足，请先核对未确认的发送记录');
  return copy;
}
function migrateDeliveries(state){
  const sources=new Map();
  for(const [key,room] of Object.entries(state.social)){
    const [selfId,bindingId,botId,roomKey]=JSON.parse(key);
    const proof=room.proof,runId=proof?.proof?.runId;
    if(!runId||!proof.sourceMessageId||proof.selfId!==selfId||proof.bindingId!==bindingId||proof.botId!==botId||
      roomKey!=='group:'+proof.groupId||proof.proof.lane?.botId!==botId||proof.proof.lane?.routeKey!=='qq:group:'+proof.groupId)continue;
    sources.set(JSON.stringify([selfId,bindingId,roomKey,runId]),String(proof.sourceMessageId));
  }
  let migrated=false;
  for(const [key,row] of Object.entries(state.deliveries)){
    const [selfId,bindingId,roomKey,runId,outputId,index]=JSON.parse(key);
    if(runId==='inbound')continue;
    const reaction=(runId===null||runId==='reaction')&&typeof outputId==='string'&&outputId.startsWith('reaction:');
    const source=reaction?outputId.slice('reaction:'.length):sources.get(JSON.stringify([selfId,bindingId,roomKey,runId]));
    if(!source)continue;
    const id=JSON.stringify([selfId,bindingId,roomKey,'inbound',source,index]);
    if(!state.deliveries[id]||row.state==='unknown')state.deliveries[id]=row;
    delete state.deliveries[key];migrated=true;
  }
  return migrated;
}
function createLedger({rpc,changed}){
  let current,revision,tail=Promise.resolve();
  const serial=fn=>{const p=tail.then(fn);tail=p.catch(()=>{});return p;};
  async function persist(snapshot){
    const expectedRevision=revision;
    const result=await rpc('ledger/save',{conversationState:snapshot,expectedRevision});
    if(result?.revision!==expectedRevision+1)throw Error('会话账本写入未确认');
    revision=result.revision;
  }
  function save(state){
    return serial(async()=>{
      if(current!==state)throw Error('数据目录已经变化');
      await persist(compact(state));changed();
    });
  }
  async function open(legacy,carry){
    const loaded=await rpc('ledger/load');
    if(!Number.isSafeInteger(loaded?.revision)||loaded.revision<0||!(loaded.conversationState===null||loaded.conversationState&&typeof loaded.conversationState==='object'))throw Error('无法读取会话账本');
    revision=loaded.revision;
    const state=Object.assign(empty(),loaded.conversationState??(revision===0?legacy:null));
    if(carry){
      for(const [id,row] of Object.entries(carry.deliveries)){
        if(!state.deliveries[id]||row.state==='unknown')state.deliveries[id]=row;
      }
    }
    const migrated=migrateDeliveries(state);
    if(migrated||carry||!loaded.conversationState&&legacy)await persist(compact(state));
    current=state;return state;
  }
  return {open,save,serial};
}
const api={createLedger,compact};
if(typeof module!=='undefined')module.exports=api;
else (globalThis.qqBridge||={})['companion-ledger']=api;
})();
