'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const os=require('node:os');
const {createHash}=require('node:crypto');
const {execFileSync,execFile}=require('node:child_process');
const {setTimeout:delay}=require('node:timers/promises');
process.env.QQ_BRIDGE_NO_AUTOSTART='1';
const {createWorker}=require('../node/worker.cjs');
delete process.env.QQ_BRIDGE_NO_AUTOSTART;

const scope={selfId:'42',bindingId:'binding',botId:'friend',roomKey:'group:123'};
const other={...scope,roomKey:'group:456'};
const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jQpUAAAAASUVORK5CYII=','base64');
const digest=bytes=>createHash('sha256').update(bytes).digest('hex');

function temp(t) {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'qq-batch3-'));
  t.after(()=>{
    assert.equal(path.dirname(fs.realpathSync(dir)),fs.realpathSync(os.tmpdir()));
    fs.rmSync(dir,{recursive:true,force:true});
  });
  return dir;
}

function fixture(t,options={},directory=temp(t)) {
  const lines=[];
  const worker=createWorker({home:directory,dataDir:directory,deepMediaOptions:options,write:line=>lines.push(JSON.parse(line))});
  t.after(()=>worker.close());
  worker.methods.config({autoConnect:false,ownerUins:['18'],groupPolicies:{123:{mode:'mention'},456:{mode:'mention'}}});
  let nextId=0;
  async function rpc(method,params) {
    const id=++nextId;
    await worker.rpc(JSON.stringify({jsonrpc:'2.0',method,params,id}));
    const row=lines.find(line=>line.id===id);
    if(row.error) throw Object.assign(Error(row.error.message),{code:row.error.data?.code});
    return row.result;
  }
  return {rpc,directory,worker};
}

async function makeInput(rpc,id,file,{lane=scope,mime='image/png',kind='ocr',name='scan.png',keep=90_000}={}) {
  const at=Date.now()-1;
  let job={id,scope:lane,revision:0,requestId:id+'-initial',kind,backend:'orca',hostTaskId:null,hostRunId:null,
    status:'pending_review',progress:null,updatedAt:at,deadline:at+120_000,evidenceRefs:[],artifactIds:[],
    origin:{...lane,eventId:id+'-origin',senderId:'18',messageId:'100',at,routeKey:'qq:'+lane.roomKey}};
  for(const [status,hostTaskId] of [['pending_review',null],['approved',null],['submitted','real-task-'+id]]) {
    ({job}=await rpc('job/put',{scope:lane,requestId:id+'-'+status,expectedRevision:job.revision,job:{...job,status,hostTaskId}}));
  }
  const artifact={id:'artifact-'+id,scope:lane,jobId:id,originTaskId:job.hostTaskId,grantRef:'authority-'+id,sha256:digest(file),
    mime,bytes:file.length,name,expiresAt:at+keep};
  for(let offset=0;offset<file.length;offset+=120_000) {
    await rpc('artifact/stage',{scope:lane,artifact,offset,base64:file.subarray(offset,offset+120_000).toString('base64')});
  }
  await rpc('artifact/register',{scope:lane,artifact,requestId:id+'-artifact',expectedRevision:0});
  return {scope:lane,jobId:id,inputArtifactId:artifact.id,kind,requestId:id+'-analyze',deadline:at+keep};
}

async function done(rpc,input,timeout=15_000) {
  const until=Date.now()+timeout;
  while(Date.now()<until) {
    const value=await rpc('media/results',{scope:input.scope,jobId:input.jobId,limit:50});
    if(!['queued','running'].includes(value.status)) return value;
    await delay(15);
  }
  assert.fail('media task did not finish');
}

function pdfSample() {
  const content='BT /F1 18 Tf 15 65 Td (Embedded fixture) Tj ET';
  const image='q 60 0 0 45 15 15 cm BI /W 1 /H 1 /BPC 8 /CS /G /F /AHx ID ff> EI Q';
  const stream=s=>'<< /Length '+Buffer.byteLength(s)+' >>\nstream\n'+s+'\nendstream';
  const objects=[
    '<< /Type /Catalog /Pages 2 0 R >>','<< /Type /Pages /Kids [3 0 R 4 0 R 5 0 R] /Count 3 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 220 80] /Resources << /Font << /F1 8 0 R >> >> /Contents 6 0 R >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 220 80] /Contents 7 0 R >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 220 80] /Resources << /Font << /F1 8 0 R >> >> /Contents 6 0 R >>',
    stream(content),stream(image),'<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ];
  let data='%PDF-1.5\n', offsets=[];
  for (const [i,obj] of objects.entries()) {
    offsets.push(Buffer.byteLength(data));
    data+=(i+1)+' 0 obj\n'+obj+'\nendobj\n';
  }
  const start=Buffer.byteLength(data);
  return Buffer.from(data+'xref\n0 '+(offsets.length+1)+'\n0000000000 65535 f \n'+
    offsets.map(n=>String(n).padStart(10,'0')+' 00000 n \n').join('')+
    'trailer\n<< /Size '+(offsets.length+1)+' /Root 1 0 R >>\nstartxref\n'+start+'\n%%EOF\n');
}

test('the media queue leaves text inbox and RPC responsive, cancellation discards late evidence',async t=>{
  let started,finish,aborted=false;
  const ready=new Promise(resolve=>{started=resolve;});
  const {rpc}=fixture(t,{ocr({signal}) {
    signal.addEventListener('abort',()=>{aborted=true;},{once:true});
    started();
    return new Promise(resolve=>{finish=resolve;});
  }});
  const input=await makeInput(rpc,'cancel',png);
  await assert.rejects(rpc('media/analyze',{...input,path:'forbidden'}),{code:'INVALID_INPUT'});
  assert.deepEqual(await rpc('media/analyze',input),{accepted:true,jobId:'cancel'});
  await ready;
  await rpc('sandbox/inject',{roomKey:'group:123',senderId:'18',text:'普通群聊继续'});
  const inbox=await rpc('inbox',{});
  assert.equal(inbox[0].text,'普通群聊继续');
  assert.equal((await rpc('media/results',{scope,jobId:input.jobId})).status,'running');
  await assert.rejects(rpc('media/results',{scope:other,jobId:input.jobId}),{code:'PERMISSION_DENIED'});
  const cancel={scope,jobId:input.jobId,requestId:'cancel-request'};
  assert.deepEqual(await Promise.all([rpc('media/cancel',cancel),rpc('media/cancel',cancel)]),[{status:'cancelled'},{status:'cancelled'}]);
  assert.equal(aborted,true);
  finish({text:'迟到结果不能写入',confidence:1});
  await delay(30);
  assert.deepEqual(await rpc('media/results',{scope,jobId:input.jobId}),{
    items:[],nextCursor:null,status:'cancelled',reason:'cancelled',coverage:null,
  });
});

test('real ffprobe and ffmpeg extract half-open frames and mark a truncated silent-trackless video',async t=>{
  const dir=temp(t);
  const file=path.join(dir,'test-video.mp4');
  execFileSync('ffmpeg',['-hide_banner','-loglevel','error','-f','lavfi','-i','testsrc=size=96x64:rate=12','-t','3',
    '-c:v','mpeg4','-pix_fmt','yuv420p','-threads','1',file],{windowsHide:true,timeout:10_000});
  const {rpc}=fixture(t,{limits:{segmentMs:1_000,maxSegments:2}},dir);
  const input=await makeInput(rpc,'video',fs.readFileSync(file),{mime:'video/mp4',kind:'video',name:'video.mp4'});
  await rpc('media/analyze',input);
  const result=await done(rpc,input);
  assert.equal(result.status,'partial');
  assert.equal(result.reason,'coverage_limit');
  assert.deepEqual(result.coverage,{durationMs:3000,coveredMs:2000});
  assert.deepEqual(result.items.map(({fromMs,toMs})=>[fromMs,toMs]),[[0,1000],[1000,2000]]);
  for(const segment of result.items) {
    assert.ok(segment.frameMs.length>=1);
    assert.ok(segment.frameMs.every(time=>time>=segment.fromMs&&time<segment.toMs));
    assert.ok(segment.missing.includes('audio_track_missing'));
    assert.equal(Object.hasOwn(segment,'transcript'),false);
  }
  assert.ok(result.items[1].missing.includes('coverage_limit'));
});

test('local pdftotext reads embedded text and gives blank PDF pages to the OCR adapter',async t=>{
  let calls=0;
  const {rpc}=fixture(t,{limits:{maxPages:2},ocr({bytes,page,mime,signal}) {
    assert.equal(page,2);
    assert.equal(mime,'application/pdf');
    assert.equal(bytes.subarray(0,4).toString(),'%PDF');
    assert.equal(signal.aborted,false);
    calls++;
    return {text:'未嵌入的第二页',confidence:.9,width:100,height:50,boxes:[{x:20,y:5,w:50,h:20}]};
  }});
  const input=await makeInput(rpc,'pdf',pdfSample(),{mime:'application/pdf',name:'fixture.pdf'});
  await rpc('media/analyze',input);
  const result=await done(rpc,input);
  assert.equal(result.reason,'page_limit');
  assert.equal(calls,1);
  assert.match(result.items[0].text,/Embedded fixture/u);
  assert.equal(result.items[1].text,'未嵌入的第二页');
  assert.deepEqual(result.items.map(item=>item.page),[1,2]);
  assert.deepEqual(result.items[1].boxes.map(box=>Object.values(box).map(n=>Math.round(n*100)/100)),[[.2,.1,.5,.4]]);
  assert.ok(result.items[1].missing.includes('page_limit'));
  const page=await rpc('media/results',{scope,jobId:'pdf',limit:1});
  const tail=await rpc('media/results',{scope,jobId:'pdf',limit:1,cursor:page.nextCursor});
  assert.equal(tail.items[0].page,2);
  assert.doesNotMatch(JSON.stringify(result),/authority-|grantRef|qq-deep-media/u);
});

test('scan-image evidence is bounded, normalized and reused by source hash within the same scope only',async t=>{
  let calls=0;
  const options={ocr(){
    calls++;
    return {text:'模糊字 C:\\Users\\fixture\\secret.png grantRef=private-proof',confidence:.4,
      width:100,height:100,boxes:[{x:-10,y:20,w:25,h:300},{x:10,y:10,w:-5,h:10}],
      grantRef:'ignored'};
  }};
  const {rpc,directory,worker}=fixture(t,options);
  const input=await makeInput(rpc,'first',png);
  await rpc('media/analyze',input);
  await rpc('media/analyze',input);
  await assert.rejects(rpc('media/analyze',{...input,deadline:input.deadline-1}),{code:'IDEMPOTENCY_CONFLICT'});
  const original=await done(rpc,input);
  const item=original.items[0];
  assert.equal(item.page,1);
  assert.equal(item.sourceHash,digest(png));
  assert.deepEqual(item.boxes,[{x:0,y:.2,w:.15,h:.8}]);
  assert.ok(item.missing.includes('low_confidence'));
  assert.doesNotMatch(JSON.stringify(original),/private-proof|Users|grantRef|secret\.png/u);
  const same=await makeInput(rpc,'second',png);
  await rpc('media/analyze',same);
  assert.equal(calls,1);
  assert.deepEqual((await done(rpc,same)).items,original.items);
  await assert.rejects(rpc('media/analyze',{...same,scope:other,requestId:'cross'}),{code:'PERMISSION_DENIED'});
  const sibling=await makeInput(rpc,'elsewhere',png,{lane:other});
  await rpc('media/analyze',sibling);
  await done(rpc,sibling);
  assert.equal(calls,2);
  worker.close();
  const reopened=fixture(t,options,directory);
  assert.deepEqual(await reopened.rpc('media/results',{scope,jobId:same.jobId,limit:50}),original);
  await reopened.rpc('media/analyze',same);
  assert.equal(calls,2);
});

test('missing OCR has an explicit page result, and pure text needs no OCR',async t=>{
  const {rpc}=fixture(t,{run(exe) {
    assert.match(path.basename(exe),/^tesseract(?:\.exe)?$/u);
    throw Object.assign(Error('tool unavailable'),{code:'ENOENT'});
  }});
  const scan=await makeInput(rpc,'missing-ocr',png);
  await rpc('media/analyze',scan);
  const result=await done(rpc,scan);
  assert.deepEqual(result.items,[{page:1,sourceHash:digest(png),text:'',confidence:0,boxes:[],missing:['ocr_engine_unavailable']}]);
  const text=await makeInput(rpc,'text',Buffer.from('公开的第一段'),{mime:'text/plain',name:'source.txt'});
  await rpc('media/analyze',text);
  const plain=await done(rpc,text);
  assert.equal(plain.status,'completed');
  assert.equal(plain.items[0].text,'公开的第一段');
});

test('cancel and deadline both terminate an in-flight child and prevent queued work from running late',async t=>{
  const childStarts=[],childExits=[];
  const {rpc}=fixture(t,{
    run(_exe,_args,{signal}) {
      return new Promise((resolve,reject)=>{
        const child=execFile(process.execPath,['-e','setInterval(()=>{},1000)'],{windowsHide:true,signal},
          (error,stdout,stderr)=>error?reject(error):resolve({stdout,stderr}));
        childStarts.push(child.pid);
        child.once('exit',()=>childExits.push(child.pid));
      });
    },
  });
  const manual=await makeInput(rpc,'manual-child',png);
  await rpc('media/analyze',manual);
  for(let count=0;count<100&&!childStarts.length;count++) await delay(5);
  assert.equal(childStarts.length,1);
  const queued=await makeInput(rpc,'queued',png);
  await rpc('media/analyze',queued);
  assert.equal((await rpc('media/results',{scope,jobId:queued.jobId})).status,'queued');
  await rpc('media/cancel',{scope,jobId:queued.jobId,requestId:'cancel-queued'});
  await rpc('media/cancel',{scope,jobId:manual.jobId,requestId:'cancel-child'});
  assert.equal((await done(rpc,queued)).status,'cancelled');
  const timeout=await makeInput(rpc,'deadline-child',png);
  await rpc('media/analyze',{...timeout,deadline:Date.now()+550});
  const final=await done(rpc,timeout);
  assert.equal(final.status,'expired');
  assert.equal(final.reason,'deadline_exceeded');
  assert.deepEqual(final.items,[]);
  for(let count=0;count<100&&childExits.length<2;count++) await delay(5);
  assert.equal(childStarts.length,2);
  assert.deepEqual(childExits.toSorted(),childStarts.toSorted());
});

test('real ffmpeg detects silence on an existing audio stream and reports corrupt media without evidence',async t=>{
  const dir=temp(t), file=path.join(dir,'silence.mp4');
  execFileSync('ffmpeg',['-hide_banner','-loglevel','error','-f','lavfi','-i','color=color=blue:size=64x64:rate=10',
    '-f','lavfi','-i','anullsrc=r=16000:cl=mono','-t','1','-threads','1','-c:v','mpeg4','-c:a','aac',file],
    {windowsHide:true,timeout:10_000});
  const {rpc}=fixture(t,{},dir);
  const real=await makeInput(rpc,'quiet',fs.readFileSync(file),{mime:'video/mp4',kind:'video',name:'quiet.mp4'});
  await rpc('media/analyze',real);
  assert.ok((await done(rpc,real)).items[0].missing.includes('audio_silent'));
  const broken=await makeInput(rpc,'corrupt',Buffer.from('0000ftypisom0000'),{mime:'video/mp4',kind:'video',name:'broken.mp4'});
  await rpc('media/analyze',broken);
  const fail=await done(rpc,broken);
  assert.equal(fail.status,'failed');
  assert.equal(fail.reason,'ffprobe_failed');
  assert.deepEqual(fail.items,[]);
});
