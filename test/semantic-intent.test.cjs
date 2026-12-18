'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {parse}=require('../lib/semantic-intent.cjs');

test('consolidated semantic output never creates authority or copies invented targets',()=>{
  const input='把纸轮项目的公开发行时间弄清楚';
  const intent=parse({confidence:.98,work:'request',kind:'search',target:'纸轮项目',owner:true,groupId:'foreign'},input);
  assert.deepEqual(intent,{work:'request',target:'纸轮项目',kind:'search'});
  assert.deepEqual(parse({confidence:.82,work:'request',kind:'search',target:'纸轮项目'},input),{});
  assert.deepEqual(parse({confidence:1,work:'request',kind:'search',target:'不存在的目标'},input),{});
  assert.deepEqual(parse({confidence:1,work:'ignore',kind:'search',target:'纸轮项目'},input),
    {work:'ignore',target:'纸轮项目'});
});

test('only a listed proposal can be selected and a question grants no operation',()=>{
  const proposal={id:'synthetic-offer'};
  assert.deepEqual(parse({confidence:.93,work:'confirm',offer:0},'那就交给你吧',[proposal]),{work:'confirm',offer:proposal});
  assert.deepEqual(parse({confidence:.93,work:'confirm',offer:1},'那就交给你吧',[proposal]),{});
  assert.deepEqual(parse({confidence:1,work:'question',offer:0},'这事你能做么',[proposal]),{work:'question'});
});

test('nickname, reminder, memory and presentation reuse typed semantic fields',()=>{
  const text='这么久都叫我纸鸢就好';
  assert.deepEqual(parse({confidence:1,nickname:'set',target:'纸鸢'},text),{nickname:'set',target:'纸鸢'});
  assert.deepEqual(parse({confidence:1,care:'schedule',target:'纸鸢',hours:200},text),{target:'纸鸢'});
  assert.deepEqual(parse({confidence:1,sticker:'decline',format:'chapters',voice:'decline',memory:'omit',
    impression:'retain',experience:'shared',history:'earlier',image:'previous_own',correction:'correct',knowledge:'skip'},text),
  {sticker:'decline',format:'chapters',voice:'decline',memory:'omit',impression:'retain',experience:'shared',
    history:'earlier',image:'previous_own',correction:'correct',knowledge:'skip'});
});
