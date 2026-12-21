'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {createReleaseAnnouncements}=require('../node/release-announcements.cjs');
const manifest=require('../ghost.json');
const catalog=require('../releases.json');

test('public version data matches the manifest and preserves the adjacent history',()=>{
  assert.equal(catalog.current,manifest.version);
  assert.equal(catalog.entries[0].summary,manifest.releaseNotes);
  assert.equal(catalog.current,require('../ui-src/package.json').version);
  assert.deepEqual(catalog.entries.map(row=>row.version),Array.from({length:13},(_,i)=>'1.0.'+(18-i)+'-dev'));
  for(let i=0;i<catalog.entries.length-1;i++)assert.equal(catalog.entries[i].previous,catalog.entries[i+1].version);
  assert.match(catalog.entries.find(row=>row.version==='1.0.7-dev').limits[0],/独立源码快照未公开/u);
});

test('first open claims once, dismissal keeps unread, and an upgrade retains acknowledged history',t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'qq-release-state-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const prior=createReleaseAnnouncements(root,{current:'1.0.10-dev'});
  assert.deepEqual(prior.open({version:'1.0.10-dev'}),{autoOpen:true,read:[]});
  prior.markRead({version:'1.0.10-dev',entry:'1.0.10-dev'});
  const current=createReleaseAnnouncements(root);
  assert.deepEqual(current.open({version:catalog.current}),{autoOpen:true,read:['1.0.10-dev']});
  assert.deepEqual(createReleaseAnnouncements(root).open({version:catalog.current}),{autoOpen:false,read:['1.0.10-dev']});
  assert.throws(()=>current.markRead({version:'1.0.10-dev',entry:catalog.current}));
  assert.throws(()=>current.markRead({version:catalog.current,entry:'malformed'}));
  current.markRead({version:catalog.current,entry:catalog.current});
  current.markRead({version:catalog.current,entry:'1.0.11-dev'});
  assert.deepEqual(createReleaseAnnouncements(root).open({version:catalog.current}),{
    autoOpen:false,read:['1.0.10-dev',catalog.current,'1.0.11-dev']
  });
  assert.deepEqual(fs.readdirSync(root),['release-announcements.json']);
});
