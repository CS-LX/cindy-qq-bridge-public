'use strict';
const {createHash}=require('node:crypto');
const {deflateSync,crc32}=require('node:zlib');
function chunk(type,data){
  const body=Buffer.concat([Buffer.from(type),data]);
  const size=Buffer.alloc(4),crc=Buffer.alloc(4);
  size.writeUInt32BE(data.length);crc.writeUInt32BE(crc32(body));
  return Buffer.concat([size,body,crc]);
}
function png(value){
  const header=Buffer.alloc(13);header.writeUInt32BE(1,0);header.writeUInt32BE(1,4);header[8]=8;header[9]=2;
  return Buffer.concat([Buffer.from('89504e470d0a1a0a','hex'),chunk('IHDR',header),
    chunk('IDAT',deflateSync(Buffer.from([0,value,value,0]))),chunk('IEND',Buffer.alloc(0))]);
}
const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
module.exports={png,hash};
