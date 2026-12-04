import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import pg from 'pg';
import {writeChatEnvelope,ChatArchiveReader} from '../dist/storage/chat-write.js';

import {OutboxDispatcher,UnitOfWork} from '../dist/storage/uow.js';
import {CanonicalQQ} from '../dist/host/qq-canonical.js';
import {CanonicalQQGateway} from '../dist/host/qq-gateway.js';
import {CanonicalActionLifecycle} from '../dist/host/action-lifecycle.js';
import {createLifeApi} from '../dist/host/life-api.js';
import {createInitialState} from '../dist/kernel/index.js';

const file=new URL('../data/dsh/dsh-pet/companion/postgres.json',import.meta.url);
let config;
try{config=JSON.parse(await readFile(file,'utf8')).connection;}catch(error){if(error.code!=='ENOENT')throw error;}
async function withTempArchive(check){
  const client=new pg.Client(config);
  await client.connect();
  try{
    await client.query('CREATE TEMP TABLE chat_test_anchor(id int)');
    const db={query:(sql,args)=>client.query(sql.replaceAll('silicon_genesis.','pg_temp.'),args)};
    const schema=(await readFile(new URL('../src/storage/schema.sql',import.meta.url),'utf8'))
      .replace('CREATE SCHEMA IF NOT EXISTS silicon_genesis;','');
    await db.query(schema);
    await db.query(schema);
    await check(db);
  }finally{await client.end();}
}

test('chat deltas survive rereads, roll back atomically and fold into a normal write',{skip:!config},()=>withTempArchive(async db=>{
    let expected={version:0,petId:'main',legacy:{usage:{count:0},other:42,chatTurns:{old:{status:'completed'}}},humanity:{},life:{events:[],memories:[],invalidSources:{}}};
    await db.query('INSERT INTO silicon_genesis.life_state(pet_id,version,payload) VALUES ($1,0,$2)', ['main',expected]);
    const reader=new ChatArchiveReader();
    async function reserve(rollback=false){
      await db.query('BEGIN');
      const before=await reader.read(db,'main',true),after=structuredClone(before);
      assert.deepEqual(before,expected);
      after.version++;after.legacy.usage.count++;after.legacy.chatTurns['t'+after.version]={status:'running'};after.life.events.push({id:'chat-'+after.version});
      after.life.memories.push({id:'memory-'+after.version});
      await writeChatEnvelope(db,before,after);
      await db.query(rollback?'ROLLBACK':'COMMIT');
      if(!rollback)expected=after;
      assert.deepEqual((await db.query('SELECT payload FROM silicon_genesis.life_state')).rows[0].payload,expected);
      assert.deepEqual(await new ChatArchiveReader().read(db,'main'),expected);
    }
    await reserve();await reserve(true);await reserve();
    assert.equal((await db.query('SELECT version::text FROM silicon_genesis.life_state_base')).rows[0].version,'0');
    expected.version++;delete expected.legacy.other;
    await db.query('UPDATE silicon_genesis.life_state SET version=$1,payload=$2 WHERE pet_id=$3 AND version=$4',[expected.version,expected,'main',expected.version-1]);
    assert.deepEqual(await reader.read(db,'main'),expected);
    assert.equal((await db.query('SELECT chat_patch FROM silicon_genesis.life_state_base')).rows[0].chat_patch,null);
    const previous=structuredClone(expected);expected.version++;expected.life.events.shift();
    await writeChatEnvelope(db,previous,expected);
    assert.deepEqual(await reader.read(db,'main'),expected);
    await db.query('DELETE FROM silicon_genesis.life_state WHERE pet_id=$1',['main']);
    assert.equal(await reader.read(db,'main'),null);
}));

test('QQ reply, outbox and timeline agree across an intervening write and a platform refusal',{skip:!config},()=>withTempArchive(async db=>{
  const now=new Date().toISOString();
  const {petId,version,body,emotions,...life}=createInitialState('main',now);
  life.constraints.capabilities.push({name:'qq.send',enabled:true});
  const identity={appId:'app',groupOpenid:'room',groupEnabled:true,groupMode:'all'};
  const legacy={qq:{identity,seen:{},outbound:{}}};
  await db.query('INSERT INTO silicon_genesis.life_state(pet_id,version,payload) VALUES ($1,0,$2)',[petId,{petId,version,life,legacy,humanity:{}}]);
  const controller=new AbortController(),authority={},archive=new ChatArchiveReader();
  const gate={signal:controller.signal,run:(_id,fn)=>fn()};
  const pool={connect:async()=>({...db,release(){}})},reader={loadEnvelope:id=>archive.read(db,id)};
  const uow=new UnitOfWork(pool,gate,archive),project=()=>({body,emotions});
  const canonical=new CanonicalQQ(reader,uow,gate,project,authority);
  const gateway=new CanonicalQQGateway({config:{...identity,enabled:true,appSecret:'test'},canonical,ingressAuthority:authority,signal:controller.signal});
  const dispatcher=new OutboxDispatcher(pool,new Map([['qq.send',gateway.executor]]),gate,new CanonicalActionLifecycle(project),new Map());
  const api=createLifeApi({authorize:()=>true,petId:()=>petId,getState:async()=>(await reader.loadEnvelope(petId)).life});
  gateway.token=async()=>'test';
  let calls=0;
  gateway.fetch=async(url,request)=>{
    calls++;
    assert.ok(url.endsWith('/v2/groups/room/messages'));
    assert.deepEqual(JSON.parse(request.body),{content:'你好',msg_type:0,msg_id:'m'+calls,msg_seq:1});
    await uow.applyCurrent(petId,draft=>{draft.legacy.concurrent=calls;return {};},writeChatEnvelope);
    return calls===1?{ok:true,json:async()=>({id:'platform-id'})}:{ok:false,status:403};
  };
  try{
    for(let i=1;i<=2;i++){
      const messageId='m'+i;
      const {eventId}=await canonical.receive(petId,{messageId,actorOpenid:'member',groupOpenid:'room',scene:'group',text:'在吗',occurredAt:now},authority);
      await uow.applyCurrent(petId,draft=>{
        draft.life.events.push({petId,eventId:'answer'+i,occurredAt:now,receivedAt:now,type:'conversation.assistant',source:'qq-group',evidenceLevel:'inferred',payload:{text:'你好'}});
        return {};
      },writeChatEnvelope);
      const action=await canonical.enqueue(petId,'reply:'+messageId,'group','你好',eventId,messageId,authority);
      const result=await dispatcher.dispatch(action,archive);
      const expected=i===1?'completed':'failed';
      assert.equal(result.status,expected);
      assert.equal((await db.query('SELECT state FROM silicon_genesis.outbox WHERE action_id=$1',[action])).rows[0].state,expected);
      assert.equal((await reader.loadEnvelope(petId)).legacy.concurrent,i);
      await assert.rejects(dispatcher.dispatch(action,archive),/待执行状态/);
    }
    assert.equal(calls,2);
    const page=await (await api(new Request('http://localhost/api/life/timeline?view=page'))).json();
    assert.deepEqual(page.value.filter(row=>row.qqStatus).map(row=>row.qqStatus),['回复草稿','QQ群 · 平台已接收','回复草稿','QQ群 · 发送失败']);
    assert.equal((await db.query('SELECT version::text FROM silicon_genesis.life_state_base')).rows[0].version,'0');
  }finally{controller.abort();}
}));
