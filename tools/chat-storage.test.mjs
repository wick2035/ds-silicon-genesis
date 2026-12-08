import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import pg from 'pg';
import {writeChatEnvelope,ChatArchiveReader} from '../dist/storage/chat-write.js';
import {PostgresKernelStore} from '../dist/storage/postgres.js';
import {CanonicalHumanityAdapter} from '../dist/host/humanity-adapter.js';
import {projectDesktopWorld,projectLegacySnapshot} from '../dist/host/legacy-snapshot.js';
import {createHumanity} from '../vendor/dsh-pet/src/host/humanity.mjs';
import {recoverBodyObservations} from '../dist/storage/impact-journal.js';

import {OutboxDispatcher,UnitOfWork} from '../dist/storage/uow.js';
import {CanonicalQQ} from '../dist/host/qq-canonical.js';
import {CanonicalQQGateway} from '../dist/host/qq-gateway.js';
import {CanonicalActionLifecycle} from '../dist/host/action-lifecycle.js';
import {createHelperTokens} from '../dist/host/helper-tokens.js';
import {projectOutcome} from '../dist/host/outcome-projector.js';
import {createLifeApi} from '../dist/host/life-api.js';
import {farmFacts, farmVisit} from '../dist/host/farm.js';
import {MemoryIndex} from '../dist/host/memory-index.js';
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
      .replace('CREATE SCHEMA IF NOT EXISTS silicon_genesis;','')
      .replace('silicon_genesis:writer','silicon_genesis:test:writer');
    await db.query(schema);
    await db.query(schema);
    await check(db);
  }finally{await client.end();}
}

test('the desktop sees a pickup refund and removes the coin in the same committed revision',{skip:!config},()=>withTempArchive(async db=>{
  const coin={id:'coin-1',status:'floor',surface:'desktop',value:100,x:.4,y:.8};
  const initial={petId:'main',version:0,legacy:{tokens:{coins:[coin],dropped:100,recovered:0},wallet:{balance:900}},humanity:{},life:{events:[]}};
  await db.query('INSERT INTO silicon_genesis.life_state(pet_id,version,payload) VALUES ($1,0,$2)',['main',initial]);
  const archive=new ChatArchiveReader();
  const store=new PostgresKernelStore(db,undefined,undefined,undefined,db,archive);
  const {snapshot}=createHelperTokens(store);
  assert.equal((await snapshot('main')).balance,900);

  // Old chat overlays replaced whole legacy fields.
  await db.query('UPDATE silicon_genesis.life_state_base SET chat_patch=$1 WHERE pet_id=$2',[
    {version:1,legacy:{wallet:{balance:950}},life:{},events:[],turns:{}},'main']);
  assert.equal((await snapshot('main')).balance,950);

  const before=await archive.read(db,'main'),after=structuredClone(before);
  const intent={id:'pickup-1',type:'token.pickup',payload:{parameters:{coinId:coin.id}}};
  projectOutcome(after,intent,{status:'completed',evidence:{kind:intent.type,actionId:intent.id,coinId:coin.id,confirmed:true,played:true,surface:'desktop',x:coin.x,y:coin.y}},new Date().toISOString(),'receipt');
  after.version++;
  await writeChatEnvelope(db,before,after,archive);
  // The renderer can read the new revision without expanding the full archive view.
  await db.query('DROP VIEW silicon_genesis.life_state');
  const scene=await snapshot('main');
  assert.equal(scene.version,2);
  assert.equal(scene.balance,1050);
  assert.equal(scene.recovered,100);
  assert.deepEqual(scene.coins,[]);
  assert.deepEqual(scene.settledIds,[coin.id]);
}));

test('small projections see ancestor replacements and removals without a full archive query',{skip:!config},()=>withTempArchive(async db=>{
  const initial={petId:'main',version:0,legacy:{tokens:{coins:[]},wallet:{balance:17},world:{command:{id:'old'}}},humanity:{},
    life:{constraints:{paused:false,permissions:[]},events:[]}};
  await db.query('INSERT INTO silicon_genesis.life_state(pet_id,version,payload) VALUES ($1,0,$2)',['main',initial]);
  const archive=new ChatArchiveReader();
  const store=new PostgresKernelStore(db,undefined,undefined,undefined,db,archive);
  const patch={version:1,delta:{fields:{legacy:{set:{wallet:{balance:23},config:{qqGroupBlocked:true}}},
    life:{fields:{constraints:{fields:{paused:{set:true}}}}}}}};
  await db.query('UPDATE silicon_genesis.life_state_base SET chat_patch=$1',[patch]);
  await db.query('DROP VIEW silicon_genesis.life_state');
  assert.equal(await store.loadWorksiteCommand('main'),null);
  assert.deepEqual(await store.loadTokenScene('main'),{version:1,legacy:{tokens:null,wallet:{balance:23}}});
  assert.deepEqual(await store.loadLifeSettings('main'),{version:1,paused:true,permissions:[],groupChatBlocked:true});
}));

test('桌宠轮询读取最新修订，保留动画状态并跳过历史回执',{skip:!config},()=>withTempArchive(async db=>{
  const now=Date.now();
  const initial={petId:'main',version:0,humanity:{...createHumanity(now),canonicalActions:{old:'receipt'}},
    legacy:{wallet:{balance:71},config:{costs:{feed:22},networkLearning:true,exploration:{dailyRuns:4}},
      abilities:{search:{status:'granted'}},world:{questions:['q']},space:{surface:'desktop'},
      chatTurns:{finished:{status:'completed',reply:'历史回复'}}},life:{constraints:{paused:false},events:[]}};
  await db.query('INSERT INTO silicon_genesis.life_state(pet_id,version,payload) VALUES ($1,0,$2)',['main',initial]);
  const archive=new ChatArchiveReader();
  const store=new PostgresKernelStore(db,undefined,undefined,undefined,db,archive);
  const adapter=new CanonicalHumanityAdapter(store,{}, {},{}, {},()=>now);
  const next=structuredClone(initial);
  next.version++;
  next.humanity.sleeping=true;
  next.legacy.wallet.balance=58;
  next.legacy.chatTurns.active={status:'running',at:now};
  next.life.constraints.paused=true;
  await writeChatEnvelope(db,initial,next,archive);
  await db.query('DROP VIEW silicon_genesis.life_state');
  const scene=await store.loadDesktopWorld('main');
  for(const time of [now,now+120000]){
    assert.deepEqual(projectDesktopWorld(scene,time),projectLegacySnapshot(next,{},time).world);
  }
  assert.equal(projectDesktopWorld(scene,now).chatActive,true);
  assert.equal(scene.legacy.chatTurns.finished,undefined);
  assert.equal(scene.humanity.canonicalActions,undefined);
  const full=await adapter.snapshot('main'), compact=await adapter.snapshot('main','desktop');
  assert.deepEqual(full.canonicalActions,initial.humanity.canonicalActions);
  for(const key of ['stats','body','sleeping','resting','crying','cryingUntil','collision']) assert.deepEqual(compact[key],full[key]);
  assert.ok(!Object.hasOwn(compact,'canonicalActions'));
  assert.equal(await store.loadDesktopWorld('missing'),null);
}));

test('farm snapshots read the latest archive revision without expanding the full view',{skip:!config},()=>withTempArchive(async db=>{
  const now=Date.parse('2026-11-20T04:00:00Z');
  const initial={petId:'main',version:0,legacy:{
    farm:{day:{date:'2026-11-20',weather:'sunny',eventId:'weather-old'},crop:null,rawBowls:0,lastHarvest:null},
    farmVisit:{id:'visit',epoch:'old-helper'},wallet:{balance:200},config:{costs:{riceSeed:2}}
  },humanity:{helperReady:true,restrained:false},life:{constraints:{paused:false},invalidSources:{},events:[]}};
  await db.query('INSERT INTO silicon_genesis.life_state(pet_id,version,payload) VALUES ($1,0,$2)',['main',initial]);
  const archive=new ChatArchiveReader();
  const store=new PostgresKernelStore(db,undefined,undefined,undefined,db,archive);
  assert.equal(farmFacts(await store.loadFarmScene('main'),now).operation,'plant');

  const next=structuredClone(initial);
  next.version++;
  next.legacy.farm.day.eventId='weather-new';
  next.legacy.farm.day.weather='light-rain';
  delete next.legacy.farmVisit;
  next.legacy.farmSeedBundles=9;
  next.humanity.sleeping=true;
  next.life.constraints.paused=true;
  next.life.invalidSources={'weather-new':'invalidated','other':'unrelated'};
  await writeChatEnvelope(db,initial,next,archive);
  await db.query('DROP VIEW silicon_genesis.life_state');

  const scene=await store.loadFarmScene('main');
  assert.deepEqual(farmFacts(scene,now),farmFacts(next,now));
  assert.equal(farmFacts(scene,now).operation,null);
  assert.equal(farmVisit(scene),undefined);
  assert.equal(scene.humanity.sleeping,true);
  assert.equal(scene.life.constraints.paused,true);
  assert.deepEqual(scene.life.invalidSources,{'weather-new':'invalidated'});
  assert.equal(await store.loadFarmScene('missing'),null);
}));

test('SQL array replay preserves edits and avoids temporary writes at low work_mem',{skip:!config},()=>withTempArchive(async db=>{
  await db.query("SET work_mem='64kB'");
  const replay=`silicon_genesis.apply_archive_delta(value, $1::jsonb)`;
  await db.query('CREATE TEMP TABLE array_replay AS SELECT jsonb_agg(jsonb_build_object(\'n\',n,\'text\',repeat(md5(n::text),8))) AS value FROM generate_series(1,5000) AS n');
  const append={items:{'0':{set:null},'4999':{fields:{n:{set:9000}}},'5000':{set:[1,2]}},length:5001};
  const args=[JSON.stringify(append)];
  const result=await db.query(`SELECT jsonb_array_length(result) AS len,result->0 AS first,result->4999->'n' AS edited,result->5000 AS last
    FROM (SELECT ${replay} AS result FROM array_replay OFFSET 0) AS replayed`,args);
  assert.deepEqual(result.rows[0],{len:5001,first:null,edited:9000,last:[1,2]});
  const truncated=await db.query(`SELECT ${replay} AS result FROM (VALUES ('[0,null,[2],3]'::jsonb)) AS input(value)`,[
    JSON.stringify({items:{'2':{items:{'1':{set:true}},length:2}},length:3})]);
  assert.deepEqual(truncated.rows[0].result,[0,null,[2,true]]);
  const plan=await db.query(`EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) SELECT ${replay} FROM array_replay`,args);
  assert.equal(plan.rows[0]['QUERY PLAN'][0].Plan['Temp Written Blocks'],0);
}));

test('unchanged recall documents reuse the completed index across committed versions',{skip:!config},()=>withTempArchive(async db=>{
  const ddl=await readFile(new URL('../src/storage/memory-index.sql',import.meta.url),'utf8');
  await db.query(ddl);
  const {petId,version,body,emotions,...life}=createInitialState('main',new Date().toISOString());
  const now=new Date().toISOString();
  life.memories.push({id:'first',kind:'episodic',valid:true,sourceIds:[],content:'garden garden',createdAt:now});
  const initial={petId,version,legacy:{},humanity:{},life};
  await db.query('INSERT INTO silicon_genesis.life_state(pet_id,version,payload) VALUES ($1,$2,$3)',[petId,version,initial]);
  const abort=new AbortController();
  const lease={...db,signal:abort.signal,detach:fn=>fn(),run:(_id,fn)=>fn()};
  const index=new MemoryIndex(lease,{projectEnvelope:e=>e.life});
  async function indexVersion(envelope){index.schedule(envelope,60000);await index.run();}
  async function advance(next){await db.query('UPDATE silicon_genesis.life_state SET version=$1,payload=$2',[next.version,next]);}
  try{
    await indexVersion(initial);
    const freq=await db.query('SELECT document_frequency,total_frequency::int FROM silicon_genesis.memory_index_term_stat WHERE term=$1',['garden']);
    assert.deepEqual(freq.rows,[{document_frequency:1,total_frequency:2}]);
    const next={...initial,version:version+1,legacy:{wallet:{balance:23}}};
    await advance(next);
    await indexVersion(next);
    const status=await db.query('SELECT source_version::int,indexed_version::int FROM silicon_genesis.memory_index_status');
    assert.deepEqual(status.rows,[{source_version:next.version,indexed_version:version}]);
    assert.deepEqual(await index.candidates(next.version,petId,'garden'),new Set(['memory:first']));
    assert.equal(await index.candidates(version,petId,'garden'),null);
    const invalidated={...next,version:next.version+1,life:{...life,invalidSources:{first:'removed'}}};
    await advance(invalidated);
    await indexVersion(invalidated);
    assert.equal(await index.candidates(invalidated.version,petId,'garden'),null);
    assert.equal((await db.query('SELECT * FROM silicon_genesis.memory_index_document')).rowCount,0);
  }finally{abort.abort();}
}));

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

test('normal commits and recovery store small deltas over a legacy chat overlay',{skip:!config},()=>withTempArchive(async db=>{
  const {petId,version,body,emotions,...life}=createInitialState('main',new Date().toISOString());
  const initial={petId,version,life,legacy:{archive:'old'.repeat(200000),settings:{keep:true,remove:true}},humanity:{}};
  await db.query('INSERT INTO silicon_genesis.life_state(pet_id,version,payload) VALUES ($1,0,$2)',[petId,initial]);
  await db.query('UPDATE silicon_genesis.life_state_base SET chat_patch=$1 WHERE pet_id=$2',[
    {version:1,legacy:{chat:'old format'},life:{},events:[{type:'old.event'}],turns:{}},petId]);
  await db.query('CREATE TEMP TABLE pending_body_observation(pet_id text PRIMARY KEY,base_version bigint,patch jsonb)');
  const pool={connect:async()=>({...db,release(){}})},gate={run:(_id,fn)=>fn()};
  const archive=new ChatArchiveReader(),uow=new UnitOfWork(pool,gate,archive);
  const base=async()=>(await db.query('SELECT version,base_generation,pg_column_size(chat_patch) AS patch_bytes FROM silicon_genesis.life_state_base')).rows[0];
  const view=async()=>(await db.query('SELECT payload FROM silicon_genesis.life_state')).rows[0].payload;
  const original=await base();
  const current=await uow.apply(petId,1,draft=>{
    delete draft.legacy.settings.remove;
    draft.legacy.settings.keep=null;
    draft.life.events[0]={type:'replaced'};
    return {};
  });
  assert.equal(current.legacy.chat,'old format');
  assert.deepEqual(await view(),current);
  const observed={type:'observed'};
  await db.query('INSERT INTO silicon_genesis.pending_body_observation VALUES ($1,$2,$3)',[
    petId,current.version,{humanity:{gripped:true},legacy:{},life:{},events:[observed]}]);
  await db.query('BEGIN');
  await recoverBodyObservations(db,archive);
  await db.query('COMMIT');
  const recovered={...current,version:current.version+1,humanity:{gripped:true},
    life:{...current.life,events:[...current.life.events,observed]}};
  assert.deepEqual(await view(),recovered);
  assert.deepEqual(await new ChatArchiveReader().read(db,petId),recovered);
  assert.equal((await db.query('SELECT * FROM silicon_genesis.pending_body_observation')).rowCount,0);
  const patched=await base();
  assert.equal(patched.version,original.version);
  assert.equal(patched.base_generation,original.base_generation);
  assert.ok(patched.patch_bytes<2048);

  // A sufficiently large change compacts the overlay. A cached read inside a
  // failed transaction must not be reused by a retry at the same version.
  await db.query('BEGIN');
  const rolledBack={...recovered,version:recovered.version+1,legacy:{...recovered.legacy,large:'a'.repeat(270000)}};
  assert.equal(await archive.write(db,recovered.version,rolledBack),true);
  assert.deepEqual(await archive.read(db,petId),rolledBack);
  await db.query('ROLLBACK');
  assert.deepEqual(await view(),recovered);
  const compacted=await uow.apply(petId,recovered.version,draft=>{
    draft.legacy.large='b'.repeat(270000);
    draft.life.events.length=1;
    return {};
  });
  assert.deepEqual(await view(),compacted);
  assert.deepEqual(await archive.read(db,petId),compacted);
  assert.equal((await base()).patch_bytes,null);
  assert.notEqual((await base()).base_generation,original.base_generation);
  assert.equal(await archive.write(db,recovered.version,rolledBack),false);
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
    const {eventId}=await canonical.receive(petId,{messageId:'m3',actorOpenid:'member',groupOpenid:'room',scene:'group',text:'你好',occurredAt:now},authority);
    const queued=await canonical.enqueue(petId,'reply:m3','group','收到',eventId,'m3',authority);
    const intent=(await db.query('SELECT payload FROM silicon_genesis.outbox WHERE action_id=$1',[queued])).rows[0].payload;
    const lifecycle=new CanonicalActionLifecycle(project);
    await uow.applyCurrent(petId,draft=>{
      assert.equal(lifecycle.prepare(draft,{id:queued,type:'qq.send',payload:intent}).allowed,true);
      return {};
    });
    const ack={status:'completed',evidence:{actionId:queued,kind:'qq.send',messageId:'ack-before-crash'}};
    await db.query("UPDATE silicon_genesis.outbox SET state='dispatched',receipt=$2 WHERE action_id=$1",[queued,ack]);
    const recovery=new OutboxDispatcher(pool,new Map(),gate,lifecycle,new Map(),archive);
    assert.equal(await recovery.recoverInterrupted(),1);assert.equal(await recovery.recoverInterrupted(),0);
    const receipt=(await reader.loadEnvelope(petId)).life.receipts.find(r=>r.actionId===queued);
    assert.equal(receipt.status,'COMPLETED');assert.equal(receipt.details.messageId,'ack-before-crash');assert.equal(calls,2);

    const parts=[];
    for(const [messageId,text] of [['m4','看到啦'],['m5','马上来']]){
      const {eventId}=await canonical.receive(petId,{messageId,actorOpenid:'member',groupOpenid:'room',scene:'group',text:'你好',occurredAt:now},authority);
      parts.push({sourceEventId:eventId,messageId,text});
    }
    gateway.fetch=async(_url,request)=>{
      calls++;
      assert.deepEqual(JSON.parse(request.body),{content:'看到啦\n马上来',msg_type:0,msg_id:'m5',msg_seq:1});
      return {ok:true,json:async()=>({id:'merged-platform-id'})};
    };
    const merged=await canonical.enqueueGroupBatch(petId,parts,authority);
    assert.equal((await dispatcher.dispatch(merged,archive)).status,'completed');
    assert.equal(calls,3);
    const mergedPage=await (await api(new Request('http://localhost/api/life/timeline?view=page'))).json();
    assert.ok(mergedPage.value.some(row=>row.qqStatus==='QQ群 · 平台已接收'&&row.description==='看到啦\n马上来'));
  }finally{controller.abort();}
}));
