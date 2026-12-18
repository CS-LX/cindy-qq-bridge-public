'use strict';

const fs=require('node:fs');
const path=require('node:path');
const {atomicWrite}=require('./session-buffer.cjs');
const {expect,shape}=require('./scoped-state.cjs');
const catalog=require('../releases.json');

function createReleaseAnnouncements(root,{current=catalog.current,entries=catalog.entries}={}){
  const file=path.join(root,'release-announcements.json');
  const supported=new Set(entries.map(row=>row.version));
  const field=value=>Array.isArray(value)?[...new Set(value.filter(version=>supported.has(version)))]:[];
  function load(){
    try{
      const value=JSON.parse(fs.readFileSync(file,'utf8'));
      return {shown:field(value?.shown),read:field(value?.read)};
    }catch(err){
      if(err.code==='ENOENT'||err instanceof SyntaxError)return {shown:[],read:[]};
      throw err;
    }
  }
  function save(state){
    atomicWrite(file,JSON.stringify(state),{durable:true});
  }
  function open(input){
    shape(input,['version']);
    expect(input.version===current&&supported.has(current));
    const state=load();
    const autoOpen=!state.shown.includes(current)&&!state.read.includes(current);
    if(autoOpen){
      state.shown.push(current);
      save(state);
    }
    return {autoOpen,read:state.read};
  }
  function markRead(input){
    shape(input,['version','entry']);
    expect(input.version===current&&supported.has(input.entry));
    const state=load();
    if(!state.read.includes(input.entry)){
      state.read.push(input.entry);
      save(state);
    }
    return {read:state.read};
  }
  return {open,markRead};
}
module.exports={createReleaseAnnouncements};
