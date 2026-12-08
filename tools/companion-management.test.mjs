import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {CompanionStore} from '../vendor/pet-plugins/behavior/core.mjs';
import {createHumanity,humanityPrompt} from '../vendor/dsh-pet/src/host/humanity.mjs';
import {LegacyDomain} from '../dist/host/legacy-domain.js';
import {CanonicalHumanityAdapter} from '../dist/host/humanity-adapter.js';
import {createLegacyRequestAdapter} from '../dist/host/legacy-request-adapter.js';
import {createCompanionManagement} from '../dist/host/companion-management.js';
import {createLifeApi,createLifeManagement} from '../dist/host/life-api.js';
import {bodyHealthPrompt} from '../dist/host/body-health.js';
import {CanonicalChat} from '../dist/host/chat-service.js';
import {projectBody} from '../dist/host/body-projection.js';
import {interactionDescription} from '../dist/host/interaction-reactions.js';

function fixture(){
  const old=Object.create(CompanionStore.prototype);old.data={version:2,pets:{}};old.loaded=true;old.clock=Date.now;old.save=()=>{};old.load=()=>{};
  let state={petId:'main',version:0,legacy:old.read('main'),humanity:createHumanity(),life:{events:[],invalidSources:{},memories:[],beliefs:[],observations:[],relationships:[],
      goals:[],actions:[],receipts:[],commitments:[],constraints:{permissions:[]}}};
  const gate={signal:new AbortController().signal,run:async(_id,fn)=>fn()};
  const store={loadEnvelope:async()=>structuredClone(state),load:async()=>({
    ...structuredClone(state.life),...projectBody(state),legacyContext:{personaDescription:'测试角色'}
  })},uow={apply:async(_id,version,change)=>{assert.equal(version,state.version);const draft=structuredClone(state);change(draft);draft.version++;state=draft;return draft;}};
  const domain=new LegacyDomain(store,uow,gate,{}),humanity=new CanonicalHumanityAdapter(store,uow,gate,{},{});
  const adapter=createLegacyRequestAdapter({store,gate,domain,humanity,resolvePet:()=>({petId:'main',name:'测试'})});
  const companion=createCompanionManagement(adapter,domain,()=>{},store.loadEnvelope);
  const api=createLifeApi({authorize:()=>true,petId:()=> 'main',getState:async()=>{throw Error('unexpected');},companion});
  const post=async input=>{const response=await api(new Request('http://localhost/api/life/companion',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({requestId:randomUUID(),...input})}));return {status:response.status,...await response.json()}};
  return {post,companion,state:()=>state,store,gate,uow};
}

test('联网开关与分项能力同时控制权威联网权限',async()=>{
  const f=fixture();assert.equal((await f.post({operation:'network',enabled:true})).status,200);
  assert.equal((await f.post({operation:'ability',ability:'search',action:'grant'})).status,200);
  assert.ok(f.state().life.constraints.permissions.includes('network'));
  assert.equal((await f.post({operation:'network',enabled:false})).status,200);
  assert.ok(!f.state().life.constraints.permissions.includes('network'));
  assert.equal((await f.post({operation:'config',intelligence:75})).status,200);
  assert.ok(!f.state().life.constraints.permissions.includes('network'));
});
test('探索和搜索设置接受新上限并拒绝超限值',async()=>{
  const f=fixture();
  assert.equal((await f.post({operation:'config',exploration:{dailyRuns:10,dailySearches:20}})).status,200);
  assert.equal(f.state().legacy.config.exploration.dailyRuns,10);
  assert.equal(f.state().legacy.config.exploration.dailySearches,20);
  assert.equal((await f.post({operation:'config',exploration:{dailyRuns:11}})).status,409);
  assert.equal((await f.post({operation:'config',exploration:{dailySearches:21}})).status,409);
  assert.equal(f.state().legacy.config.exploration.dailySearches,20);
});
test('身体调整的冲突和照料拒绝会返回失败，不伪装成成功',async()=>{
  const f=fixture(),revision=f.state().humanity.adjustmentRevision||0;
  assert.equal((await f.post({operation:'adjust',stats:{pain:25},expectedRevision:revision})).status,200);
  assert.equal((await f.post({operation:'adjust',stats:{pain:30},expectedRevision:revision})).status,409);
  assert.equal((await f.post({operation:'care',action:'not-real'})).status,409);
  assert.equal((await f.post({operation:'job',kind:'help'})).status,409);
});
test('调整尾巴会原子保存健康、疼痛和具名的模拟经历',async t=>{
  t.mock.timers.enable({apis:['Date'],now:Date.now()});
  const f=fixture();
  const reason='小明切除了你的尾巴';
  const input={operation:'adjust',stats:{},health:{tail:0},reason,expectedRevision:0,requestId:randomUUID()};
  const response=await f.post(input);
  assert.equal(response.status,200,response.error);
  assert.match(response.value.message,/经历已保存/);
  const state=f.state(),page=await f.companion.read('main',f.gate.signal);
  assert.equal(page.body.adjustmentReasons,true);
  assert.equal(page.body.adjustmentRevision,1);
  const tail=page.body.health.parts.find(part=>part.id==='tail');
  assert.equal(tail.value,0);
  assert.equal(tail.low,0);
  assert.equal(tail.cause,reason);
  assert.ok(page.body.stats.pain>=90);

  const events=state.life.events.filter(e=>e.type==='body.adjusted');
  assert.equal(events.length,1);
  assert.equal(events[0].payload.reason,reason);
  assert.deepEqual(events[0].payload.health,[{site:'tail',label:'尾巴',before:100,after:0}]);
  assert.match(interactionDescription(events[0],state),/小明切除了你的尾巴/);
  const prompt=bodyHealthPrompt(state.humanity,state.life);
  assert.ok(prompt.includes("当前痛苦度 "+page.body.stats.pain));
  assert.match(prompt,/小明切除了你的尾巴/);
  assert.doesNotMatch(humanityPrompt(state.humanity),/起因未知/);
  const memory=state.life.memories.find(m=>m.id==='body-experience:'+input.requestId);
  assert.deepEqual(memory.sourceIds,[events[0].eventId]);
  assert.equal(memory.valid,true);
  assert.match(memory.content,/小明切除了你的尾巴/);

  assert.equal((await f.post(input)).status,200);
  assert.equal((await f.post({...input,reason:'不同的原因'})).status,409);
  assert.equal((await f.post({...input,requestId:randomUUID(),health:{tail:80}})).status,409);
  assert.equal(f.state().life.memories.length,1);
  assert.equal(f.state().humanity.health.health.tail,0);

  let modelContext='';
  const model={agentDefaultModel:{currentSelection:()=>({provider:'test',model:'test'})},
    llm:{async *stream({system}){
      modelContext=system;
      yield {type:'text',text:'小明弄伤了我的尾巴，我现在很痛。'};
    }}};
  const chat=new CanonicalChat(f.store,f.gate,f.uow,{runAs:async(_id,_kind,run)=>run()},model,async()=>[]);
  const reply=await chat.turn({requestId:randomUUID(),petId:'main',actorId:'dad',channel:'desktop',text:'你尾巴怎么了？'},f.gate.signal);
  assert.match(modelContext,/小明切除了你的尾巴/);
  assert.ok(modelContext.includes('当前痛苦度 '+page.body.stats.pain));
  assert.match(reply,/很痛/);
});

test('身体调整拒绝无效部位、数值和原因，其他指标也可记录缘由',async t=>{
  t.mock.timers.enable({apis:['Date'],now:Date.now()});
  const f=fixture();
  const input={operation:'adjust',stats:{},health:{tail:0},reason:'测试的身体经历',expectedRevision:0};
  for(const invalid of [{reason:' '},{reason:'字'.repeat(301)},{health:{tail:-1}},{health:{tail:101}},
    {health:{unknown:0}},{health:{tail:'0'}},{stats:{pain:101}}]){
    const response=await f.post({...input,...invalid});
    assert.equal(response.status,409,response.error);
    assert.equal(f.state().life.events.length,0);
    assert.equal(f.state().life.memories.length,0);
  }
  const response=await f.post({operation:'adjust',stats:{pain:35},reason:'搬东西时手碰疼了',expectedRevision:0});
  assert.equal(response.status,200,response.error);
  assert.equal(f.state().humanity.stats.pain,35);
  assert.match(f.state().life.memories[0].content,/搬东西时手碰疼了/);
});

test('照料从一次已提交读取生成页面，无需调用写入接口',async t=>{
  t.mock.timers.enable({apis:['Date'],now:Date.now()});
  const f=fixture();
  let reads=0;
  const manager=createCompanionManagement(()=>assert.fail('unexpected adapter call'),undefined,()=>{},async id=>{
    reads++;
    return f.store.loadEnvelope(id);
  });
  const page=await manager.read('main',f.gate.signal);
  assert.equal(reads,1);
  assert.equal(page.body.stats.pain,f.state().humanity.stats.pain);
  assert.equal(page.config.intelligence,f.state().legacy.config.intelligence);
  assert.equal(page.diaryRevisionGuard,true);
});
test('照料面板只取真实回执，旧客户端仍收到身体快照',async()=>{
  const f=fixture();
  let snapshots=0;
  const adapter=createLegacyRequestAdapter({gate:f.gate,resolvePet:()=>({petId:'main'}),
    humanity:{snapshot:async()=>{snapshots++;return {stats:{}};}},
    service:async()=>({ok:true,status:'done',message:'已完成'})});
  const manager=createCompanionManagement(adapter);
  for(const action of ['water','rest','wake','explore']){
    const result=await manager.write('main',{operation:'care',action,requestId:randomUUID()},f.gate.signal);
    assert.equal(result.pending,false);
    assert.match(result.message,/已完成/);
  }
  assert.equal(snapshots,0);
  const legacy=await adapter('/humanity/care','POST',JSON.stringify({action:'water'}));
  assert.deepEqual(legacy.obj.state,{stats:{}});
  assert.equal(snapshots,1);
});
test('日记编辑有并发检查，未知接口与无效请求被拒绝',async()=>{
  const f=fixture();f.state().legacy.diaries['2026-01-01']={text:'原文'};
  assert.equal((await f.post({operation:'diary',action:'edit',date:'2026-01-01',text:'新内容',expectedText:'原文'})).status,200);
  const stale=await f.post({operation:'diary',action:'delete',date:'2026-01-01',expectedText:'原文'});assert.equal(stale.status,409);assert.match(stale.error,/已变化/);
  const long=await f.post({operation:'diary',action:'edit',date:'2026-01-01',text:'很长的日记'.repeat(900),expectedRevision:1});assert.equal(long.status,200,long.error);
  assert.equal((await f.post({operation:'diary',action:'delete',date:'2026-01-01',expectedRevision:1})).status,409);
  assert.equal((await f.post({operation:'wallet',action:'add',amount:100})).status,409);
  assert.equal((await f.post({operation:'memory',action:'add',text:'记忆',requestId:'short'})).status,409);
});
test('新增记忆同时进入成长页面使用的权威记忆与来源记录',async()=>{
  const f=fixture();assert.equal((await f.post({operation:'memory',action:'add',text:'记得一起看星星'})).status,200);
  const memory=f.state().life.memories.find(m=>m.content==='记得一起看星星');assert.ok(memory?.valid);
  assert.ok(memory.sourceIds.every(id=>f.state().life.events.some(e=>e.eventId===id)));
});
test('旧设置入口撤销联网后，后续保存不会重新授权',async()=>{
  const f=fixture();await f.post({operation:'network',enabled:true});await f.post({operation:'ability',ability:'search',action:'grant'});
  const manage=createLifeManagement(f.store,f.gate,f.uow,()=>({body:{},emotions:{}}));
  await manage('main',{kind:'revoke',permission:'network',reason:'测试',version:f.state().version});
  assert.equal(f.state().legacy.config.networkLearning,false);
  await f.post({operation:'config',intelligence:74});assert.ok(!f.state().life.constraints.permissions.includes('network'));
});
