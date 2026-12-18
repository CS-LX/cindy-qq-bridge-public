(() => {
'use strict';

const values={
  address:['direct','ambient'],
  sticker:['request','decline'],
  image:['previous_own'],
  history:['earlier'],
  correction:['correct'],
  format:['forward','chapters','reject'],
  voice:['request','decline'],
  care:['schedule','close','stop'],
  nickname:['set','revoke'],
  memory:['retain','omit'],
  impression:['retain','omit'],
  experience:['daily','shared','work','omit'],
  knowledge:['use','skip'],
  work:['request','suggest','confirm','question','decline','change','ignore'],
};
const kinds=['search','image','repo','file','song','other'];
function parse(value,text,offers=[]){
  if(!value||typeof value!=='object'||Array.isArray(value)||!Number.isFinite(value.confidence)||
    value.confidence<.85||value.confidence>1)return {};
  const result={};
  for(const [key,choices] of Object.entries(values)){
    if(choices.includes(value[key]))result[key]=value[key];
  }
  const span=(v,limit)=>typeof v==='string'&&v.length<=limit&&v===v.trim()&&v.length>0&&text.includes(v)&&
    !/[\p{Cc}\p{Cf}\u2028\u2029]/u.test(v)?v:undefined;
  const target=span(value.target,120);
  if(target)result.target=target;
  if(['request','suggest'].includes(result.work)){
    if(!kinds.includes(value.kind)||!target)delete result.work;
    else result.kind=value.kind;
  }
  if(['confirm','decline','change'].includes(result.work)){
    if(Number.isInteger(value.offer)&&offers[value.offer])result.offer=offers[value.offer];
    else delete result.work;
  }
  if(result.care==='schedule'){
    if(!target||!Number.isInteger(value.hours)||value.hours<1||value.hours>72)delete result.care;
    else result.hours=value.hours;
  }
  return result;
}
const api={parse,values,kinds};
if(typeof module!=='undefined')module.exports=api;
else (globalThis.qqBridge||={})['semantic-intent']=api;
})();
