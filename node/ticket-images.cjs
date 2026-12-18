'use strict';

const fs=require('node:fs');
const path=require('node:path');
const {createHash}=require('node:crypto');
const {crc32}=require('node:zlib');
const {atomicWrite}=require('./session-buffer.cjs');
const {scopeOf,requestHash,expect,fault}=require('./scoped-state.cjs');

const maxBytes=2*1024*1024, maxDisk=96*1024*1024, ttl=86400000, chunk=65536;
const keyPattern=/^[a-f0-9-]{36}$/u;
const sha=data=>createHash('sha256').update(data).digest('hex');
const maxPixels=16000000;
const dimensions=(w,h)=>expect(w>0&&h>0&&w<=8192&&h<=8192&&w*h<=maxPixels);

// Remove descriptive, textual and device metadata from delivered copies.
// The retained bytes are also the bytes shown to the reviewer.
function sanitize(bytes){
  expect(bytes.length>20&&bytes.length<=maxBytes);
  if(bytes.subarray(0,8).equals(Buffer.from('89504e470d0a1a0a','hex'))){
    let pos=8, started=false, ended=false, data=false;
    const parts=[bytes.subarray(0,8)];
    const keep=new Set(['IHDR','PLTE','IDAT','IEND','tRNS','gAMA','sRGB','cHRM']);
    while(pos+12<=bytes.length){
      const size=bytes.readUInt32BE(pos), kind=bytes.toString('ascii',pos+4,pos+8), end=pos+size+12;
      expect(end<=bytes.length&&/^[A-Za-z]{4}$/u.test(kind)&&!ended&&(!/^[A-Z]/u.test(kind)||keep.has(kind)));
      expect(bytes.readUInt32BE(end-4)===crc32(bytes.subarray(pos+4,end-4)));
      if(!started){
        expect(kind==='IHDR'&&size===13);
        dimensions(bytes.readUInt32BE(pos+8),bytes.readUInt32BE(pos+12));started=true;
      }else expect(kind!=='IHDR');
      if(kind==='IDAT'&&size)data=true;
      if(kind==='IEND'){expect(!size&&end===bytes.length);ended=true;}
      if(keep.has(kind))parts.push(bytes.subarray(pos,end));
      pos=end;
    }
    expect(ended&&data);
    return {mime:'image/png',bytes:Buffer.concat(parts)};
  }
  if(bytes[0]===255&&bytes[1]===216&&bytes.at(-2)===255&&bytes.at(-1)===217){
    let pos=2, dimensionsSeen=false, scans=0;
    const parts=[bytes.subarray(0,2)];
    while(pos+1<bytes.length){
      const start=pos;
      expect(bytes[pos++]===255);
      while(bytes[pos]===255)pos++;
      const kind=bytes[pos++];
      if(kind===217){expect(pos===bytes.length&&dimensionsSeen&&scans>0);parts.push(bytes.subarray(start,pos));return {mime:'image/jpeg',bytes:Buffer.concat(parts)};}
      expect(pos+2<=bytes.length&&kind!==216&&kind!==0&&!(kind>=208&&kind<=215));
      const size=bytes.readUInt16BE(pos), end=pos+size;
      expect(size>=2&&end<=bytes.length);
      if([192,193,194].includes(kind)){
        expect(size>=8&&!dimensionsSeen);
        dimensions(bytes.readUInt16BE(pos+5),bytes.readUInt16BE(pos+3));dimensionsSeen=true;
      }
      if(!(kind>=224&&kind<=239)&&kind!==254)parts.push(bytes.subarray(start,end));
      pos=end;
      if(kind===218){
        expect(dimensionsSeen);scans++;
        while(pos<bytes.length-1){
          if(bytes[pos]===255&&bytes[pos+1]!==0&&!(bytes[pos+1]>=208&&bytes[pos+1]<=215))break;
          pos+=bytes[pos]===255?2:1;
        }
        parts.push(bytes.subarray(end,pos));
      }
    }
  }
  throw fault('TICKET_IMAGE_FORMAT');
}

function createTicketImages(root,jobs,{now=Date.now}={}){
  const dir=path.join(root,'ticket-images');
  function location(input){
    const scope=scopeOf(input.scope);
    expect(scope.roomKey.startsWith('group:')&&keyPattern.test(input.ticketId)&&keyPattern.test(input.batchId)&&
      Number.isInteger(input.index)&&input.index>=0&&input.index<4&&Number.isSafeInteger(input.expiresAt)&&
      input.expiresAt>now()&&input.expiresAt<=now()+ttl);
    return path.join(dir,requestHash([scope,input.ticketId,input.batchId,input.index,input.expiresAt]));
  }
  function prune(){
    if(!fs.existsSync(dir))return 0;
    let total=0;
    for(const entry of fs.readdirSync(dir,{withFileTypes:true})){
      if(!entry.isFile()||!/^\w{64}\.(?:part|image|attempt)$/u.test(entry.name))continue;
      const file=path.join(dir,entry.name), stat=fs.statSync(file);
      if(now()-stat.mtimeMs>ttl)fs.rmSync(file,{force:true});
      else total+=stat.size;
    }
    return total;
  }
  function remove(input){
    const base=location(input);
    for(const extension of ['.part','.image'])fs.rmSync(base+extension,{force:true});
    return {ok:true};
  }
  function append(input){
    const base=location(input),file=base+'.part';
    expect(typeof input.base64==='string'&&input.base64.length<=4*Math.ceil(chunk/3));
    const bytes=Buffer.from(input.base64,'base64'),size=fs.existsSync(file)?fs.statSync(file).size:0;
    expect(bytes.length>0&&bytes.toString('base64')===input.base64&&size===input.offset&&size+bytes.length<=maxBytes);
    fs.mkdirSync(dir,{recursive:true});
    if(prune()+bytes.length>maxDisk)throw fault('TICKET_IMAGE_CAPACITY');
    fs.appendFileSync(file,bytes);
    return {offset:size+bytes.length};
  }
  function seal(input){
    const base=location(input);
    let raw;
    if(input.artifactId){
      if(jobs.deliveryRecords(input.scope)&&Object.values(jobs.deliveryRecords(input.scope)).some(({receipt})=>
        receipt.jobId===input.jobId&&receipt.artifactId===input.artifactId&&receipt.state!=='not_sent'))throw fault('TICKET_IMAGE_ALREADY_DISPATCHED');
      const src=jobs.resolveArtifact({scope:input.scope,jobId:input.jobId,id:input.artifactId},{material:true});
      expect(src.artifact.expiresAt>=input.expiresAt);
      raw=src.bytes;
    }else{
      const part=fs.statSync(base+'.part');
      expect(part.isFile()&&part.size<=maxBytes);
      raw=fs.readFileSync(base+'.part');
      expect(raw.length===input.bytes&&sha(raw)===input.sha256);
    }
    const {bytes,mime}=sanitize(raw);
    if(prune()+bytes.length>maxDisk)throw fault('TICKET_IMAGE_CAPACITY');
    atomicWrite(base+'.image',bytes,{durable:true,exclusive:true});
    fs.rmSync(base+'.part',{force:true});
    return {mime,bytes:bytes.length,sha256:sha(bytes)};
  }
  function read(input){
    const base=location(input),info=fs.lstatSync(base+'.image');
    expect(info.isFile()&&info.size===input.bytes&&info.size<=maxBytes);
    const bytes=fs.readFileSync(base+'.image');
    expect(sha(bytes)===input.sha256&&['image/png','image/jpeg'].includes(input.mime));
    return {artifact:{mime:input.mime},bytes};
  }
  function preview(input){
    const {bytes}=read(input),offset=input.offset??0;
    expect(Number.isSafeInteger(offset)&&offset>=0&&offset<bytes.length);
    const end=Math.min(offset+chunk,bytes.length);
    return {base64:bytes.subarray(offset,end).toString('base64'),nextOffset:end<bytes.length?end:null};
  }
  function markAttempt(input){
    const scope=scopeOf(input.scope);
    expect(keyPattern.test(input.attempt)&&keyPattern.test(input.ticketId)&&keyPattern.test(input.batchId)&&
      Number.isInteger(input.index)&&input.index>=-1&&input.index<4);
    fs.mkdirSync(dir,{recursive:true});
    prune();
    atomicWrite(path.join(dir,requestHash([scope,input.ticketId,input.batchId,input.index,input.attempt])+'.attempt'),'1',{durable:true,exclusive:true});
  }
  return {append,seal,read,preview,remove,prune,markAttempt};
}
module.exports={createTicketImages,sanitize,maxBytes,chunk};
