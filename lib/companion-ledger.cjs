(() => {
'use strict';
const empty=()=>({tickets:[],quota:{},deliveries:{},social:{},life:{},memoryResets:{all:false,groups:[]}});
const ledgerLimit=462*1024, requestLimit=256*1024, chunkChars=32*1024, maxChunks=16;
const bytes=text=>new TextEncoder().encode(text).length;
const hash=async text=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(text))),
  byte=>byte.toString(16).padStart(2,'0')).join('');
const rejectedCodes=new Set(['INVALID_REQUEST','INVALID_INPUT','REVISION_CONFLICT','LEDGER_TOO_LARGE',
  'LEDGER_TRANSFER_EXPIRED','LEDGER_TRANSFER_INVALID','LEDGER_TRANSFER_BUSY']);
const error=(code,details={})=>Object.assign(Error(code),{code,...details});

function chunks(text){
  const parts=[];
  for(let start=0;start<text.length;){
    let end=Math.min(text.length,start+chunkChars);
    if(end<text.length&&/[\uD800-\uDBFF]/u.test(text[end-1]))end--;
    parts.push(text.slice(start,end));start=end;
  }
  return parts;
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
  let current,revision,pending,tail=Promise.resolve();
  const serial=fn=>{const p=tail.then(fn);tail=p.catch(()=>{});return p;};
  async function reconcile(){
    if(!pending)return false;
    const {expectedRevision,digest,requestBytes}=pending;
    const status=await rpc('ledger/status').catch(()=>null);
    if(status?.revision!==expectedRevision+1 || status.digest!==digest)
      throw error('LEDGER_OUTCOME_UNKNOWN',{requestBytes,requestLimit});
    revision=status.revision;
    pending=undefined;
    return true;
  }
  async function persist(state){
    const text=JSON.stringify(state);
    const snapshot=JSON.parse(text);
    const expectedRevision=revision;
    const params={conversationState:snapshot,expectedRevision};
    const requestBytes=bytes(JSON.stringify(params));
    const stateBytes=bytes(text),details={requestBytes,requestLimit};
    if(stateBytes>ledgerLimit)throw error('LEDGER_TOO_LARGE',{...details,notCommitted:true});
    let digest;
    let transfer;
    if(requestBytes>requestLimit){
      const id=crypto.randomUUID(),parts=chunks(text);
      try{
        digest=await hash(text);
        if((await rpc('ledger/begin',{id,digest,bytes:stateBytes,parts:parts.length,expectedRevision}))?.ok!==true)
          throw error('LEDGER_TRANSFER_FAILED');
        for(const [index,text] of parts.entries()){
          const part={id,index,text};
          if(bytes(JSON.stringify(part))>requestLimit)throw error('LEDGER_TRANSFER_INVALID');
          if((await rpc('ledger/chunk',part))?.ok!==true)throw error('LEDGER_TRANSFER_FAILED');
        }
      }catch(cause){
        await rpc('ledger/abort',{id}).catch(()=>{});
        throw error(rejectedCodes.has(cause?.code)?cause.code:'LEDGER_TRANSFER_FAILED',{...details,notCommitted:true});
      }
      transfer={id};
    }
    try {
      const result=transfer?await rpc('ledger/commit',transfer):await rpc('ledger/save',params);
      if(result?.revision!==expectedRevision+1)throw error('LEDGER_OUTCOME_UNKNOWN');
      revision=result.revision;
    }catch(cause){
      if(rejectedCodes.has(cause?.code)&&(!transfer||cause.code!=='LEDGER_TRANSFER_EXPIRED')){
        if(transfer)await rpc('ledger/abort',transfer).catch(()=>{});
        throw Object.assign(cause,details,{notCommitted:true});
      }
      pending={expectedRevision,digest:digest??await hash(text),requestBytes};
      await reconcile();
    }
  }
  function save(state,prepare){
    return serial(async()=>{
      if(current!==state)throw Error('数据目录已经变化');
      await reconcile();
      const rollback=prepare?.();
      if(rollback===false)return false;
      try{await persist(state);}
      catch(cause){if(cause.notCommitted===true)rollback?.();throw cause;}
      changed();
      return true;
    });
  }
  async function open(legacy,carry){
    const loaded=await rpc('ledger/load');
    if(!Number.isSafeInteger(loaded?.revision)||loaded.revision<0||!(loaded.conversationState===null||loaded.conversationState&&typeof loaded.conversationState==='object'))throw Error('无法读取会话账本');
    pending=undefined;
    revision=loaded.revision;
    const state=Object.assign(empty(),loaded.conversationState??(revision===0?legacy:null));
    if(carry){
      for(const [id,row] of Object.entries(carry.deliveries)){
        if(!state.deliveries[id]||row.state==='unknown')state.deliveries[id]=row;
      }
    }
    const migrated=migrateDeliveries(state);
    if(migrated||carry||!loaded.conversationState&&legacy)await persist(state);
    current=state;return state;
  }
  return {open,save,serial};
}
const api={createLedger,ledgerLimit,chunkChars,maxChunks};
if(typeof module!=='undefined')module.exports=api;
else (globalThis.qqBridge||={})['companion-ledger']=api;
})();
