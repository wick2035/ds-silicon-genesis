import test from 'node:test';
import assert from 'node:assert/strict';
import {OutboxDispatcher} from '../dist/storage/uow.js';
import {WriterLease} from '../dist/host/writer-lease.js';

for(const prioritizesCare of [false,true])test(prioritizesCare?'手动照顾让当前动作交还桌面，并先于等待中的普通动作执行':'并发派发等待当前动作回执，并继续执行已排队的步骤',{timeout:5000},async()=>{
  const leaseClient={on(){return this},removeListener(){return this},release(){},async query(){return {rows:[{acquired:true}],rowCount:1}}};
  const gate=new WriterLease({connect:async()=>leaseClient});await gate.acquire();
  const ids=prioritizesCare?['first','second','care']:['first','second'];
  let state={petId:'main',version:0,life:{actions:ids.map(id=>({id,interruptPolicy:id==='care'?'noninterruptible':'safe-point'}))}};
  const rows=new Map(ids.map(id=>[id,{action_id:id,pet_id:'main',action_type:id,payload:{},state:'pending'}]));
  const pool={connect:async()=>({release(){},async query(sql,params=[]){
    if(sql.startsWith('SELECT pet_id,action_type FROM'))return {rows:[{pet_id:'main'}],rowCount:1};
    if(sql.startsWith('SELECT version::text,payload'))return {rows:[{version:String(state.version),payload:structuredClone(state)}],rowCount:1};
    if(sql.startsWith('SELECT action_id,pet_id'))return {rows:[{...rows.get(params[0])}],rowCount:1};
    if(sql.startsWith('UPDATE silicon_genesis.life_state')){state=JSON.parse(params[2]);return {rows:[],rowCount:1};}
    if(sql.startsWith('UPDATE silicon_genesis.outbox')){const row=rows.get(params[0]);row.state=sql.includes("SET state='dispatched'")?'dispatched':params[1];return {rows:[{action_id:row.action_id}],rowCount:1};}
    return {rows:[],rowCount:0};
  }})};
  let releaseFirst;const firstReceipt=new Promise(resolve=>{releaseFirst=resolve}),sequence=[];
  const executors=new Map([['first',async()=>{sequence.push('first-start');await firstReceipt;sequence.push('first-end');return {status:'completed',evidence:{}};}],['second',async()=>{sequence.push('second-start');return {status:'completed',evidence:{}};}]]);
  executors.set('care',async()=>{sequence.push('care-start');return {status:'completed',evidence:{}};});
  const lifecycle={prepare(){return {allowed:true}},complete(){},reconcile(){}};
  const dispatcher=new OutboxDispatcher(pool,executors,gate,lifecycle,new Map());
  try{
    const a=dispatcher.dispatch('first');await new Promise(setImmediate);
    const b=dispatcher.dispatch('second');await new Promise(setImmediate);
    assert.deepEqual(sequence,['first-start']);assert.equal(rows.get('second').state,'pending');
    const expected=['first-start','first-end','second-start'];
    if(prioritizesCare){
      const care=dispatcher.dispatch('care',undefined,petId=>{
        assert.equal(petId,'main');
        sequence.push('yield-to-care');
        releaseFirst();
        return true;
      });
      await care;
      expected.splice(1,0,'yield-to-care');
      expected.splice(3,0,'care-start');
    }else releaseFirst();
    await Promise.all([a,b]);
    assert.deepEqual(sequence,expected);
    assert.equal(rows.get('second').state,'completed');
  }finally{releaseFirst();await gate.close();}
});
