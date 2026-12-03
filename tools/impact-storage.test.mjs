import test from 'node:test';
import assert from 'node:assert/strict';
import {UnitOfWork} from '../dist/storage/uow.js';

test('grip and contact share one archive write and speech starts only after the durable receipt',async()=>{
  const commands=[];
  let receipt;
  const client={release(){},async query(sql,params){
    if(sql.includes('jsonb_to_record'))return {rows:[{petId:'main',version:'3',embedded_version:3,
      humanity:{},legacy:{usage:{}},life:{spirit:{},constraints:{},events:[]}}]};
    if(sql.startsWith('INSERT INTO'))receipt=JSON.parse(params[2]);
    commands.push(sql.trim().split(/\s+/)[0]);
    return {rows:[],rowCount:1};
  }};
  const uow=new UnitOfWork({connect:async()=>client},{run:(_id,fn)=>fn()});
  const grip=uow.applyBodyObservation('main',draft=>{draft.humanity.gripped=true;});
  const invalid=uow.applyBodyObservation('main',draft=>{draft.humanity.gripped=false;throw Error('invalid');});
  const hit=uow.applyBodyObservation('main',draft=>{
    assert.equal(draft.humanity.gripped,true);
    draft.life.events.push({type:'body.observed',payload:{impactReply:true}});
  },()=>commands.push('SPEAK'));
  await Promise.all([grip,assert.rejects(invalid,/invalid/),hit]);
  assert.deepEqual(commands,['BEGIN','INSERT','COMMIT','SPEAK','BEGIN','SELECT','UPDATE','DELETE','COMMIT']);
  assert.equal(receipt.humanity.gripped,true);
  assert.equal(receipt.events.length,1);
});
