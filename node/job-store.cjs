'use strict';

const fs = require('node:fs');
const path = require('node:path');
const {randomUUID,createHash} = require('node:crypto');
const {ScopedState, fault, expect, shape, token, millis, finiteRange, scopeOf, requestHash, checkRevision, page, safeText} = require('./scoped-state.cjs');
const {atomicWrite,qqId,messageId} = require('./session-buffer.cjs');
const {dictKey,ids,time,same,publicMemo} = require('./batch2-store.cjs');

const MAX_BYTES=25*1024*1024;
const MAX_CHUNK=120_000;
const MAX_TTL=24*3_600_000;
const jobs = {
  pending_review:['approved','cancelled','failed'], approved:['submitted','cancel_requested','cancelled','failed','unknown'],
  submitted:['running','cancel_requested','failed','unknown','verified'], running:['cancel_requested','failed','unknown','verified'],
  cancel_requested:['cancelled','unknown'], unknown:['submitted','running','cancel_requested','cancelled','failed','verified'],
  cancelled:[], failed:[], verified:['delivered','cancelled'], delivered:[],
};
const jobFields=['id','revision','scope','origin','requestId','ticketId','kind','backend','hostTaskId','hostRunId','status',
  'progress','updatedAt','deadline','evidenceRefs','artifactIds','publicConclusion','errorCode'];
const artifactFields=['id','scope','jobId','originTaskId','grantRef','sha256','mime','bytes','name','expiresAt','approvedFor'];
const formats={
  'image/png':{ext:'png',valid:b=>b.length>=24&&b.subarray(0,8).equals(Buffer.from('89504e470d0a1a0a','hex'))&&b.toString('ascii',12,16)==='IHDR'},
  'image/jpeg':{ext:'jpg',valid:b=>b.length>=12&&b[0]===255&&b[1]===216&&b[2]===255&&b.at(-2)===255&&b.at(-1)===217},
  'image/gif':{ext:'gif',valid:b=>b.length>=14&&/^GIF8[79]a$/.test(b.toString('ascii',0,6))&&b.at(-1)===59},
  'image/webp':{ext:'webp',valid:b=>b.length>=20&&b.toString('ascii',0,4)==='RIFF'&&b.toString('ascii',8,12)==='WEBP'},
  'application/pdf':{ext:'pdf',valid:b=>b.length>=20&&/^%PDF-\d\.\d/u.test(b.toString('ascii',0,8))&&b.subarray(-1024).includes(Buffer.from('%%EOF'))},
  'application/zip':{ext:'zip',valid:b=>b.length>=22&&b.readUInt32LE(0)===0x04034b50&&b.subarray(-65557).includes(Buffer.from('504b0506','hex'))},
  'video/mp4':{ext:'mp4',valid:b=>b.length>=16&&b.toString('ascii',4,8)==='ftyp'},
  'audio/wav':{ext:'wav',valid:b=>b.length>=44&&b.toString('ascii',0,4)==='RIFF'&&b.toString('ascii',8,12)==='WAVE'},
  'audio/ogg':{ext:'ogg',valid:b=>b.length>=27&&b.toString('ascii',0,4)==='OggS'},
  'audio/mpeg':{ext:'mp3',valid:b=>b.length>=10&&(b.toString('ascii',0,3)==='ID3'||b[0]===255&&(b[1]&224)===224)},
  'text/plain':{ext:'txt',valid:b=>{try{
    return !/[\u0000-\u0008\u000e-\u001f\u007f]/u.test(new TextDecoder('utf-8',{fatal:true}).decode(b));
  }catch{return false;}}},
};
const bytesHash = buffer => createHash('sha256').update(buffer).digest('hex');
const rows = (state,key) => state[key] ??= {};
const optionalId = value => value === undefined || token(value);
const terminal = ['cancelled','failed','delivered'];
const safeArtifact = ({grantRef,...artifact}) => artifact;
const checkFormat = (artifact,bytes) => {
  const format=formats[artifact.mime];
  expect(bytes.length===artifact.bytes&&bytesHash(bytes)===artifact.sha256&&format.valid(bytes));
};

function originOf(value,scope) {
  const keys=['eventId','senderId','messageId','at','routeKey','sessionId','runId','outputMessageId'];
  shape(value,[...Object.keys(scope),...keys]);
  const embedded=Object.fromEntries(Object.keys(scope).map(key=>[key,value[key]]));
  if (!same(scopeOf(embedded),scope)) throw fault('SCOPE_CHANGED');
  const target=scope.roomKey.replace(/^private:/u,'dm:');
  expect(token(value.eventId)&&typeof value.senderId==='string'&&qqId(value.senderId)&&token(value.messageId)&&time(value.at)
    && value.routeKey==='qq:'+target && ['sessionId','runId','outputMessageId'].every(key=>optionalId(value[key])));
  if (scope.roomKey.startsWith('private:')&&scope.roomKey!=='private:'+value.senderId) throw fault('SCOPE_CHANGED');
  return {...value,...scope};
}

function artifactOf(value,scope) {
  shape(value,artifactFields);
  if (!same(scopeOf(value.scope),scope)) throw fault('SCOPE_CHANGED');
  expect(token(value.id)&&token(value.jobId)&&token(value.originTaskId)&&token(value.grantRef,256)
    && typeof value.sha256==='string'&&/^[a-f0-9]{64}$/u.test(value.sha256)&&Object.hasOwn(formats,value.mime)
    && Number.isSafeInteger(value.bytes)&&value.bytes>0&&value.bytes<=MAX_BYTES&&time(value.expiresAt)
    && safeText(value.name,160)&&!/[<>:"|?*]/u.test(value.name)&&!/[. ]$/u.test(value.name)
    && (value.approvedFor===undefined||value.approvedFor===scope.roomKey));
  const ext=path.extname(value.name).toLowerCase();
  const mimeExt=['image/jpeg'].includes(value.mime)?['.jpg','.jpeg']:['.'+formats[value.mime].ext];
  expect(mimeExt.includes(ext));
  return {...value,scope};
}

class JobStore {
  constructor(root,{now=Date.now}={}) {
    this.db=new ScopedState(root);
    this.directory=path.join(root,'task-artifacts');
    this.now=now;
  }

  putJob(input) {
    shape(input,['scope','requestId','expectedRevision','job']);
    const scope=scopeOf(input.scope), job=input.job;
    shape(job,jobFields);
    if (!same(scopeOf(job.scope),scope)) throw fault('SCOPE_CHANGED');
    const origin=originOf(job.origin,scope);
    expect(token(job.id)&&token(job.requestId)&&job.revision===input.expectedRevision&&optionalId(job.ticketId)
      && ['work','song','draw','selfie','video','ocr'].includes(job.kind)&&['harness','orca','mivo','canvas'].includes(job.backend)
      && [job.hostTaskId,job.hostRunId].every(id=>id===null||token(id)&&id!==job.id&&id!==job.ticketId)
      && Object.hasOwn(jobs,job.status)&&(job.progress===null||finiteRange(job.progress,0,100))
      && time(job.updatedAt)&&time(job.deadline)&&job.deadline>origin.at
      && ids(job.evidenceRefs,64)&&ids(job.artifactIds,32)&&optionalId(job.errorCode)
      && (job.publicConclusion===undefined||publicMemo(job.publicConclusion)&&job.publicConclusion.length<=600));
    if (['submitted','running','cancel_requested','verified','delivered'].includes(job.status)) expect(job.hostTaskId);
    if (['pending_review','approved'].includes(job.status)) expect(job.hostTaskId===null && job.hostRunId===null);
    if (job.hostRunId!==null) expect(job.hostTaskId!==null);
    if (job.status==='verified') expect(job.evidenceRefs.length>0);
    return this.db.transact(scope,'job/put',input.requestId,input,state=>{
      const items=rows(state,'jobs'), key=dictKey(job.id), prior=items[key];
      checkRevision(input.expectedRevision,prior);
      if (!prior && job.status!=='pending_review' && (job.status!=='approved'||scope.roomKey.startsWith('group:'))) {
        throw fault('PERMISSION_DENIED');
      }
      if (prior && (prior.requestId!==job.requestId||prior.ticketId!==job.ticketId||prior.kind!==job.kind||
          prior.backend!==job.backend||prior.deadline!==job.deadline||!same(prior.origin,origin)||
          prior.hostTaskId&&prior.hostTaskId!==job.hostTaskId||prior.hostRunId&&prior.hostRunId!==job.hostRunId)) {
        throw fault('SCOPE_CHANGED');
      }
      if (prior && (prior.status===job.status ? terminal.includes(prior.status) : !jobs[prior.status].includes(job.status))) {
        throw fault('REVISION_CONFLICT');
      }
      if (Object.values(items).some(row=>row.id!==job.id&&(row.requestId===job.requestId||
           job.hostTaskId&&row.hostTaskId===job.hostTaskId))) throw fault('IDEMPOTENCY_CONFLICT');
      if (job.updatedAt<(prior?.updatedAt??origin.at)) throw fault('REVISION_CONFLICT');
      if (job.artifactIds.some(id=>state.artifacts?.[dictKey(id)]?.artifact.jobId!==job.id)) throw fault('PERMISSION_DENIED');
      if (job.status==='delivered') {
        const accepted=Object.values(state.receipts??{}).map(row=>row.receipt)
          .filter(receipt=>receipt.jobId===job.id&&receipt.state==='accepted');
        const required=job.artifactIds.length?job.artifactIds:[undefined];
        if (!required.every(artifactId=>accepted.some(receipt=>receipt.artifactId===artifactId))) {
          throw fault('PERMISSION_DENIED');
        }
      }
      const next={...job,scope,origin,revision:input.expectedRevision+1};
      items[key]=next;
      return {job:next};
    });
  }

  getJob(input) {
    shape(input,['scope','id']);
    const scope=scopeOf(input.scope);
    expect(token(input.id));
    return {job:this.db.load(scope).state.jobs?.[dictKey(input.id)]??null};
  }

  listJobs(input) {
    shape(input,['scope','status','limit','cursor','ticketId']);
    const scope=scopeOf(input.scope);
    expect(input.status===undefined||Object.hasOwn(jobs,input.status));
    expect(optionalId(input.ticketId));
    const {state}=this.db.load(scope);
    const query=['job/list',scope,input.status??null];
    if(input.ticketId)query.push(input.ticketId);
    // Include conflicting legacy links too. The caller must check both fields.
    return page(Object.values(state.jobs??{}).filter(job=>(!input.status||job.status===input.status)&&
      (!input.ticketId||job.ticketId===input.ticketId||job.origin.eventId===input.ticketId))
      .sort((a,b)=>b.updatedAt-a.updatedAt),input,query);
  }

  ensureDirectory() {
    fs.mkdirSync(this.directory,{recursive:true,mode:0o700});
    if (!fs.lstatSync(this.directory).isDirectory()) throw fault('INVALID_INPUT');
  }

  artifactFiles(artifact,grantDigest) {
    const key=requestHash([artifact.scope,artifact.jobId,artifact.id,artifact.originTaskId,grantDigest]);
    return {part:path.join(this.directory,key+'.part'),meta:path.join(this.directory,key+'.json')};
  }

  artifactJob(state,artifact) {
    const job=state.jobs?.[dictKey(artifact.jobId)];
    if (!job||!['submitted','running','verified','delivered'].includes(job.status)||
        job.hostTaskId!==artifact.originTaskId||artifact.expiresAt<=this.now()) throw fault('PERMISSION_DENIED');
    return job;
  }

  stageArtifact(input) {
    shape(input,['scope','artifact','offset','base64']);
    const scope=scopeOf(input.scope), artifact=artifactOf(input.artifact,scope);
    const offset=input.offset;
    expect(millis(offset)&&typeof input.base64==='string'&&input.base64.length<=MAX_CHUNK*4/3);
    const bytes=Buffer.from(input.base64,'base64');
    expect(bytes.length>0&&bytes.length<=MAX_CHUNK&&bytes.toString('base64')===input.base64&&offset+bytes.length<=artifact.bytes
      && artifact.expiresAt<=this.now()+MAX_TTL);
    this.artifactJob(this.db.load(scope).state,artifact);
    this.ensureDirectory();
    const files=this.artifactFiles(artifact,requestHash(artifact.grantRef)), fingerprint=requestHash(artifact);
    const marker=fs.lstatSync(files.meta,{throwIfNoEntry:false});
    if (marker&&!marker.isFile()) throw fault('INVALID_INPUT');
    if (!marker) {
      if (offset!==0) throw fault('REVISION_CONFLICT');
      atomicWrite(files.meta,JSON.stringify({fingerprint,expiresAt:artifact.expiresAt}),{exclusive:true});
    } else if (JSON.parse(fs.readFileSync(files.meta,'utf8')).fingerprint!==fingerprint) {
      throw fault('IDEMPOTENCY_CONFLICT');
    }
    const info=fs.lstatSync(files.part,{throwIfNoEntry:false});
    if (info&&!info.isFile()) throw fault('INVALID_INPUT');
    const size=info?.size??0;
    if (offset>size) throw fault('REVISION_CONFLICT',{currentRevision:size});
    const overlap=Math.min(size-offset,bytes.length);
    if (overlap && !fs.readFileSync(files.part).subarray(offset,offset+overlap).equals(bytes.subarray(0,overlap))) {
      throw fault('IDEMPOTENCY_CONFLICT');
    }
    const remainder=bytes.subarray(overlap);
    if (remainder.length) fs.appendFileSync(files.part,remainder,{mode:0o600,flush:true});
    const nextOffset=offset+bytes.length;
    return {offset:nextOffset,done:nextOffset===artifact.bytes};
  }

  readMaterial(artifact,grantDigest,fingerprint) {
    this.ensureDirectory();
    const files=this.artifactFiles(artifact,grantDigest);
    const info=fs.lstatSync(files.part,{throwIfNoEntry:false}), meta=fs.lstatSync(files.meta,{throwIfNoEntry:false});
    if (!info?.isFile()||info.size!==artifact.bytes||!meta?.isFile()||
        JSON.parse(fs.readFileSync(files.meta,'utf8')).fingerprint!==fingerprint) throw fault('PERMISSION_DENIED');
    const bytes=fs.readFileSync(files.part);
    checkFormat(artifact,bytes);
    return bytes;
  }

  registerArtifact(input) {
    shape(input,['scope','requestId','expectedRevision','artifact']);
    const scope=scopeOf(input.scope), artifact=artifactOf(input.artifact,scope);
    return this.db.transact(scope,'artifact/register',input.requestId,input,state=>{
      this.artifactJob(state,artifact);
      const grantDigest=requestHash(artifact.grantRef), fingerprint=requestHash(artifact);
      this.readMaterial(artifact,grantDigest,fingerprint);
      const stored=rows(state,'artifacts'), key=dictKey(artifact.id);
      checkRevision(input.expectedRevision,stored[key]);
      if (stored[key]) throw fault('REVISION_CONFLICT');
      stored[key]={artifact:safeArtifact(artifact),grantDigest,fingerprint,revision:1};
      return {id:artifact.id};
    });
  }

  resolveArtifact(input,{material=false}={}) {
    shape(input,['scope','jobId','id']);
    const scope=scopeOf(input.scope);
    expect(token(input.jobId)&&token(input.id));
    const {state}=this.db.load(scope);
    const entry=state.artifacts?.[dictKey(input.id)], artifact=entry?.artifact;
    if (!artifact||artifact.jobId!==input.jobId) throw fault('PERMISSION_DENIED');
    this.artifactJob(state,artifact);
    const bytes=this.readMaterial(artifact,entry.grantDigest,entry.fingerprint);
    return material?{artifact,bytes}:{artifact};
  }

  analysisArtifact(scope,jobId,id,kind) {
    const {state}=this.db.load(scope);
    const entry=state.artifacts?.[dictKey(id)], artifact=entry?.artifact;
    if (!artifact||artifact.jobId!==jobId) throw fault('PERMISSION_DENIED');
    const job=this.artifactJob(state,artifact);
    if (job.kind!==kind||job.deadline<=this.now()) throw fault('PERMISSION_DENIED');
    return {job,artifact,grantDigest:entry.grantDigest,fingerprint:entry.fingerprint};
  }

  async readAnalysisArtifact(scope,jobId,id,kind,signal) {
    const {artifact,grantDigest,fingerprint}=this.analysisArtifact(scope,jobId,id,kind);
    const files=this.artifactFiles(artifact,grantDigest);
    const [directory,part,meta]=await Promise.all([this.directory,files.part,files.meta].map(file=>
      fs.promises.lstat(file,{throwIfNoEntry:false}).catch(error=>error.code==='ENOENT'?null:Promise.reject(error))));
    signal.throwIfAborted();
    if (!directory?.isDirectory()||!part?.isFile()||part.size!==artifact.bytes||!meta?.isFile()||meta.size>4096) {
      throw fault('PERMISSION_DENIED');
    }
    const marker=JSON.parse(await fs.promises.readFile(files.meta,{encoding:'utf8',signal}));
    if (marker.fingerprint!==fingerprint) throw fault('PERMISSION_DENIED');
    const fd=await fs.promises.open(files.part,fs.constants.O_RDONLY|(fs.constants.O_NOFOLLOW||0));
    try {
      const stat=await fd.stat();
      if (!stat.isFile()||stat.size!==artifact.bytes) throw fault('PERMISSION_DENIED');
      const bytes=Buffer.alloc(artifact.bytes);
      let offset=0;
      while (offset<bytes.length) {
        signal.throwIfAborted();
        const {bytesRead}=await fd.read(bytes,offset,Math.min(bytes.length-offset,256*1024),offset);
        if (!bytesRead) throw fault('PERMISSION_DENIED');
        offset+=bytesRead;
      }
      const digest=await require('node:crypto').subtle.digest('SHA-256',bytes);
      const format=formats[artifact.mime];
      if (Buffer.from(digest).toString('hex')!==artifact.sha256||!format.valid(bytes)) throw fault('INVALID_INPUT');
      signal.throwIfAborted();
      return {artifact,bytes};
    } finally { await fd.close(); }
  }

  pruneArtifacts() {
    if (!fs.lstatSync(this.directory,{throwIfNoEntry:false})?.isDirectory()) return;
    for (const file of fs.readdirSync(this.directory)) {
      if (!/^[a-f0-9]{64}\.json$/u.test(file)) continue;
      const marker=path.join(this.directory,file);
      if (!fs.lstatSync(marker,{throwIfNoEntry:false})?.isFile()) continue;
      const {expiresAt}=JSON.parse(fs.readFileSync(marker,'utf8'));
      if (this.now()>=expiresAt) {
        fs.rmSync(path.join(this.directory,file.slice(0,-5)+'.part'),{force:true});
        fs.rmSync(marker,{force:true});
      }
    }
  }

  deliveryRecords(scope) {
    return this.db.load(scope).state.receipts ?? {};
  }

  reserveDelivery(input) {
    shape(input,['scope','jobId','artifactId','requestId','replyTo']);
    const scope=scopeOf(input.scope);
    expect(token(input.jobId)&&optionalId(input.artifactId)&&
      (input.replyTo===undefined||typeof input.replyTo==='string'&&messageId(input.replyTo)));
    return this.db.transact(scope,'delivery/reserve',input.requestId,input,state=>{
      const records=rows(state,'receipts');
      const job=state.jobs?.[dictKey(input.jobId)];
      if (!job||job.status!=='verified'||job.deadline<=this.now()||input.replyTo!==job.origin.messageId) {
        throw fault('PERMISSION_DENIED');
      }
      if (input.artifactId) {
        const artifact=state.artifacts?.[dictKey(input.artifactId)]?.artifact;
        if (!artifact||artifact.jobId!==job.id||!job.artifactIds.includes(artifact.id)||artifact.approvedFor!==scope.roomKey) {
          throw fault('PERMISSION_DENIED');
        }
        this.artifactJob(state,artifact);
      } else if (!job.publicConclusion) throw fault('PERMISSION_DENIED');
      const hold=Object.values(records).find(({receipt})=>receipt.jobId===job.id&&receipt.artifactId===input.artifactId
        && ['reserved','unknown','accepted','cancelled'].includes(receipt.state));
      if (hold) return {created:false,receipt:hold.receipt};
      const receipt={scope,id:randomUUID(),requestId:input.requestId,jobId:input.jobId,
        ...(input.artifactId?{artifactId:input.artifactId}:{}),replyTo:input.replyTo,state:'reserved',at:this.now(),messageIds:[]};
      records[dictKey(receipt.id)]={receipt,fragments:[]};
      return {created:true,receipt};
    },result=>({created:false,receipt:this.deliveryRecords(scope)[dictKey(result.receipt.id)]?.receipt??result.receipt}));
  }

  prepareDelivery(input) {
    shape(input,['scope','id','caption']);
    const scope=scopeOf(input.scope);
    expect(token(input.id)&&(input.caption===undefined||publicMemo(input.caption)&&input.caption.length<=600));
    const {state}=this.db.load(scope);
    const row=state.receipts?.[dictKey(input.id)];
    if (!row) throw fault('PERMISSION_DENIED');
    if (row.receipt.state!=='reserved') return {receipt:row.receipt};
    const receipt=row.receipt, job=state.jobs?.[dictKey(receipt.jobId)];
    if (!job||job.status!=='verified'||job.deadline<=this.now()||receipt.replyTo!==job.origin.messageId) {
      throw fault('PERMISSION_DENIED');
    }
    const caption=input.caption?.trim()??job.publicConclusion;
    if (scope.roomKey.startsWith('group:')&&caption&&caption!==job.publicConclusion) throw fault('PERMISSION_DENIED');
    const material=receipt.artifactId?this.resolveArtifact({scope,jobId:job.id,id:receipt.artifactId},{material:true}):null;
    if (material&&material.artifact.approvedFor!==scope.roomKey) throw fault('PERMISSION_DENIED');
    return {ready:true,job,receipt,caption,material};
  }

  markFragment(scope,id,index,expectedParts = 1) {
    expect(Number.isInteger(expectedParts) && expectedParts >= 1 && expectedParts <= 2 && index < expectedParts);
    return this.db.transact(scope,'delivery/attempt',requestHash([id,index]),{id,index,expectedParts},state=>{
      const row=state.receipts?.[dictKey(id)], job=state.jobs?.[dictKey(row?.receipt.jobId)];
      if (!row||row.receipt.state!==(index===0?'reserved':'unknown')||!job||job.status!=='verified'||
          job.deadline<=this.now()||row.fragments.length!==index) throw fault('PERMISSION_DENIED');
      if (row.receipt.artifactId) {
        const artifact=state.artifacts?.[dictKey(row.receipt.artifactId)]?.artifact;
        if (!artifact||artifact.approvedFor!==scope.roomKey) throw fault('PERMISSION_DENIED');
        this.artifactJob(state,artifact);
      }
      if (row.expectedParts !== undefined && row.expectedParts !== expectedParts) throw fault('REVISION_CONFLICT');
      row.expectedParts = expectedParts;
      row.fragments.push({index,state:'unknown'});
      row.receipt={...row.receipt,state:'unknown'};
      return {marked:true};
    },()=>{throw fault('OUTCOME_UNKNOWN');});
  }

  recordFragment(scope,id,index,receiptId) {
    expect(token(receiptId));
    return this.db.transact(scope,'delivery/receipt',requestHash([id,index]),{id,index,receiptId},state=>{
      const row=state.receipts?.[dictKey(id)], fragment=row?.fragments[index];
      if (!fragment||row.receipt.state!=='unknown') throw fault('REVISION_CONFLICT');
      fragment.state='accepted';
      fragment.messageId=receiptId;
      row.receipt.messageIds=[...new Set([...row.receipt.messageIds,receiptId])];
      return {saved:true};
    });
  }

  settleDelivery(input) {
    shape(input,['scope','id','state','messageIds','reason']);
    const scope=scopeOf(input.scope), {id,messageIds,reason}=input;
    expect(token(id)&&['accepted','not_sent','unknown','cancelled'].includes(input.state)&&ids(messageIds,32)
      && (input.state==='accepted'?messageIds.length>0:!['not_sent','cancelled'].includes(input.state)||!messageIds.length)
      && (reason===undefined||safeText(reason,120)));
    return this.db.transact(scope,'delivery/settle',requestHash([id,input.state]),input,state=>{
      const row=state.receipts?.[dictKey(id)];
      if (!row) throw fault('PERMISSION_DENIED');
      const prior=row.receipt, job=state.jobs?.[dictKey(prior.jobId)];
      if (!['reserved','unknown'].includes(prior.state)||!prior.messageIds.every(value=>messageIds.includes(value))) {
        throw fault('REVISION_CONFLICT');
      }
      if (['not_sent','cancelled'].includes(input.state)&&prior.state==='unknown') throw fault('OUTCOME_UNKNOWN');
      if (input.state==='accepted'&&(!job||!['verified','delivered'].includes(job.status)||
        row.expectedParts !== undefined && messageIds.length !== row.expectedParts)) throw fault('REVISION_CONFLICT');
      const receipt={...prior,state:input.state,messageIds,...(reason?{reason:reason.trim()}:{})};
      row.receipt=receipt;
      return {receipt};
    },()=>({receipt:this.deliveryRecords(scope)[dictKey(id)].receipt}));
  }

  listDeliveries(input) {
    shape(input,['scope','jobId','limit','cursor']);
    const scope=scopeOf(input.scope);
    expect(optionalId(input.jobId));
    return page(Object.values(this.deliveryRecords(scope)).map(row=>row.receipt)
      .filter(row=>!input.jobId||row.jobId===input.jobId).reverse(),input,['delivery/list',scope,input.jobId??null]);
  }
}

module.exports={JobStore};
