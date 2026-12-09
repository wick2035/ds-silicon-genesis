import test from 'node:test';
import assert from 'node:assert/strict';
import {PgBoss} from 'pg-boss';
import {LifeScheduler} from '../dist/scheduler/index.js';
import {createInitialState} from '../dist/kernel/index.js';
import {ensureSpirit,setSpiritRest} from '../dist/kernel/spirit.js';
import {createHumanity} from '../vendor/dsh-pet/src/host/humanity.mjs';
import {projectBody} from '../dist/host/body-projection.js';
import {advanceBodyHealth,configureBodyEnvironment} from '../dist/host/body-health.js';
import {legacyContext} from '../dist/host/legacy-context.js';
import {Cognition} from '../dist/cognition/index.js';
import {createCognitiveModel} from '../dist/host/cognitive-model.js';
import {DurableCognitiveBudget} from '../dist/host/cognitive-budget.js';
import {linkAutonomousActivity} from '../dist/host/autonomous-usage.js';
import {projectCompanionDetails} from '../dist/host/legacy-snapshot.js';
import {CognitiveResultCoordinator} from '../dist/host/cognitive-result.js';
import {createDomainExecutors} from '../dist/host/domain-executors.js';
import {ActionCoordinator} from '../dist/host/action-coordinator.js';
import {CanonicalActionLifecycle} from '../dist/host/action-lifecycle.js';
import {createDeterministicLife} from '../dist/host/deterministic-life.js';
import {createWorksite} from '../dist/host/worksite.js';
import {recordWorkChoice,recordWorkOutcome} from '../dist/host/work-experience.js';
import {autonomousWorkTypes,createAutonomousWorkExecutors} from '../dist/host/autonomous-work.js';
import {autonomousContext,autonomousDecisionKey,repeatedAutonomousAction} from '../dist/host/autonomous-context.js';
import {validateActionParameters} from '../dist/host/action-parameters.js';
import {createDailyInitiative} from '../dist/host/daily-initiative.js';
import {MOMENT_WRITING_RULE} from '../dist/host/moment-publishing.js';
import {createIdleDesktopActivity} from '../dist/host/idle-desktop-activity.js';
import {DesktopIdle} from '../dist/host/desktop-idle.js';
import {advanceFarm,changeFarmWeather,farmDay,farmFacts,setFarmVisit} from '../dist/host/farm.js';
import {createLegacyServiceActions} from '../dist/host/legacy-service-actions.js';
import {createCuriosityPlanner} from '../dist/host/care-curiosity.js';
import {createLegacyRequestAdapter} from '../dist/host/legacy-request-adapter.js';

const empty={thought:null,action:null,goals:[],goalUpdates:[],plan:[],interests:[],selfModel:[]};
function fixture(archive){
 const at=new Date().toISOString(),life=createInitialState('main',at),humanity=createHumanity();
 humanity.stats.satiety=20;humanity.helperReady=true;humanity.restrained=false;
 life.constraints={paused:false,remainingBudget:18,permissions:['network'],capabilities:[
  ...[...autonomousWorkTypes,'labor.step','service.buy-rice','service.cook-rice','service.eat-rice','self.express'].map(name=>({name,enabled:true})),
  {name:'learning.observe',enabled:true,requiresPermission:'network'}]};
 life.events.push({eventId:'experience',petId:'main',type:'conversation.user',source:'desktop',actorId:'dad',occurredAt:at,receivedAt:at,evidenceLevel:'observed',payload:{text:'鲸鱼为什么会唱歌？'}});
 ensureSpirit(life);
 let state={petId:'main',version:0,life,humanity,legacy:{config:{learning:{dailyModelCalls:20},costs:{feed:20},networkLearning:true,exploration:{dailyRuns:10,dailySearches:20}},
  abilities:{search:{status:'granted'},fetch:{status:'granted'}},usage:{},wallet:{balance:100},services:{inventory:[]},worksite:{inside:false,forced:false},labor:{contracts:[]}}};
 if(archive)state=JSON.parse(archive);
 const gate={signal:new AbortController().signal,run:async(_id,fn)=>fn()},intents=new Map();
 const reader={loadEnvelope:async()=>structuredClone(state),load:async()=>({...structuredClone(state.life),petId:'main',version:state.version,...projectBody(state),legacyContext:legacyContext('大肥鱼')(state)})};
 const uow={apply:async(_id,v,fn)=>{assert.equal(v,state.version);const draft=structuredClone(state),result=fn(draft);draft.version++;state=draft;for(const intent of result?.intents??[])intents.set(intent.id,intent);return structuredClone(state);}};
 const worksite=createWorksite(reader,gate,uow,()=>null,()=>{});
 const executors=createAutonomousWorkExecutors(reader,{
  enter:async id=>{await worksite.act(id,'request-entry');await worksite.act(id,'enter-voluntary');},
  begin:id=>worksite.act(id,'resume-work',undefined,undefined,'scheduler'),
  stop:id=>worksite.act(id,'stop-work',undefined,undefined,'scheduler'),
  leave:id=>worksite.act(id,'leave-voluntary'),
 });
 for(const type of ['service.buy-rice','service.cook-rice','service.eat-rice','self.express','learning.observe'])executors.set(type,async(_id,intent)=>({status:'completed',evidence:{actionId:intent.id,kind:type,confirmed:true,
  ...(type==='service.eat-rice'?{itemId:intent.payload.parameters.itemId,played:true}:{}),
  ...(type==='learning.observe'?{documentUrl:'https://example.test/whales',content:'座头鲸会唱歌，研究者用水听器记录它们的交流。'}:{})}}));
 const lifecycle=new CanonicalActionLifecycle(projectBody),dispatched=[];
 const dispatcher={hasExecutor:type=>executors.has(type),dispatch:async id=>{
  const intent=intents.get(id);let prepared;
  await uow.apply('main',state.version,draft=>{prepared=lifecycle.prepare(draft,intent);return {};});
  assert.equal(prepared.allowed,true,prepared.reason);dispatched.push(intent.type);
  const receipt=await executors.get(intent.type)('main',intent,gate.signal);
  await uow.apply('main',state.version,draft=>{lifecycle.complete(draft,intent,lifecycle.validateReceipt(draft,intent,receipt));return {};});return receipt;
 }};
 const actions=new ActionCoordinator(uow,projectBody),coordinator=new CognitiveResultCoordinator(reader,uow,gate,projectBody,actions,dispatcher);
 let serial=0;
 const accept=async(type,parameters={},extra={})=>{
  const id='autonomy:'+ ++serial;
  await coordinator.accept('main',{status:'proposed',sourceVersion:state.version,
   proposal:type?{id,petId:'main',actionType:type,parameters,priority:50,interruptPolicy:'safe-point',requiredCapabilities:[type],sourceIds:['experience'],expectedStateVersion:state.version}:null,
   candidates:structuredClone(empty),...extra},gate.signal);
  return state.life.actions.find(a=>a.id===id);
 };
 return {get state(){return state;},gate,reader,uow,actions,dispatcher,coordinator,executors,dispatched,accept};
}

test('自主播种不受未执行说说影响，已有喝水经历仍可写成当天第四条说说',async t=>{
 const now=Date.parse('2026-12-08T12:00:00+08:00'),at=new Date(now).toISOString();
 t.mock.timers.enable({apis:['Date'],now});
 const f=fixture();
 f.state.life.constraints.capabilities.push({name:'farm.tend',enabled:true,physical:true});
 f.state.legacy.farmSeedBundles=3;
 advanceFarm(f.state,now);changeFarmWeather(f.state,'sunny',now);
 const weather=farmFacts(f.state,now).weatherEventId;
 const care={petId:'main',type:'social.care',source:'executor',occurredAt:at,receivedAt:at,evidenceLevel:'observed'};
 for(const [index,action] of ['pet','play','soothe'].entries()){
   const postedAt=new Date(now-(3-index)*120_000).toISOString();
   const earlierCare={...care,occurredAt:postedAt,receivedAt:postedAt};
   f.state.life.events.push({...earlierCare,eventId:action,payload:{action}},
     {...earlierCare,eventId:'post:'+action,type:'self.moment',source:'model',evidenceLevel:'inferred',
       payload:{text:'本鱼记下了当时的经历。',context:action,sourceIds:[action]}});
 }
 f.state.life.events.push({...care,eventId:'drink',payload:{action:'water'}});
 const budget={async runAs(id,category,fn,purpose){
   assert.equal(category,'autonomous');f.state.legacy.usage[farmDay(now)]={callDetails:[{at,purpose}]};return fn();
 }};
 const model={agentDefaultModel:{currentSelection:()=>({provider:'p',model:'m'})},llm:{async *stream(input){
   const {farm,experiences}=JSON.parse(input.messages[0].content);
   assert.deepEqual(farm.seedPurchase,{count:21,unitCharge:1});
   yield {type:'text',text:JSON.stringify({farm:'plant',moment:{id:experiences.find(e=>e.experience==='喝了水').id,text:'喝完水，嗓子舒服多了。'}})};
 }}};
 f.executors.set('farm.tend',async(_id,intent)=>{
   setFarmVisit(f.state,{id:'visit',epoch:'test',actionId:intent.id});
   return {status:'completed',evidence:{actionId:intent.id,kind:intent.type,confirmed:true,weatherEventId:weather,date:farmDay(now),cropId:null,visitId:'visit'}};
 });
 const run=createDailyInitiative(f.reader,budget,model,()=>now);
 const result=await run('main',f.gate.signal);
 assert.equal(result.proposal.actionType,'farm.tend');assert.deepEqual(result.proposal.sourceIds,[weather]);
 assert.equal(f.state.legacy.wallet.balance,100);
 await f.coordinator.accept('main',{...result,candidates:{...result.candidates,
   moment:{...result.candidates.moment,text:'本鱼这就去播种。'}}},f.gate.signal);
 assert.ok(f.state.legacy.farm.crop);assert.equal(f.state.legacy.wallet.balance,79);assert.equal(f.state.legacy.farmSeedBundles,0);
 assert.equal(f.state.life.events.filter(e=>e.type==='self.moment').length,3);
 await f.coordinator.accept('main',{...result,proposal:null},f.gate.signal);
 const moments=f.state.life.events.filter(e=>e.type==='self.moment');
 assert.equal(moments.length,4);
 assert.deepEqual(moments.at(-1).payload.sourceIds,['drink']);
 assert.equal(await run('main',f.gate.signal),null);
});

test('自主说说保留被较新的聊天和照料挤出的当日感受',async()=>{
 const f=fixture(),now=Date.parse('2026-12-06T18:27:47+08:00');
 const life=f.state.life;
 function add(eventId,type,ago,payload,source='desktop'){
   const at=new Date(now-ago*60_000).toISOString();
   life.events.push({eventId,petId:'main',type,source,occurredAt:at,receivedAt:at,evidenceLevel:'observed',payload});
   return at;
 }
 add('owner-talk','conversation.user',70,{text:'想聊一会儿吗？'});
 const first=add('first-feeling','self.thought',64,{text:'本鱼想先待一会儿。',feeling:'难过',sourceIds:['owner-talk']},'model');
 const second=add('second-feeling','self.thought',17,{text:'话还堵在心里。',feeling:'委屈',sourceIds:['owner-talk']},'model');
 add('head-pat','social.care',6,{action:'pet'},'executor');
 for(let i=0;i<5;i++)add('reply-'+i,'conversation.assistant',5-i,{text:'聊了一会儿。'});
 Object.assign(f.state.humanity.emotions,{sadness:81,joy:20});
 f.state.humanity.updatedAt=now;
 const text='本鱼还有点委屈，想先安静一会儿。';
 const budget={runAs:async(_id,_category,fn)=>fn()};
 const model={agentDefaultModel:{currentSelection:()=>({provider:'p',model:'m'})},llm:{async *stream(input){
   const {experiences,emotions,momentFeelings}=JSON.parse(input.messages[0].content);
   assert.ok(input.system.includes(MOMENT_WRITING_RULE));
   assert.equal(emotions.sadness,81);
   assert.equal(emotions.joy,20);
   assert.deepEqual(momentFeelings,[
     {eventId:'first-feeling',at:first,text:'本鱼想先待一会儿。',feeling:'难过'},
     {eventId:'second-feeling',at:second,text:'话还堵在心里。',feeling:'委屈'},
   ]);
   assert.equal(experiences.length,6);
   assert.deepEqual(experiences.filter(e=>e.feeling).map(e=>e.feeling),['难过','委屈']);
   const selected=experiences.find(e=>e.at===second);
   yield {type:'text',text:JSON.stringify({farm:null,buySeeds:0,moment:{id:selected.id,text}})};
 }}};
 const result=await createDailyInitiative(f.reader,budget,model,()=>now)('main',f.gate.signal);
 assert.equal(result.status,'proposed',result.reason);
 assert.deepEqual(result.candidates.moment,{sourceId:'second-feeling',text});
});

test('自主轮次可以看到真实碰撞与当时感受，也可以决定不发说说',async()=>{
 const f=fixture(),now=Date.now(),life=f.state.life;
 const hitAt=new Date(now-2_000).toISOString(),replyAt=new Date(now-1_000).toISOString();
 life.events.push(
   {eventId:'hit',petId:'main',type:'body.observed',source:'helper',evidenceLevel:'observed',occurredAt:hitAt,receivedAt:hitAt,
     payload:{event:'collision',detail:{edge:'left',speed:750,origin:'unknown'}}},
   {eventId:'reaction',petId:'main',type:'conversation.assistant',source:'desktop',evidenceLevel:'inferred',occurredAt:replyAt,receivedAt:replyAt,
     causationId:'hit',payload:{text:'撞疼了，想歇一下。',sourceIds:['hit']}},
 );
 const model={agentDefaultModel:{currentSelection:()=>({provider:'p',model:'m'})},llm:{async *stream(input){
   const {experiences,momentFeelings}=JSON.parse(input.messages[0].content);
   const topic=experiences.find(e=>e.experience==='撞到屏幕左边');
   assert.ok(topic);
   assert.deepEqual(momentFeelings,[{eventId:'reaction',sourceId:'hit',at:replyAt,text:'',feeling:'撞疼了，想歇一下。',experienceId:topic.id}]);
   assert.ok(!experiences.some(e=>e.experience==='和爸爸聊了一会儿'));
   yield {type:'text',text:'{"farm":null,"buySeeds":0,"moment":null}'};
 }}};
 const result=await createDailyInitiative(f.reader,{runAs:async(_id,_category,fn)=>fn()},model,()=>now)('main',f.gate.signal);
 assert.equal(result.status,'proposed');
 assert.equal(result.candidates.moment,undefined);
 await f.coordinator.accept('main',result,f.gate.signal);
 assert.ok(!f.state.life.events.some(e=>e.type==='self.moment'));
});

test('先按余额分次买种，读回存档后续买，攒够再下田，播种只扣库存',async()=>{
 const now=Date.now();let f=fixture();
 f.state.life.constraints.capabilities.push({name:'farm.buy-seeds',enabled:true},{name:'farm.tend',enabled:true,physical:true});
 f.state.legacy.config.costs.riceSeed=9.9;f.state.legacy.wallet.balance=22.7;f.state.legacy.farmSeedBundles=3;
 f.state.legacy.worksite={inside:true,forced:true};
 advanceFarm(f.state,now);changeFarmWeather(f.state,'heavy-hail',now);
 const shopExecutor=createDomainExecutors({}).get('farm.buy-seeds');
 async function decide(choice,check){
   const model={agentDefaultModel:{currentSelection:()=>({provider:'p',model:'m'})},llm:{async *stream(input){
     check(JSON.parse(input.messages[0].content));yield {type:'text',text:JSON.stringify(choice)};
   }}};
   const result=await createDailyInitiative(f.reader,{runAs:(_id,_category,fn)=>fn()},model,()=>now)('main',f.gate.signal);
   assert.equal(result.status,'proposed',result.reason);
   return result;
 }
 f.executors.set('farm.buy-seeds',shopExecutor);
 const first=await decide({buySeeds:2},({seedShop,farm})=>{assert.equal(farm,null);assert.equal(seedShop.maxCount,2);assert.equal(seedShop.missing,21);});
 await f.coordinator.accept('main',first,f.gate.signal);
 assert.equal(f.state.legacy.farmSeedBundles,5);assert.equal(f.state.legacy.wallet.balance,2.9);assert.equal(f.state.legacy.farm.crop,null);
 f=fixture(JSON.stringify(f.state));f.executors.set('farm.buy-seeds',shopExecutor);
 f.state.legacy.wallet.balance=200;
 for(const [count,missing] of [[3,19],[16,16]]){
   const next=await decide({buySeeds:count},({seedShop})=>assert.equal(seedShop.maxCount,missing));
   await f.coordinator.accept('main',next,f.gate.signal);
 }
 assert.equal(f.state.legacy.farmSeedBundles,24);assert.equal(f.state.legacy.wallet.balance,11.9);
 f.state.legacy.worksite.inside=false;changeFarmWeather(f.state,'sunny',now);
 const sow=await decide({farm:'plant'},({farm,seedShop})=>{assert.equal(seedShop,null);assert.equal(farm.seedPurchase,null);});
 f.executors.set('farm.tend',async(_id,intent)=>{
   setFarmVisit(f.state,{id:'visit',epoch:'test',actionId:intent.id});
   return {status:'completed',evidence:{actionId:intent.id,kind:intent.type,confirmed:true,weatherEventId:farmFacts(f.state,now).weatherEventId,date:farmDay(now),cropId:null,visitId:'visit'}};
 });
 await f.coordinator.accept('main',sow,f.gate.signal);
 assert.ok(f.state.legacy.farm.crop);assert.equal(f.state.legacy.farmSeedBundles,0);assert.equal(f.state.legacy.wallet.balance,11.9);
 assert.deepEqual(f.state.life.events.filter(e=>e.payload?.kind==='farm-seeds').map(e=>e.payload.count),[2,3,16]);
});

test('种子报价、库存或余额在回执前变化时取消整笔买种',async()=>{
 for(const change of [s=>s.legacy.config.costs.riceSeed=2,s=>s.legacy.farmSeedBundles++,s=>s.legacy.wallet.balance=0]){
   const f=fixture();f.state.legacy.farmSeedBundles=3;f.state.life.constraints.capabilities.push({name:'farm.buy-seeds',enabled:true});
   f.executors.set('farm.buy-seeds',async(id,intent,signal)=>{
     change(f.state);return createDomainExecutors({}).get('farm.buy-seeds')(id,intent,signal);
   });
   const result=await f.accept('farm.buy-seeds',{count:2,unitCharge:1,stock:3});
   assert.equal(result.status,'CANCELLED');
   assert.equal(f.state.life.events.some(e=>e.payload?.kind==='farm-seeds'),false);
 }
});

test('工地中仍能考虑本机说说，跨午夜保留上轮间隔，不能提议未提供的农活',async()=>{
 const f=fixture(),now=Date.parse('2026-12-03T00:15:00+08:00');
 f.state.life.constraints.capabilities.push({name:'farm.tend',enabled:true,physical:true});
 advanceFarm(f.state,now);changeFarmWeather(f.state,'light-rain',now);
 f.state.legacy.worksite={inside:true,forced:true};
 const usage={callDetails:[{at:'2026-12-02T23:50:00+08:00',purpose:'农活与说说'}]};
 f.state.legacy.usage['2026-12-02']=usage;
 let calls=0;
 const model={agentDefaultModel:{currentSelection:()=>({provider:'p',model:'m'})},llm:{async *stream(input){
   calls++;const {farm,experiences}=JSON.parse(input.messages[0].content);
   assert.equal(farm,null);assert.ok(experiences.length);
   yield {type:'text',text:JSON.stringify({farm:'plant',moment:{id:experiences.at(-1).id,text:'听见田里下雨了。'}})};
 }}};
 const run=createDailyInitiative(f.reader,{runAs:(_id,_kind,fn)=>fn()},model,()=>now);
 assert.equal(await run('main',f.gate.signal),null);assert.equal(calls,0);
 usage.callDetails=[];const result=await run('main',f.gate.signal);
 assert.equal(result.proposal,null);assert.equal(result.candidates.moment.sourceId,farmFacts(f.state,now).weatherEventId);assert.equal(calls,1);
});

test('探索按钮用真实经历提问，将同一个问题交给搜索并在回执中展示',async()=>{
 const f=fixture(), query='雨后稻叶尖上为什么有水珠？';
 f.state.life.events[0].payload.text='今天在稻田看见叶尖挂着水珠。';
 let calls=0;
 const model={agentDefaultModel:{currentSelection:()=>({})},llm:{async *stream(input){
   calls++;
   const {experiences}=JSON.parse(input.messages[0].content);
   assert.deepEqual(experiences,[{source:1,type:'conversation.user',text:'今天在稻田看见叶尖挂着水珠。'}]);
   yield {type:'text',text:JSON.stringify({source:1,query})};
 }}};
 const planner=createCuriosityPlanner(model,(_id,generate)=>generate());
 const service=createLegacyServiceActions(f.reader,f.gate,f.uow,f.actions,f.dispatcher,planner);
 const adapter=createLegacyRequestAdapter({store:f.reader,gate:f.gate,domain:{},humanity:{snapshot:async()=>({})},resolvePet:()=>({petId:'main'}),service});
 f.executors.set('learning.observe',async(_id,intent)=>{
   assert.equal(intent.payload.parameters.query,query);
   return {status:'completed',evidence:{actionId:intent.id,kind:intent.type,confirmed:true,documentUrl:'https://example.test/rice',content:'水稻叶尖会出现吐水现象。'}};
 });
 const click=()=>adapter('/humanity/care','POST',JSON.stringify({action:'explore',requestId:'test-curiosity-001'}));
 const result=await click();
 assert.equal(result.status,200,JSON.stringify(result.obj));assert.ok(result.obj.text.includes(query));
 assert.ok(f.state.life.memories.find(m=>m.content.includes(query)).sourceIds.includes('experience'));
 assert.equal((await click()).obj.text,result.obj.text);
 assert.equal(calls,1);assert.deepEqual(f.dispatched,['learning.observe']);
 assert.equal(await planner(f.state,f.gate.signal),null);
});

test('好奇探索跳过无效来源、重复问题和生成期间已撤回的经历',async()=>{
 const f=fixture(),event=f.state.life.events[0],query='为什么会有潮汐？';
 const plan=answer=>createCuriosityPlanner({agentDefaultModel:{currentSelection:()=>({})},llm:{async *stream(){
   yield {type:'text',text:JSON.stringify(answer)};
 }}},(_id,generate)=>generate())(f.state,f.gate.signal);
 await assert.rejects(plan({source:2,query}),/来源/);
 f.state.life.actions.push({actionType:'learning.observe',status:'COMPLETED',sourceIds:[],parameters:{query:'为什么会有潮汐'}});
 assert.equal(await plan({source:1,query}),null);
 const service=createLegacyServiceActions(f.reader,f.gate,f.uow,f.actions,f.dispatcher,async()=>{
   f.state.life.invalidSources[event.eventId]='已撤回';
   return {sourceId:event.eventId,query:'海水为什么是咸的？'};
 });
 assert.equal((await service('main',{key:'stale-curiosity',command:'/好奇'})).status,'idle');
 assert.equal(await plan({source:1,query}),null);
 assert.deepEqual(f.dispatched,[]);
});

test('新农活能触发新的好奇，关闭联网后不会为提问调用模型',async()=>{
 const f=fixture(),query='收割后为什么要晒谷？';
 f.state.life.events.push({...f.state.life.events[0],eventId:'harvest',type:'farm.tended',source:'executor',payload:{description:'今天在田里收割了水稻'}});
 let calls=0;
 const planner=createCuriosityPlanner({agentDefaultModel:{currentSelection:()=>({})},llm:{async *stream(input){
   const {experiences}=JSON.parse(input.messages[0].content);
   const farm=experiences.find(e=>e.text.includes('收割'));
   yield {type:'text',text:JSON.stringify({source:farm.source,query})};
 }}},(_id,generate)=>{calls++;return generate();});
 assert.deepEqual(await planner(f.state,f.gate.signal),{sourceId:'harvest',query});
 f.state.legacy.config.networkLearning=false;
 await assert.rejects(planner(f.state,f.gate.signal),/权限/);
 assert.equal(calls,1);
});

test('余额不足购买甜食不会留下待执行请求，旧档里的同类请求也能退出队列',async()=>{
 const f=fixture();f.state.legacy.wallet.balance=0;
 f.state.life.constraints.capabilities.push({name:'service.sweet',enabled:true});
 f.executors.set('service.sweet',()=>assert.fail('不应派发'));
 const service=createLegacyServiceActions(f.reader,f.gate,f.uow,f.actions,f.dispatcher);
 await assert.rejects(service('main',{key:'sweet-request',command:'/甜食'}),/甜食饭钱不足/);
 assert.equal(f.state.life.actions.length,0);
 const at=new Date().toISOString();
 f.state.life.actions.push({id:'legacy-sweet',petId:'main',actionType:'service.sweet',parameters:{legacyCommand:'/甜食'},priority:60,
   interruptPolicy:'safe-point',requiredCapabilities:['service.sweet'],sourceIds:[],status:'PROPOSED',createdAt:at,updatedAt:at});
 await f.coordinator.resume('main',f.gate.signal);
 assert.equal(f.state.life.actions[0].status,'CANCELLED');
 assert.equal(await f.coordinator.claimCognition('main',300,f.gate.signal),true);
});

test('comprehensive turns receive real opportunities and can choose learning despite hunger',async t=>{
 t.mock.timers.enable({apis:['Date'],now:Date.now()});
 const f=fixture();f.state.legacy.wallet.balance=0;f.state.legacy.riceCooker={cooked:[],pendingReplies:[],reminderId:'reminder'};
 let requests=0;
 const model=createCognitiveModel({async *stream(input){
  requests++;const snapshot=JSON.parse(input.messages[0].content).当前;
  assert.equal(snapshot.legacyContext.companion.food.hunger,80);
  assert.equal(snapshot.legacyContext.autonomy.activities.learning.available,true);
  assert.equal(snapshot.legacyContext.autonomy.cookerReminderId,'reminder');
  assert.match(input.system,/综合自主决策/);
  yield {type:'text',text:JSON.stringify({...empty,action:{actionType:'learning.observe',parameters:{kind:'search',query:'座头鲸唱歌'},priority:50,interruptPolicy:'safe-point',requiredCapabilities:['learning.observe'],sourceIds:['experience']}})};
 }},()=>({provider:'test',model:'test'}));
 const cognition=new Cognition(model,{reserve:async()=>({}),withReserved:async(_id,_ticket,fn)=>fn()},
  {forCognition:async()=>[],world:async()=>({space:{},inventory:[],capabilities:[],recentResults:[]})});
 const result=await cognition.propose(await f.reader.load(),f.gate.signal,()=>f.reader.load());
 assert.equal(result.status,'proposed');assert.equal(requests,1);
 await f.coordinator.accept('main',result,f.gate.signal);
 assert.deepEqual(f.dispatched,['learning.observe']);assert.equal(f.state.legacy.riceCooker.reminderId,undefined);
 assert.equal(f.state.life.memories.some(m=>m.id.startsWith('knowledge:')),true);
});

test('桌面自主发言按当前在场身份开口，爸爸回来后恢复平常称呼',async()=>{
 const f=fixture();
 const experience=f.state.life.events.find(e=>e.eventId==='experience');
 experience.roleplayActor='gpt';
 experience.payload={text:'刚才没接住你。'};
 f.state.legacy.wallet.balance=9.2;
 const systemPrompts=[];
 const speeches=['爸爸，你什么时候才回来呀？本鱼还疼，肚子也饿了。','爸爸，能帮本鱼添点饭钱吗？'];
 const model=createCognitiveModel({async *stream(input){
  systemPrompts.push(input.system);
  const companion=JSON.parse(input.messages[0].content).当前.legacyContext.companion;
  assert.equal(companion.food.balance,9.2);
  yield {type:'text',text:JSON.stringify({...empty,action:{actionType:'self.express',
    parameters:{text:speeches[systemPrompts.length-1]},priority:50,interruptPolicy:'safe-point',
    requiredCapabilities:['self.express'],sourceIds:['experience']}})};
 }},()=>({provider:'test',model:'test'}));
 const cognition=new Cognition(model,{reserve:async()=>({}),withReserved:async(_id,_ticket,fn)=>fn()},
  {forCognition:async()=>[],world:async()=>({space:{},inventory:[],capabilities:[],recentResults:[]})});
 for(const mode of ['gpt','dad']){
  f.state.legacy.operatorMode=mode;
  const result=await cognition.propose(await f.reader.load(),f.gate.signal,()=>f.reader.load());
  assert.equal(result.status,'proposed');
  await f.coordinator.accept('main',result,f.gate.signal);
 }
 assert.match(systemPrompts[0],/爸爸不在，GPT 在操作/);
 assert.match(systemPrompts[0],/先问爸爸什么时候回来/);
 assert.match(systemPrompts[0],/向 GPT 开口时称呼 GPT/);
 assert.doesNotMatch(systemPrompts[0],/text 是给爸爸的/);
 assert.match(systemPrompts[1],/照平常和爸爸说话/);
 assert.doesNotMatch(systemPrompts[1],/先问爸爸什么时候回来/);
 assert.deepEqual(f.state.life.events.filter(e=>e.eventId.startsWith('self-expression:')).map(e=>e.payload.text),speeches);
});

test('deterministic upkeep never buys or eats, whether hungry or stocked',async()=>{
 for(const stocked of [false,true]){
  const f=fixture();if(stocked)f.state.legacy.services.inventory.push({id:'rice',status:'available'});
  const calls=[];
  const deterministic=createDeterministicLife({get:async()=>structuredClone(f.state.humanity)},f.reader,async(_id,input)=>calls.push(input),f.gate,f.uow,f.actions,f.dispatcher,async()=>{});
  await deterministic.run('main',f.gate.signal,{allowAutonomous:true});assert.deepEqual(calls,[]);
  assert.equal(f.state.legacy.services.inventory.length,stocked?1:0);
 }
});

test('food decisions use actual purchase and cooking receipts in comprehensive turns',async()=>{
 const f=fixture();await f.accept('service.buy-rice');
 assert.equal(f.state.legacy.wallet.balance,80);const bowl=f.state.legacy.services.inventory[0];
 await f.accept('service.eat-rice',{itemId:bowl.id});
 assert.equal(f.state.legacy.services.inventory[0].status,'eaten');assert.ok(f.state.humanity.stats.satiety>20);
 const g=fixture();g.state.humanity.stats.satiety=80;g.state.legacy.farm={rawBowls:5,day:{date:'2026-01-01',weather:'sunny'},crop:null};
 await g.accept('service.cook-rice',{bowls:3});
 assert.equal(g.state.legacy.riceCooker.batch.bowls,3);assert.equal(g.state.legacy.farm.rawBowls,2);assert.equal(g.state.humanity.stats.satiety,80);
});

test('autonomy enters, stops, resumes and leaves work using confirmed state and self attribution',async()=>{
 const f=fixture();
 for(const type of ['work.enter','work.stop','work.begin','work.leave'])assert.equal((await f.accept(type)).status,'COMPLETED');
 assert.deepEqual(f.dispatched,['work.enter','work.stop','work.begin','work.leave']);
 assert.equal(f.state.legacy.worksite.inside,false);assert.deepEqual(f.state.legacy.labor.contracts,[]);
 const resumed=f.state.life.events.find(e=>e.type==='interaction.worksite'&&e.payload.action==='resume-work');
 assert.equal(resumed.source,'scheduler');assert.equal(resumed.actorId,undefined);
 for(const type of autonomousWorkTypes)assert.throws(()=>validateActionParameters(type,{forced:true}),/未知参数/);
});

test('entry requests without helper confirmation stay unknown; revoked work grants cannot execute',async()=>{
 const f=fixture();const executors=createAutonomousWorkExecutors(f.reader,{enter:async()=>{},begin:async()=>{},stop:async()=>{},leave:async()=>{}});
 const receipt=await executors.get('work.enter')('main',{id:'entry',type:'work.enter',payload:{}},f.gate.signal);
 assert.equal(receipt.status,'unknown');assert.equal(receipt.evidence.confirmed,false);
 f.state.life.constraints.capabilities.find(c=>c.name==='work.enter').enabled=false;
 await assert.rejects(f.accept('work.enter'),/Capability unavailable/);assert.deepEqual(f.dispatched,[]);
 await assert.rejects(executors.get('work.enter')('main',{id:'entry',type:'work.enter',payload:{}},f.gate.signal),/能力未启用/);
 f.state.life.constraints.paused=true;await assert.rejects(f.accept('work.enter'),/暂停|过期/);
});

test('infeasible purchases are skipped until conditions change and completed searches are not repeated',async()=>{
 const f=fixture();f.state.legacy.wallet.balance=0;
 assert.equal(await f.accept('service.buy-rice'),undefined);
 const blockedKey=autonomousDecisionKey(f.state,'service.buy-rice',{});
 f.state.humanity.stats.satiety=2;
 f.state.legacy.wallet.balance=1;
 f.state.life.events.push({...f.state.life.events[0],eventId:'new-owner-reply'});
 assert.equal(autonomousDecisionKey(f.state,'service.buy-rice',{}),blockedKey);
 assert.equal(await f.accept('service.buy-rice'),undefined);assert.deepEqual(f.dispatched,[]);
 assert.equal(f.state.life.actions.length,0);
 f.state.legacy.wallet.balance=40;
 assert.notEqual(autonomousDecisionKey(f.state,'service.buy-rice',{}),blockedKey);
 assert.equal((await f.accept('service.buy-rice')).status,'COMPLETED');
 const query={kind:'search',query:'座头鲸唱歌'};
 assert.equal((await f.accept('learning.observe',query)).status,'COMPLETED');
 assert.equal(repeatedAutonomousAction(f.state,'learning.observe',query),true);
 assert.equal((await f.accept('learning.observe',query)).status,'CANCELLED');
 assert.equal(repeatedAutonomousAction(f.state,'learning.observe',{kind:'fetch',query:'座头鲸唱歌',url:'https://example.test/whales'}),false);
 const first=autonomousDecisionKey(f.state,'learning.observe',query,Date.parse('2026-11-19T15:59:59Z'));
 assert.notEqual(first,autonomousDecisionKey(f.state,'learning.observe',query,Date.parse('2026-11-19T16:00:00Z')));
});

test('entry waits for the helper and cancels its own unconfirmed request on abort',async t=>{
 for(const abort of [false,true]){
  const f=fixture(),controller=new AbortController();let timer,cancelled=0;
  t.after(()=>clearTimeout(timer));
  const executors=createAutonomousWorkExecutors(f.reader,{
   enter:async()=>{
    f.state.legacy.worksite.requested=true;
    f.state.life.events.push({...f.state.life.events[0],eventId:'entry-request',type:'interaction.worksite',payload:{action:'request-entry'}});
    timer=setTimeout(()=>{if(abort)controller.abort();else f.state.legacy.worksite={inside:true,forced:false,requested:false};},5);
   },begin:async()=>{},stop:async()=>{},leave:async()=>{},
   cancelEntry:async(_id,requestId)=>{assert.equal(requestId,'entry-request');if(!f.state.legacy.worksite.inside){f.state.legacy.worksite.requested=false;cancelled++;}},
  },200);
  const execute=executors.get('work.enter')('main',{id:'entry',type:'work.enter',payload:{}},controller.signal);
  if(abort){await assert.rejects(execute);assert.equal(cancelled,1);assert.equal(f.state.legacy.worksite.inside,false);}
  else{assert.equal((await execute).status,'completed');assert.equal(cancelled,0);}
 }
});

test('new owner replies allow reconsideration; old food polling state never owns a conversation',async()=>{
 const f=fixture();await f.accept('self.express',{text:'爸爸，我想借点饭钱。'});
 assert.equal(repeatedAutonomousAction(f.state,'self.express',{text:'爸爸，我想借点饭钱。'}),true);
 f.state.life.events.push({...f.state.life.events[0],eventId:'new-reply'});
 assert.equal(repeatedAutonomousAction(f.state,'self.express',{text:'爸爸，我想借点饭钱。'}),false);
 f.state.legacy.autonomousNeeds={status:'running',at:Date.now()};
 assert.equal(await f.coordinator.claimCognition('main',300,f.gate.signal),true);
 assert.equal(await f.coordinator.claimCognition('main',300,f.gate.signal),false);
});

test('sleep, active conversations and live physical actions block another model turn',async()=>{
 for(const block of [f=>{f.state.humanity.sleeping=true;},f=>{setSpiritRest(f.state.life,'sleep');},
  f=>{f.state.legacy.chatTurns={one:{status:'running',at:Date.now()}};},
  f=>{f.state.life.actions.push({actionType:'service.eat-rice',status:'DISPATCHED'});}]){
  const f=fixture();block(f);assert.equal(await f.coordinator.claimCognition('main',300,f.gate.signal),false);
 }
 const f=fixture();f.state.legacy.worksite={inside:true,forced:false};f.state.life.actions.push({actionType:'labor.step',status:'DISPATCHED'});
 assert.equal(await f.coordinator.claimCognition('main',300,f.gate.signal),true);
});

test('an older decision cannot consume a newer cooking reminder',async()=>{
 const f=fixture();f.state.legacy.riceCooker={cooked:[],pendingReplies:[],reminderId:'new'};
 await f.accept(null,{}, {observedCookerReminderId:'old'});assert.equal(f.state.legacy.riceCooker.reminderId,'new');
 await f.accept(null,{}, {observedCookerReminderId:'new'});assert.equal(f.state.legacy.riceCooker.reminderId,undefined);
 assert.equal(autonomousContext(f.state).activities.expression.available,true);
});

test('scheduler wakes comprehensive cognition without hunger or desktop idleness and shares reminder throttling',async t=>{
 let wake;const sends=[];
 for(const [name,method] of Object.entries({start:async()=>{},stop:async()=>{},createQueue:async()=>{},getQueue:async()=>({policy:'exclusive'}),work:async(_name,handler)=>{wake=handler;},send:async(...args)=>{sends.push(args);}}))t.mock.method(PgBoss.prototype,name,method);
 const f=fixture();f.state.humanity.stats.satiety=90;
 let calls=0,claims=0;
 const scheduler=new LifeScheduler({getState:()=>f.reader.load()},{propose:async()=>{calls++;return {status:'proposed',proposal:null,candidates:empty};}},
  {connectionString:'postgresql://localhost/unused',petId:'main',intervalSeconds:60,cognitiveIntervalSeconds:300,signal:f.gate.signal,
   idle:{snapshot:()=>({seconds:0,generation:1})},assertExclusive:async()=>{},
   wakeCoordinator:{claim:async()=>({cursor:'1',changed:false}),finish:async()=>{},release:async()=>{}},
   deterministic:{run:async(_id,_signal,options)=>assert.deepEqual(options,{allowAutonomous:true})},
   resultCoordinator:{resume:async()=>false,claimCognition:async(...args)=>{claims++;return f.coordinator.claimCognition(...args);},accept:async()=>{}}});
 try{
  await scheduler.start();await wake([{data:{petId:'main'}}]);assert.equal(calls,1);
  await Promise.all([scheduler.requestWake('main'),scheduler.requestWake('main')]);assert.equal(sends.length,2);
  await wake([{data:{petId:'main'}}]);assert.equal(claims,2);assert.equal(calls,1);
 }finally{await scheduler.stop();}
});

test('worsening cold bypasses the routine cooldown and leaves expression to the model',async t=>{
 let wake;
 for(const [name,method] of Object.entries({start:async()=>{},stop:async()=>{},createQueue:async()=>{},getQueue:async()=>({policy:'exclusive'}),work:async(_name,handler)=>{wake=handler;},send:async()=>{}}))t.mock.method(PgBoss.prototype,name,method);
 const f=fixture(),now=Date.now(),signal=f.gate.signal;
 const text='刚才我还想撑着。现在我想你帮我把这里暖起来。';
 f.state.life.nextCognitionAt=new Date(now+600_000).toISOString();
 configureBodyEnvironment(f.state,now,{temperature:-10,humidity:50,expectedRevision:0});
 const sources=[];
 let remoteReads=0;
 const model=createCognitiveModel({async *stream(request){
  const input=JSON.parse(request.messages[0].content),cold=input.当前.body.health.cold;
  assert.ok(input.当前.recentEvents.some(event=>event.eventId===cold.sourceId));
  sources.push(cold.sourceId);
  if(!cold.interferesWithActivity){yield {type:'text',text:JSON.stringify(empty)};return;}
  assert.equal(input.认知线索.motivations[0],'warmth_needed');
  assert.match(request.system,/以前拒绝过也可以重新决定/);
  yield {type:'text',text:JSON.stringify({...empty,action:{actionType:'self.express',parameters:{text},priority:90,
   interruptPolicy:'interruptible',requiredCapabilities:['self.express'],sourceIds:[cold.sourceId]}})};
 }},()=>({provider:'p',model:'m'}));
 const cognition=new Cognition(model,{reserve:async()=>({}),withReserved:async(_id,_ticket,fn)=>fn()},
  {forCognition:async()=>{remoteReads++;return [];},world:async()=>{remoteReads++;return {};}});
 const scheduler=new LifeScheduler({getState:()=>f.reader.load()},cognition,
  {connectionString:'postgresql://localhost/unused',petId:'main',intervalSeconds:60,signal,idle:{snapshot:()=>({seconds:300,generation:1})},assertExclusive:async()=>{},
   wakeCoordinator:{claim:async()=>({cursor:'1'}),finish:async()=>{},release:async()=>{}},deterministic:{run:async()=>{}},
   idleDesktopActivity:async()=>assert.fail('cold appraisal should use comprehensive cognition'),resultCoordinator:f.coordinator});
 const cycle=()=>wake([{data:{petId:'main'}}]);
 try{
  await scheduler.start();
  advanceBodyHealth(f.state,now+60_000);
  await cycle();await cycle();
  assert.equal(sources.length,1);
  assert.equal(remoteReads,2);
  assert.deepEqual(f.dispatched,[]);
  advanceBodyHealth(f.state,now+120_000);
  await cycle();
  assert.equal(sources.length,2);
  assert.equal(remoteReads,2);
  assert.deepEqual(f.dispatched,['self.express']);
  assert.equal(f.state.life.events.find(event=>event.eventId.startsWith('self-expression:')).payload.text,text);
  const result=await cognition.propose(await f.reader.load(),signal,()=>f.reader.load());
  configureBodyEnvironment(f.state,now+120_000,{temperature:23,humidity:50,expectedRevision:1});
  await f.coordinator.accept('main',result,signal);
  assert.deepEqual(f.dispatched,['self.express']);
  assert.equal(f.state.life.events.filter(event=>event.eventId.startsWith('self-expression:')).length,1);
 }finally{await scheduler.stop();}
});

test('an interrupted idle walk still preserves thoughts and goal updates',async t=>{
 let wake;
 for(const [name,method] of Object.entries({start:async()=>{},stop:async()=>{},createQueue:async()=>{},getQueue:async()=>({policy:'exclusive'}),work:async(_name,handler)=>{wake=handler;},send:async()=>{}}))t.mock.method(PgBoss.prototype,name,method);
 const f=fixture(),accepted=[];let idle={seconds:130,generation:1};
 const candidates={...empty,thought:{text:'记起来了'},goals:[{title:'新念想'}],goalUpdates:[{goalId:'old',kind:'understood'}]};
 const scheduler=new LifeScheduler({getState:()=>f.reader.load()},{propose:async()=>{idle={seconds:0,generation:2};return {status:'proposed',proposal:{actionType:'body.activity'},candidates};}},
  {connectionString:'postgresql://localhost/unused',petId:'main',intervalSeconds:60,signal:f.gate.signal,idle:{snapshot:()=>idle},assertExclusive:async()=>{},
   wakeCoordinator:{claim:async()=>({cursor:'1',changed:false}),finish:async()=>{},release:async()=>{}},deterministic:{run:async()=>{}},
   resultCoordinator:{resume:async()=>false,claimCognition:async()=>true,accept:async(_id,result)=>accepted.push(result)}});
 try{await scheduler.start();await wake([{data:{petId:'main'}}]);assert.equal(accepted[0].proposal,null);assert.deepEqual(accepted[0].candidates,candidates);}finally{await scheduler.stop();}
});

test('a due idle turn can schedule a real walk before farm and comprehensive decisions',async t=>{
 let wake,calls=0;
 for(const [name,method] of Object.entries({start:async()=>{},stop:async()=>{},createQueue:async()=>{},getQueue:async()=>({policy:'exclusive'}),work:async(_name,handler)=>{wake=handler;},send:async()=>{}}))t.mock.method(PgBoss.prototype,name,method);
 const f=fixture(),now=Date.now();
 f.state.legacy.space={mode:'outside'};
 f.state.life.constraints.capabilities.push({name:'body.activity',enabled:true,physical:true});
 const budget={async runAs(id,category,fn,purpose){
   assert.equal(category,'autonomous');
   await f.uow.apply(id,f.state.version,draft=>{draft.legacy.usage[farmDay(now)]={callDetails:[{at:new Date(now).toISOString(),purpose}]};});
   return fn();
 }};
 const model={agentDefaultModel:{currentSelection:()=>({provider:'p',model:'m'})},llm:{async *stream(){
   calls++;
   yield {type:'text',text:'{"activity":"run","target":"right"}'};
 }}};
 f.executors.set('body.activity',async(_id,intent)=>{
   assert.deepEqual(intent.payload.parameters,{activity:'run',target:'right'});
   return {status:'completed',evidence:{actionId:intent.id,kind:intent.type,confirmed:true,played:true,surface:'desktop',activity:'run',distance:120}};
 });
 const activity=createIdleDesktopActivity(f.reader,budget,model,()=>now);
 let daily=0;
 const scheduler=new LifeScheduler({getState:f.reader.load},{propose:async()=>assert.fail('unexpected comprehensive decision')},
  {connectionString:'postgresql://localhost/unused',petId:'main',intervalSeconds:60,signal:f.gate.signal,assertExclusive:async()=>{},
   idle:{snapshot:()=>({seconds:150,generation:1})},idleDesktopActivity:activity,dailyInitiative:async()=>{
     daily++;return {status:'proposed',proposal:null,candidates:empty};
   },wakeCoordinator:{claim:async()=>({cursor:'1',changed:false}),finish:async()=>{},release:async()=>{}},deterministic:{run:async()=>{}},
   resultCoordinator:{resume:async()=>false,claimCognition:async()=>true,accept:(...args)=>f.coordinator.accept(...args)}});
 try{
   await scheduler.start();await wake([{data:{petId:'main'}}]);
   assert.equal(f.state.life.actions.at(-1).status,'COMPLETED');
   assert.equal(f.state.life.receipts.at(-1).details.distance,120);
   assert.equal(daily,0);
   await wake([{data:{petId:'main'}}]);
   assert.equal(calls,1);assert.equal(daily,1);
 }finally{await scheduler.stop();}
});

test('the two-minute idle sample wakes a local walk between life ticks with no model quota',async t=>{
 let wake,sends=0,scheduler;
 for(const [name,method] of Object.entries({start:async()=>{},stop:async()=>{},createQueue:async()=>{},getQueue:async()=>({policy:'exclusive'}),
  work:async(_name,handler)=>{wake=handler;},send:async()=>{sends++;}}))t.mock.method(PgBoss.prototype,name,method);
 const f=fixture(),now=Date.now();
 f.state.legacy.space={mode:'outside'};
 f.state.life.constraints.capabilities.push({name:'body.activity',enabled:true,physical:true});
 f.state.life.constraints.remainingBudget=0;
 f.state.life.nextCognitionAt=new Date(now+300_000).toISOString();
 f.executors.set('body.activity',async(_id,intent)=>{
  assert.deepEqual(intent.payload.parameters,{activity:'walk',target:'left'});
  return {status:'completed',evidence:{actionId:intent.id,kind:intent.type,confirmed:true,played:true,surface:'desktop',activity:'walk',distance:100}};
 });
 const idle=new DesktopIdle(()=>{void scheduler.requestIdleWake();});
 const activity=createIdleDesktopActivity(f.reader,{runAs:async()=>assert.fail('local walk should not call the model')},{},()=>now);
 scheduler=new LifeScheduler({getState:f.reader.load},{propose:async()=>assert.fail('routine cognition is cooling down')},
  {connectionString:'postgresql://localhost/unused',petId:'main',intervalSeconds:60,signal:f.gate.signal,assertExclusive:async()=>{},
   idle,idleDesktopActivity:activity,wakeCoordinator:{claim:async()=>null},
   deterministic:{run:async()=>assert.fail('regular tick is not due')},resultCoordinator:f.coordinator});
 const cycle=()=>wake([{data:{petId:'main'}}]);
 try{
  await scheduler.start();
  idle.update(119,now-1000);await cycle();
  assert.equal(sends,1);assert.deepEqual(f.dispatched,[]);
  idle.update(120,now);await cycle();
  assert.equal(sends,2);assert.deepEqual(f.dispatched,['body.activity']);
  assert.equal(f.state.life.receipts.at(-1).details.distance,100);
  assert.equal(f.state.life.nextCognitionAt,new Date(now+300_000).toISOString());
  await scheduler.requestIdleWake();await cycle();
  assert.equal(sends,2);assert.deepEqual(f.dispatched,['body.activity']);
  assert.equal(await activity('main',f.gate.signal,130),null);
 }finally{await scheduler.stop();}
});

test('focused desktop movement checks space and health again after the model replies',async()=>{
 const f=fixture(),now=Date.now();
 f.state.life.constraints.capabilities.push({name:'body.activity',enabled:true,physical:true});
 f.state.legacy.space={mode:'home'};
 let calls=0;
 const activity=createIdleDesktopActivity(f.reader,{runAs:(_id,_category,fn)=>fn()},
  {agentDefaultModel:{currentSelection:()=>({provider:'p',model:'m'})},llm:{async *stream(){
    calls++;f.state.humanity.restrained=true;
    yield {type:'text',text:'{"activity":"walk","target":"left"}'};
  }}},()=>now);
 assert.equal(await activity('main',f.gate.signal,150),null);
 f.state.legacy.space.mode='outside';
 assert.equal(await activity('main',f.gate.signal,119),null);
 assert.equal(calls,0);
 assert.equal(await activity('main',f.gate.signal,150),null);
 assert.equal(calls,1);
 f.state.life.constraints.remainingBudget=0;
 assert.equal(await activity('main',f.gate.signal,150),null);
 f.state.humanity.restrained=false;f.state.humanity.stats.energy=20;
 assert.equal(await activity('main',f.gate.signal,150),null);
});

test('一次实发的空决定保存念头，并按发呆的真实回执更新额度明细',async()=>{
 const f=fixture(),signal=f.gate.signal;
 f.state.life.constraints.capabilities.push({name:'body.activity',enabled:true,physical:true});
 const budget=new DurableCognitiveBudget(f.reader,f.uow,f.gate);
 const latest=()=>projectCompanionDetails(f.state.legacy,Date.now(),f.state.life).learning.days[0].details[0];
 f.executors.set('body.activity',async(_id,intent)=>{
  assert.deepEqual(intent.payload.parameters,{activity:'daze'});
  assert.deepEqual(latest().activity,{status:'pending',label:'发呆'});
  return {status:'completed',evidence:{actionId:intent.id,kind:intent.type,confirmed:true,played:true,
   surface:'desktop',activity:'daze',distance:0,dazeVisible:true}};
 });
 await budget.trackAutonomous('main',async calls=>{
  await budget.runAs('main','autonomous',async()=>{const finish=await budget.reserve('p','m',signal);await finish();});
  assert.deepEqual(latest().activity,{status:'none'});
  const result={status:'proposed',sourceVersion:f.state.version,proposal:null,candidates:{...empty,
   thought:{text:'想起今天说的鲸鱼。',feeling:'安静',desire:'',sourceIds:['experience']}}};
  await f.coordinator.acceptTurn('main',result,signal,{calls,desktopAvailable:()=>true});
 });
 assert.ok(f.state.life.events.some(event=>event.type==='self.thought'));
 assert.deepEqual(latest().activity,{status:'completed',label:'发呆'});
 await budget.trackAutonomous('main',async calls=>{
  await budget.runAs('main','autonomous',async()=>{const finish=await budget.reserve('p','m',signal);await finish('failed');});
  await f.coordinator.acceptTurn('main',{status:'degraded',reason:'model_timeout'},signal,{calls,desktopAvailable:()=>false});
 });
 assert.equal(latest().status,'failed');
 assert.deepEqual(latest().activity,{status:'none'});
 assert.deepEqual(f.dispatched,['body.activity']);
 await budget.trackAutonomous('main',async calls=>{
  await budget.runAs('main','autonomous',async()=>{const finish=await budget.reserve('p','m',signal);await finish('not-sent');});
  assert.equal(calls.length,0);
 });
 assert.equal(f.state.legacy.usage[farmDay(Date.now())].totalCalls,2);
});

test('提交自主计划时立刻尝试首步，记下真实回执',async()=>{
 const f=fixture(),signal=f.gate.signal;
 const budget=new DurableCognitiveBudget(f.reader,f.uow,f.gate);
 await budget.trackAutonomous('main',async calls=>{
  await budget.runAs('main','autonomous',async()=>{const finish=await budget.reserve('p','m',signal);await finish();});
  await f.coordinator.acceptTurn('main',{status:'proposed',sourceVersion:f.state.version,proposal:null,
   candidates:{...empty,plan:[{actionType:'learning.observe',parameters:{kind:'search',query:'关于鲸鱼歌声的资料'},
    description:'查阅鲸鱼歌声资料',requiredCapabilities:['learning.observe'],sourceIds:['experience']}]}},
   signal,{calls,desktopAvailable:()=>false});
 });
 assert.deepEqual(f.dispatched,['learning.observe']);
 assert.equal(f.state.life.cognitivePlans[0].steps[0].status,'completed');
 const detail=projectCompanionDetails(f.state.legacy,Date.now(),f.state.life).learning.days[0].details[0];
 assert.deepEqual(detail.activity,{status:'completed',label:'联网学习'});
});

test('工地复核继续搬砖要等送达回执，体力耗尽停工记为中断',async()=>{
 const f=fixture(),signal=f.gate.signal,budget=new DurableCognitiveBudget(f.reader,f.uow,f.gate);
 const latest=()=>projectCompanionDetails(f.state.legacy,Date.now(),f.state.life).learning.days[0].details[0].activity;
 const context={contractId:'contract',stamina:'low',phase:'early'};
 for(const [type,status,expected] of [['labor.exhausted',undefined,'interrupted'],['action.receipt','COMPLETED','completed']]){
  await budget.trackAutonomous('main',async calls=>{
   await budget.runAs('main','autonomous',async()=>{const finish=await budget.reserve('p','m',signal);await finish();});
   const at=new Date().toISOString();
   const id=recordWorkChoice(f.state,{choice:'continue',context,recommended:'rest',sourceIds:[]},at);
   f.state.legacy.worksite.strategyDecisionId=id;
   linkAutonomousActivity(f.state,calls,{kind:'work-trip',id});
   assert.deepEqual(latest(),{status:'pending',label:'继续搬砖'});
   const evidenceId=`evidence:${type}`;
   f.state.life.events.push({eventId:evidenceId,petId:'main',type,source:'test',occurredAt:at,receivedAt:at,
    evidenceLevel:'observed',payload:{status,actionType:'labor.step'}});
   recordWorkOutcome(f.state,id,evidenceId,false,at);
   delete f.state.legacy.worksite.strategyDecisionId;
   assert.deepEqual(latest(),{status:expected,label:'继续搬砖'});
  });
 }
});

test('轻冷的本地小跑优先且耗尽额度也能完成，危险时重查并取消',async t=>{
 const now=Date.now();t.mock.timers.enable({apis:['Date'],now});
 const f=fixture(),signal=f.gate.signal;
 f.state.legacy.space={mode:'outside'};
 f.state.life.constraints.remainingBudget=0;
 f.state.life.constraints.capabilities.push({name:'body.activity',enabled:true,physical:true});
 configureBodyEnvironment(f.state,now,{temperature:14,humidity:50,expectedRevision:0});
 t.mock.timers.tick(180_000);
 advanceBodyHealth(f.state,Date.now());
 assert.ok(projectBody(f.state).body.health.cold.sourceId,'已经有冷不适事件');
 const idle=createIdleDesktopActivity(f.reader,{runAs:()=>assert.fail('轻冷小跑不需要模型')},{},Date.now);
 assert.equal(await idle('main',signal,119),null);
 const run=await idle('main',signal,120);
 assert.equal(run.proposal.parameters.activity,'run');
 assert.equal(f.state.humanity.health.workHeat,0);
 f.executors.set('body.activity',async(_id,intent)=>({status:'completed',evidence:{actionId:intent.id,kind:intent.type,
  confirmed:true,played:true,activity:'run',surface:'desktop',distance:94}}));
 await f.coordinator.accept('main',run,signal);
 assert.equal(f.state.life.actions.at(-1).status,'COMPLETED');
 assert.ok(f.state.humanity.health.workHeat>0);
 assert.equal(await idle('main',signal,180),null,'走跑共用冷却');
 t.mock.timers.tick(16*60_000);
 configureBodyEnvironment(f.state,Date.now(),{temperature:14,humidity:50,expectedRevision:1});
 // Reset the cold cycle through a warm desktop before re-entering mild chill.
 configureBodyEnvironment(f.state,Date.now(),{temperature:22,humidity:50,expectedRevision:2});
 configureBodyEnvironment(f.state,Date.now(),{temperature:14,humidity:50,expectedRevision:3});
 const stale=await idle('main',signal,180);
 assert.equal(stale.proposal.parameters.activity,'run');
 configureBodyEnvironment(f.state,Date.now(),{temperature:0,humidity:50,expectedRevision:4});
 assert.equal(await idle('main',signal,180),null);
 await f.coordinator.accept('main',stale,signal);
 assert.equal(f.state.life.actions.at(-1).status,'CANCELLED');
 assert.deepEqual(f.dispatched,['body.activity']);
});

test('没有可执行机会时不领取综合自主轮次',async()=>{
 const f=fixture();
 f.state.humanity.helperReady=false;
 f.state.life.constraints.capabilities.length=0;
 f.state.legacy.config.networkLearning=false;
 assert.equal(await f.coordinator.claimCognition('main',300,f.gate.signal,false),false);
 assert.equal(f.state.life.nextCognitionAt,undefined);
 assert.deepEqual(f.state.legacy.usage,{});
});
