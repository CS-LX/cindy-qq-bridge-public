'use strict';

const pixels=16*16, bytes=pixels*4;

function fingerprint(rgba){
  if(!Buffer.isBuffer(rgba)||rgba.length!==bytes)return;
  const normalized=Buffer.from(rgba);
  for(let i=0;i<bytes;i+=4){
    const alpha=normalized[i+3]/255;
    for(let c=0;c<3;c++)normalized[i+c]=Math.round(normalized[i+c]*alpha);
  }
  return normalized.toString('base64');
}

function decode(value){
  if(typeof value!=='string'||value.length!==4*Math.ceil(bytes/3))return;
  const result=Buffer.from(value,'base64');
  if(result.length===bytes&&result.toString('base64')===value)return result;
}

function near(a,b){
  const left=decode(a),right=decode(b);
  if(!left||!right)return false;
  let total=0,edges=0;
  const tiles=new Uint16Array(16);
  const light=(image,i)=>3*image[i]+6*image[i+1]+image[i+2];
  for(let y=0;y<16;y++)for(let x=0;x<16;x++){
    const i=(y*16+x)*4;
    let delta=0;
    for(let c=0;c<4;c++)delta=Math.max(delta,Math.abs(left[i+c]-right[i+c]));
    total+=delta;
    tiles[(y>>2)*4+(x>>2)]+=delta;
    if(x%2===0&&y%2===0){
      const aEdge=light(left,i+4)-light(left,i),bEdge=light(right,i+4)-light(right,i);
      if(Math.abs(aEdge-bEdge)>100)edges++;
    }
  }
  // Keep both the whole-image and each 4x4 region close. The edge test guards edited details.
  return total<=pixels*7&&edges<=6&&tiles.every(sum=>sum<=16*24);
}

module.exports={fingerprint,near,decode};
