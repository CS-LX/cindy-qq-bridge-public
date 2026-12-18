'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const {execFile} = require('node:child_process');
const {ScopedState, fault, expect, shape, token, millis, scopeOf, requestHash, page} = require('./scoped-state.cjs');
const {wrapWav} = require('./inbound-audio.cjs');

const LIMITS = Object.freeze({
  segmentMs:30_000, maxVideoMs:600_000, maxSegments:20, maxPages:24, maxBoxCount:40, queueSize:8,
});
const MAX_TOOL_OUTPUT = 4 * 1024 * 1024;
const ACTIVE = ['queued','running'];
const TERMINAL = ['completed','partial','failed','cancelled','expired'];
const START_TIMEOUT = 15_000;
const safeMime = {
  'video/mp4':'.mp4', 'application/pdf':'.pdf', 'text/plain':'.txt', 'image/png':'.png',
  'image/jpeg':'.jpg', 'image/gif':'.gif', 'image/webp':'.webp',
};
const limitation = code => Object.assign(Error(code),{mediaCode:code});
const index = value => JSON.stringify(value);
const idFor = (hash,...position) => requestHash([hash,...position]);
const seconds = ms => (ms / 1000).toFixed(3);
const confidenceOf = value => Number.isFinite(value) ? Math.max(0,Math.min(1,value)) : 0;

function clean(value, limit = 1500) {
  if (typeof value !== 'string') return '';
  return value.replace(/[\p{Cf}\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/gu,'')
    .replace(/(?:\b[A-Z]:[\\/]|\\\\|file:\/\/)[^\r\n"'<>]+/giu,'[本机路径]')
    .replace(/(^|[\s("'=：])\/(?:[\p{L}\p{N}_.-]+\/)+[^\s"'<>]+/gimu,'$1[本机路径]')
    .replace(/(?:token|password|api[_-]?key|secret|授权引用|grantRef)\s*[:=：]\s*[^\s"'<>]+/giu,'[受保护信息]')
    .trim().slice(0,limit).toWellFormed();
}

function executablePaths(tool) {
  if (process.platform !== 'win32' || !['pdftotext','pdftoppm','pdfinfo'].includes(tool)) return [tool];
  const pack = process.env.ProgramFiles ?? 'C:\\Program Files';
  const gitRoot = path.join(pack,'Git');
  return [...new Set([tool,
    ...[gitRoot,'C:\\msys64','C:\\msys2','C:\\'].map(root=>path.join(root,'ucrt64','bin',tool+'.exe'))])];
}

function execute(exe, args, {signal, maxBuffer, input, timeout}) {
  return new Promise((resolve,reject)=>{
    const process = execFile(exe,args,{signal,timeout,windowsHide:true,shell:false,maxBuffer,encoding:'buffer'},
      (error,stdout,stderr)=>{if(error) reject(error); else resolve({stdout,stderr});});
    process.stdin.on('error',()=>{});
    process.stdin.end(input);
  });
}

async function tool(name,args,{signal,run=execute,maxBuffer=MAX_TOOL_OUTPUT,input,timeout=START_TIMEOUT}={}) {
  signal?.throwIfAborted();
  for (const exe of executablePaths(name)) {
    try { return await run(exe,args,{signal,maxBuffer,input,timeout}); }
    catch (error) {
      signal?.throwIfAborted();
      if (error.code !== 'ENOENT') {
        if (error.killed || error.code === 'ETIMEDOUT') throw limitation('tool_timeout');
        throw limitation(error.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER' ? 'tool_output_limit' : name+'_failed');
      }
    }
  }
  throw limitation(name+'_unavailable');
}

const mediaInput = ['-nostdin','-threads','1','-filter_threads','1','-filter_complex_threads','1','-max_alloc','134217728','-protocol_whitelist','file,pipe'];
const firstVideo = ['-map','0:v:0','-an','-sn','-dn'];
const firstAudio = ['-map','0:a:0','-vn','-sn','-dn'];

async function probe(file, options) {
  const {stdout} = await tool('ffprobe',['-v','error','-max_alloc','134217728','-protocol_whitelist','file,pipe',
    '-show_entries','format=duration,start_time:stream=index,codec_type,duration,start_time:stream_disposition=attached_pic',
    '-of','json',file],{...options,maxBuffer:128*1024});
  let output;
  try { output=JSON.parse(stdout.toString('utf8')); }
  catch { throw limitation('video_probe_invalid'); }
  const streams=output?.streams;
  const video=Array.isArray(streams)&&streams.find(stream=>stream.codec_type==='video'&&!stream.disposition?.attached_pic);
  const duration=Number(output?.format?.duration ?? video?.duration);
  if (!video || !Number.isFinite(duration) || duration<=0) throw limitation('video_probe_invalid');
  const start=Number(output.format?.start_time ?? 0);
  return {durationMs:Math.ceil(duration*1_000),startMs:Number.isFinite(start)?Math.round(start*1_000):0,
    videoIndex:video.index,audio:streams.find(stream=>stream.codec_type==='audio')};
}

async function frameAt(file, at, probeData, options) {
  const {stdout,stderr}=await tool('ffmpeg',['-hide_banner','-v','info',...mediaInput,'-copyts','-ss',seconds(at),'-i',file,
    '-map','0:'+probeData.videoIndex,...firstVideo.slice(2),'-vf','scale=480:480:force_original_aspect_ratio=decrease,showinfo',
    '-frames:v','1','-c:v','png','-threads','1','-f','image2pipe','pipe:1'],{...options,maxBuffer:2*1024*1024});
  const match=/\bpts_time:(-?\d+(?:\.\d+)?)/u.exec(stderr.toString('utf8'));
  if (!stdout.length||!match) return null;
  return {at:Math.round(Number(match[1])*1_000)-probeData.startMs,bytes:stdout,mime:'image/png'};
}

function pcmMissing(pcm, fromMs, toMs, offsetMs) {
  const step=1600, samples=Math.floor(pcm.length/2), ranges=[];
  let start=null;
  for (let at=0;at<samples;at+=step) {
    const end=Math.min(samples,at+step);
    let power=0;
    for (let i=at;i<end;i++) power+=pcm.readInt16LE(i*2)**2;
    const silent=Math.sqrt(power/(end-at))<104;
    if (silent&&start===null) start=at;
    if (!silent&&start!==null) { ranges.push([start,at]); start=null; }
  }
  if (start!==null) ranges.push([start,samples]);
  const missing=[];
  if (!samples) return {missing:['audio_coverage_gap'],hasSpeech:false};
  if (offsetMs>100 || offsetMs+samples/16+100<toMs-fromMs) missing.push('audio_coverage_gap');
  if (ranges.length===1&&ranges[0][0]===0&&ranges[0][1]===samples) missing.push('audio_silent');
  else for (const [first,last] of ranges.filter(([first,last])=>last-first>=3200).slice(0,5)) {
    missing.push('silence:'+Math.round(fromMs+offsetMs+first/16)+'-'+Math.min(toMs,Math.round(fromMs+offsetMs+last/16)));
  }
  return {missing,hasSpeech:!missing.includes('audio_silent')};
}

async function analyzeVideo(file, sourceHash, options) {
  const info=await probe(file,options);
  const {segmentMs,maxSegments,maxVideoMs}=options.limits;
  const end=Math.min(info.durationMs,maxVideoMs,segmentMs*maxSegments);
  const capped=end<info.durationMs;
  const items=[];
  for (let fromMs=0;fromMs<end;fromMs+=segmentMs) {
    options.signal.throwIfAborted();
    const toMs=Math.min(end,fromMs+segmentMs), span=toMs-fromMs;
    const frames=[],missing=[];
    for (const at of new Set([fromMs,fromMs+Math.floor(span/2)])) {
      try {
        const frame=await frameAt(file,at,info,options);
        if (frame&&frame.at>=fromMs&&frame.at<toMs&&!frames.some(row=>row.at===frame.at)) frames.push(frame);
      } catch (error) {
        if (error.mediaCode==='ffmpeg_unavailable') throw error;
        options.signal.throwIfAborted();
        missing.push('frame_decode_failed');
      }
    }
    if (!frames.length) missing.push('frames_unavailable');
    let audio;
    if (!info.audio) missing.push('audio_track_missing');
    else {
      const audioStart=Math.max(0,Math.round((Number(info.audio.start_time)||0)*1_000)-info.startMs);
      try {
        const {stdout:pcm}=await tool('ffmpeg',['-v','error',...mediaInput,'-ss',seconds(fromMs),'-i',file,
          '-t',seconds(span),...firstAudio,'-ac','1','-ar','16000','-c:a','pcm_s16le','-f','s16le','pipe:1'],
        {...options,maxBuffer:2*1024*1024});
        const measured=pcmMissing(pcm,fromMs,toMs,Math.max(0,audioStart-fromMs));
        missing.push(...measured.missing);
        if (measured.hasSpeech) {
          audio={bytes:wrapWav(pcm),mime:'audio/wav'};
          missing.push('speaker_unknown');
        }
      } catch (error) {
        options.signal.throwIfAborted();
        if (error.mediaCode==='ffmpeg_unavailable') throw error;
        missing.push('audio_decode_failed');
      }
    }
    let summary='',transcript,confidence=0;
    if (options.video && (frames.length||audio)) {
      try {
        const inferred=await abortable(options.video({frames,audio,fromMs,toMs,sourceHash,signal:options.signal}),options.signal);
        options.signal.throwIfAborted();
        confidence=confidenceOf(inferred?.confidence);
        summary=frames.length?clean(inferred?.summary,700):'';
        transcript=audio?clean(inferred?.transcript,1000):'';
        if (confidence<0.65) missing.push('low_confidence');
      } catch {
        options.signal.throwIfAborted();
        missing.push('video_adapter_failed');
      }
    }
    if (!summary) missing.push('visual_analysis_unavailable');
    if (!transcript&&audio) missing.push('transcription_unavailable');
    if (capped&&toMs===end) missing.push('coverage_limit');
    items.push({id:idFor(sourceHash,fromMs,toMs),sourceHash,fromMs,toMs,frameMs:frames.map(frame=>frame.at),
      ...(transcript?{transcript}:{}),summary,confidence,missing:[...new Set(missing)]});
  }
  if (!items.some(item=>item.frameMs.length)) throw limitation('video_frames_unreadable');
  return {items,coverage:{durationMs:info.durationMs,coveredMs:end},reason:capped?'coverage_limit':null};
}

function abortable(pending, signal) {
  return new Promise((resolve,reject)=>{
    const abort=()=>reject(signal.reason);
    if (signal.aborted) { abort(); return; }
    signal.addEventListener('abort',abort,{once:true});
    Promise.resolve(pending).then(resolve,reject).finally(()=>signal.removeEventListener('abort',abort));
  });
}

function documentBox(box, width, height) {
  if (![box?.x,box?.y,box?.w,box?.h].every(Number.isFinite)) return null;
  const x=confidenceOf(box.x/width), y=confidenceOf(box.y/height);
  const w=confidenceOf((box.x+box.w)/width)-x, h=confidenceOf((box.y+box.h)/height)-y;
  return w>0&&h>0?{x,y,w,h}:null;
}

function tsvEvidence(tsv) {
  let width=0,height=0;
  const words=[],boxes=[], scores=[];
  for (const line of tsv.split(/\r?\n/u).slice(1)) {
    const [level,,,,,,left,top,w,h,confidence,...text]=line.split('\t');
    if (level==='1') { width=Number(w);height=Number(h); }
    if (level!=='5'||!text.join('\t').trim()||Number(confidence)<0) continue;
    words.push(text.join('\t'));
    boxes.push({x:Number(left),y:Number(top),w:Number(w),h:Number(h)});
    scores.push(Number(confidence)/100);
  }
  return {text:words.join(' '),boxes,width,height,confidence:scores.length?scores.reduce((sum,value)=>sum+value,0)/scores.length:0};
}

async function nativeOcr({mime, bytes, page, file, options}) {
  let image=bytes;
  if (mime==='application/pdf') {
    try { await tool('tesseract',['--version'],{...options,maxBuffer:64*1024}); }
    catch (error) { if(error.mediaCode==='tesseract_unavailable') throw limitation('ocr_engine_unavailable'); throw error; }
    try {
      const result=await tool('pdftoppm',['-f',String(page),'-l',String(page),'-singlefile','-scale-to','1600','-png',file],options);
      image=result.stdout;
    } catch (error) {
      if(error.mediaCode==='pdftoppm_unavailable') throw limitation('pdf_renderer_unavailable');
      throw error;
    }
  }
  try {
    const result=await tool('tesseract',['stdin','stdout','tsv'],{...options,input:image});
    return tsvEvidence(result.stdout.toString('utf8'));
  } catch (error) {
    if(error.mediaCode==='tesseract_unavailable') throw limitation('ocr_engine_unavailable');
    throw error;
  }
}

async function ocrMissing(file, mime, bytes, pageNumber, options) {
  const missing=[];
  let captured;
  try {
    const source={bytes,mime,page:pageNumber,sourceHash:options.sourceHash,signal:options.signal};
    captured=options.ocr?await abortable(options.ocr(source),options.signal):
      await nativeOcr({...source,file,options});
    options.signal.throwIfAborted();
  } catch (error) {
    options.signal.throwIfAborted();
    const reason=options.ocr?'ocr_adapter_failed':error.mediaCode??'ocr_engine_unavailable';
    return {text:'',confidence:0,boxes:[],missing:[reason]};
  }
  const text=clean(captured?.text), confidence=confidenceOf(captured?.confidence);
  if (!text) missing.push('text_unavailable');
  if (confidence<0.65) missing.push('low_confidence');
  const width=Number.isFinite(captured?.width)&&captured.width>0?captured.width:1;
  const height=Number.isFinite(captured?.height)&&captured.height>0?captured.height:1;
  const boxes=Array.isArray(captured?.boxes)?
    captured.boxes.slice(0,options.limits.maxBoxCount).map(box=>documentBox(box,width,height)).filter(Boolean):[];
  return {text,confidence,boxes,missing};
}

async function pdfPages(file, options) {
  const {maxPages}=options.limits;
  const {stdout}=await tool('pdftotext',['-f','1','-l',String(maxPages+1),'-layout','-enc','UTF-8',file,'-'],options);
  const pages=stdout.toString('utf8').replace(/^\uFEFF/u,'').split('\f');
  if (pages.length>1&&!pages.at(-1).trim()) pages.pop();
  return {pages:pages.slice(0,maxPages),capped:pages.length>maxPages};
}

async function analyzeDocument(file, mime, bytes, sourceHash, options) {
  const source=mime==='application/pdf'?await pdfPages(file,options):
    mime==='text/plain'?{pages:new TextDecoder('utf-8',{fatal:true}).decode(bytes).split('\f'),capped:false}:
      {pages:[''],capped:false};
  const capped=source.capped||source.pages.length>options.limits.maxPages;
  const pages=source.pages.slice(0,options.limits.maxPages);
  const items=[];
  for (const [i,raw] of pages.entries()) {
    options.signal.throwIfAborted();
    const page=i+1, embedded=clean(raw);
    const record=embedded?{text:embedded,confidence:1,boxes:[],missing:[]}:
      mime==='text/plain'?{text:'',confidence:0,boxes:[],missing:['text_unavailable']}:
        await ocrMissing(file,mime,bytes,page,{...options,sourceHash});
    if (capped&&i===pages.length-1) record.missing.push('page_limit');
    if (embedded&&raw.trim().length>1500) record.missing.push('text_limit');
    items.push({page,sourceHash,...record});
  }
  return {items,coverage:{processedPages:items.length,sourcePages:capped?null:items.length},reason:capped?'page_limit':null};
}

class DeepMedia {
  constructor(root,jobs,{now=Date.now,run,ocr,video,limits={}}={}) {
    this.db=new ScopedState(path.join(root,'deep-media'));
    this.jobs=jobs;
    this.now=now;
    this.options={run,ocr,video,limits:Object.fromEntries(Object.entries(LIMITS).map(([name,value])=>[
      name,Number.isInteger(limits[name])&&limits[name]>0?Math.min(value,limits[name]):value,
    ]))};
    this.waiting=[];
    this.live=new Map();
    this.wake=null;
    this.running=null;
    this.closed=false;
  }

  queueKey(scope,jobId) { return requestHash([scope,jobId]); }
  row(scope,jobId) { return this.db.load(scope).state.mediaJobs?.[index(jobId)]; }

  analyze(input) {
    shape(input,['scope','jobId','inputArtifactId','kind','requestId','deadline']);
    const scope=scopeOf(input.scope), {jobId,inputArtifactId,kind,deadline}=input;
    expect(token(jobId)&&token(inputArtifactId)&&['video','ocr'].includes(kind)&&millis(deadline));
    const key=this.queueKey(scope,jobId);
    const accepted=this.db.transact(scope,'media/analyze',input.requestId,input,state=>{
      if (this.closed) throw fault('CAPABILITY_UNAVAILABLE');
      const details=this.jobs.analysisArtifact(scope,jobId,inputArtifactId,kind);
      if (deadline>details.job.deadline) throw fault('PERMISSION_DENIED');
      const inputMime=details.artifact.mime;
      if (!Object.hasOwn(safeMime,inputMime)||((kind==='video')!==(inputMime==='video/mp4'))) throw fault('INVALID_INPUT');
      const rows=state.mediaJobs??={}, prior=rows[index(jobId)];
      if (prior) {
        if (prior.inputArtifactId!==inputArtifactId||prior.kind!==kind||prior.deadline!==deadline||
            prior.sourceHash!==details.artifact.sha256) throw fault('IDEMPOTENCY_CONFLICT');
        return {accepted:true,jobId};
      }
      const expires=Math.min(deadline,details.artifact.expiresAt);
      if (expires<=this.now()) throw fault('INVALID_INPUT');
      const sourceHash=details.artifact.sha256;
      const cacheKey=requestHash([sourceHash,kind,this.options.limits]);
      const shared=state.mediaCache?.[cacheKey];
      if (!shared&&this.live.size>=this.options.limits.queueSize) throw fault('BUDGET_EXCEEDED');
      rows[index(jobId)]={jobId,inputArtifactId,kind,deadline,expires,sourceHash,cacheKey,
        status:shared?.status??'queued',reason:shared?.reason??null,
        ...(shared?{coverage:shared.coverage}:{}),createdAt:this.now()};
      return {accepted:true,jobId};
    });
    const row=this.row(scope,jobId);
    if (ACTIVE.includes(row.status)&&!this.live.has(key)&&!this.closed) {
      if (row.expires<=this.now()) this.complete(scope,jobId,'expired','deadline_exceeded');
      else if(this.live.size<this.options.limits.queueSize) this.enqueue(scope,row,key);
    }
    return accepted;
  }

  enqueue(scope,row,key) {
    const controller=new AbortController(), entry={scope,jobId:row.jobId,key,controller};
    const remaining=row.expires-this.now();
    entry.timer=setTimeout(()=>{
      try { this.complete(scope,row.jobId,'expired','deadline_exceeded'); }
      finally {
        controller.abort(limitation('deadline_exceeded'));
        this.retire(entry);
      }
    },Math.min(remaining,0x7fffffff));
    entry.timer.unref();
    this.live.set(key,entry);
    this.waiting.push(entry);
    this.kick();
  }

  kick() {
    if (this.closed||this.running||this.wake||!this.waiting.length) return;
    this.wake=setImmediate(()=>{
      this.wake=null;
      const entry=this.waiting.shift();
      if (!entry) return;
      this.running=entry;
      this.process(entry).catch(()=>{}).finally(()=>{
        this.retire(entry);
        this.running=null;
        this.kick();
      });
    });
  }

  retire(entry) {
    clearTimeout(entry.timer);
    this.live.delete(entry.key);
    if (this.running!==entry) this.waiting=this.waiting.filter(item=>item!==entry);
  }

  cancel(input) {
    shape(input,['scope','jobId','requestId']);
    const scope=scopeOf(input.scope), {jobId}=input;
    expect(token(jobId));
    this.requireJob(scope,jobId);
    const result=this.db.transact(scope,'media/cancel',input.requestId,input,state=>{
      const row=state.mediaJobs?.[index(jobId)];
      if (!row) throw fault('PERMISSION_DENIED');
      if (ACTIVE.includes(row.status)) {
        row.status='cancelled';
        row.reason='cancelled';
      }
      return {status:row.status};
    });
    const entry=this.live.get(this.queueKey(scope,jobId));
    if (entry&&result.status==='cancelled') {
      entry.controller.abort(limitation('cancelled'));
      this.retire(entry);
    }
    return result;
  }

  requireJob(scope,jobId) {
    const {job}=this.jobs.getJob({scope,id:jobId});
    if (!job) throw fault('PERMISSION_DENIED');
    return job;
  }

  complete(scope,jobId,status,reason,result) {
    return this.db.transact(scope,'media/outcome',requestHash([jobId,status]),{jobId,status,reason},state=>{
      const row=state.mediaJobs?.[index(jobId)];
      if (!row||TERMINAL.includes(row.status)) return {};
      if (this.now()>=row.expires) { status='expired';reason='deadline_exceeded';result=undefined; }
      row.status=status;
      row.reason=reason;
      if (result) {
        row.coverage=result.coverage;
        (state.mediaCache??={})[row.cacheKey]={items:result.items,coverage:result.coverage,status,reason};
      }
      return {};
    });
  }

  async process(entry) {
    const {scope,jobId,controller}=entry, {signal}=controller;
    let directory, file;
    try {
      signal.throwIfAborted();
      const row=this.row(scope,jobId);
      if (!row||TERMINAL.includes(row.status)) return;
      this.db.transact(scope,'media/start',requestHash([jobId,row.createdAt]),{jobId},state=>{
        state.mediaJobs[index(jobId)].status='running';
        return {};
      });
      const cached=this.db.load(scope).state.mediaCache?.[row.cacheKey];
      if (cached) {
        this.complete(scope,jobId,cached.status,cached.reason,cached);
        return;
      }
      const {artifact,bytes}=await this.jobs.readAnalysisArtifact(scope,jobId,row.inputArtifactId,row.kind,signal);
      signal.throwIfAborted();
      const temp=require('node:os').tmpdir();
      directory=await fs.mkdtemp(path.join(temp,'qq-deep-media-'));
      file=path.join(directory,'source'+safeMime[artifact.mime]);
      await fs.writeFile(file,bytes,{flag:'wx',mode:0o600,signal});
      const options={...this.options,signal};
      const result=row.kind==='video'?await analyzeVideo(file,row.sourceHash,options):
        await analyzeDocument(file,artifact.mime,bytes,row.sourceHash,options);
      signal.throwIfAborted();
      this.jobs.analysisArtifact(scope,jobId,row.inputArtifactId,row.kind);
      const incomplete=result.items.some(item=>item.missing.length);
      this.complete(scope,jobId,result.reason||incomplete?'partial':'completed',result.reason??(incomplete?'evidence_incomplete':null),result);
    } catch (error) {
      if (!signal.aborted) this.complete(scope,jobId,'failed',error.mediaCode??
        (error.code==='PERMISSION_DENIED'?'authorization_changed':'analysis_failed'));
    } finally {
      if (file) await fs.rm(file,{force:true}).catch(()=>{});
      if (directory) await fs.rmdir(directory).catch(()=>{});
    }
  }

  results(input) {
    shape(input,['scope','jobId','limit','cursor']);
    const scope=scopeOf(input.scope), {jobId}=input;
    expect(token(jobId));
    const job=this.requireJob(scope,jobId);
    const {state}=this.db.load(scope), row=state.mediaJobs?.[index(jobId)];
    if (!row) throw fault('PERMISSION_DENIED');
    const expired=ACTIVE.includes(row.status)&&row.expires<=this.now();
    const revoked=['cancelled','cancel_requested','failed'].includes(job.status);
    const status=revoked?'cancelled':expired?'expired':row.status;
    const result=['completed','partial'].includes(status)?state.mediaCache?.[row.cacheKey]:null;
    return {...page(result?.items??[],input,['media/results',scope,jobId]),
      status,reason:revoked?'authorization_changed':expired?'deadline_exceeded':row.reason,coverage:result?.coverage??null};
  }

  close() {
    this.closed=true;
    clearImmediate(this.wake);
    for (const entry of this.live.values()) {
      entry.controller.abort(limitation('worker_stopped'));
      this.retire(entry);
    }
  }
}

module.exports={DeepMedia,LIMITS};
