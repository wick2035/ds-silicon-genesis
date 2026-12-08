import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import pg from 'pg';
import {createHumanity} from '../vendor/dsh-pet/src/host/humanity.mjs';
import {advanceBodyHealth,bodyHealthPrompt,bodyHealthView,configureBodyEnvironment,enterBodyShelter,healthActionBlock,rescueBody,
  markColdAppraised,pendingColdAppraisal,recordWorkHeat,resumeBodyClock,syncBodyExposure} from '../dist/host/body-health.js';
import {createBodyCare} from '../dist/host/body-care.js';
import {CanonicalHumanityAdapter,describeHumanitySnapshot} from '../dist/host/humanity-adapter.js';
import {projectBody} from '../dist/host/body-projection.js';
import {projectDesktopWorld} from '../dist/host/legacy-snapshot.js';
import {CanonicalChat} from '../dist/host/chat-service.js';
import {checkFarmBody} from '../dist/host/farm-scene.js';
import {createWorksite} from '../dist/host/worksite.js';
import {ChatArchiveReader} from '../dist/storage/chat-write.js';
import {UnitOfWork} from '../dist/storage/uow.js';
import {buildCognitiveContext} from '../dist/host/cognitive-context.js';
import {createInteractionReactions,INTERACTION_QUIET_MS} from '../dist/host/interaction-reactions.js';
import {foodRequestPolicy} from '../dist/host/food-request.js';
import {createSurvivalSpeech,watchSurvivalSpeech} from '../dist/host/survival-speech.js';
import {DurableCognitiveBudget} from '../dist/host/cognitive-budget.js';

const minute=60_000, start=Date.parse('2026-12-08T23:50:00+08:00');
const episodeEvents=state=>state.life.events.filter(event=>event.type==='body.health').map(event=>event.payload.kind);
const gate={signal:new AbortController().signal,run:(_id,run)=>run()};

function oldSave(at=start) {
  return {petId:'main',version:0,legacy:{farm:{day:{weather:'light-rain'}}},
    humanity:{...createHumanity(at),helperReady:true,restrained:false},
    life:{events:[],actions:[],receipts:[],relationships:[],goals:[],memories:[],beliefs:[],commitments:[],
      invalidSources:{},constraints:{paused:false,permissions:[],capabilities:[],remainingBudget:0}}};
}

function fixture() {
  let now=start, state=oldSave();
  resumeBodyClock(state,now);
  const advance=(minutes)=>{now+=minutes*minute;advanceBodyHealth(state,now);};
  const applyCurrent=async(_id,change)=>{
    const next=structuredClone(state);
    advanceBodyHealth(next,now);
    change(next);
    syncBodyExposure(next,now);
    next.version++;
    state=next;
    return structuredClone(state);
  };
  const uow={applyCurrent,apply:async(_id,version,change)=>{
    assert.equal(version,state.version);
    return applyCurrent(_id,change);
  }};
  return {advance,uow,get state(){return state;},get now(){return now;},get view(){return bodyHealthView(state.humanity,now);}};
}

test('scene and desk conditions change the way she feels, and only confirmed exertion heats her',()=>{
  const f=fixture(), s=f.state;
  assert.equal(f.view.warmth,'舒适');
  s.legacy.farmVisit={id:'visit-1'};
  syncBodyExposure(s,f.now);
  f.advance(7);
  assert.equal(f.view.moisture,'潮湿');
  assert.equal(f.view.warmth,'冷');
  assert.equal(f.view.organs[1].value,100);
  delete s.legacy.farmVisit;
  syncBodyExposure(s,f.now);
  f.advance(12);
  assert.equal(f.view.moisture,'干燥');
  assert.equal(f.view.date,'2026-12-09');
  s.legacy.worksite={inside:true};
  syncBodyExposure(s,f.now);
  assert.equal(f.view.warmth,'舒适');
  recordWorkHeat(s,f.now,5);
  assert.equal(f.view.warmth,'暖');
  f.advance(4);
  assert.equal(f.view.warmth,'舒适');
  s.legacy.worksite.inside=false;
  configureBodyEnvironment(s,f.now,{temperature:'cool',humidity:'humid',expectedRevision:0});
  f.advance(20);
  assert.equal(f.view.warmth,'冷');
  assert.equal(f.view.moisture,'微潮');
  assert.equal(f.view.settings.revision,1);
});

test('thermal damage requires five minutes, and the lease never replays offline exposure',()=>{
  const f=fixture();
  configureBodyEnvironment(f.state,f.now,{temperature:'hot',humidity:'dry',expectedRevision:0});
  f.advance(5);
  assert.equal(f.view.status,'warning');
  assert.equal(f.view.organs[1].value,100);
  f.advance(4);
  assert.equal(f.view.organs[1].value,92);
  assert.equal(f.view.organs[5].value,92);
  const reload=JSON.parse(JSON.stringify(f.state)), restartAt=f.now+10*60*minute;
  resumeBodyClock(reload,restartAt);
  assert.equal(bodyHealthView(reload.humanity,restartAt).organs[1].value,92);
  advanceBodyHealth(reload,restartAt+minute);
  assert.equal(bodyHealthView(reload.humanity,restartAt+minute).organs[1].value,90);
});

test('numeric exposure supports old presets and distinguishes extreme cold from extreme heat',()=>{
  const old=fixture();
  old.state.humanity.health.settings={temperature:'cool',humidity:'humid',revision:4};
  syncBodyExposure(old.state,old.now);
  assert.deepEqual(old.view.settings,{temperature:14,humidity:85,revision:4});

  const cold=fixture(), hot=fixture();
  configureBodyEnvironment(cold.state,cold.now,{temperature:-100,humidity:0,expectedRevision:0});
  configureBodyEnvironment(hot.state,hot.now,{temperature:100,humidity:100,expectedRevision:0});
  assert.equal(cold.view.warmth,'极寒');
  assert.equal(cold.view.status,'warning');
  assert.equal(cold.view.humidity,0);
  assert.match(cold.view.symptoms.join('、'),/发麻/);
  assert.equal(hot.view.warmth,'极热');
  assert.equal(hot.view.status,'warning');
  assert.equal(hot.view.humidity,100);
  assert.match(hot.view.symptoms.join('、'),/口渴|头晕/);
  assert.equal(hot.view.wetness,0);
  const hydration=hot.state.humanity.stats.hydration, stamina=cold.state.humanity.stats.stamina;
  cold.advance(1);
  hot.advance(1);
  assert.equal(cold.view.organs.find(p=>p.id==='heart').value,70);
  assert.equal(hot.view.organs.find(p=>p.id==='heart').value,74);
  assert.ok(cold.view.parts.find(p=>p.id==='tail').value<100);
  assert.ok(cold.state.humanity.stats.stamina<stamina);
  assert.ok(cold.state.humanity.stats.pain>0);
  assert.ok(hot.view.organs.find(p=>p.id==='kidneys').value<100);
  assert.ok(hot.state.humanity.stats.hydration<hydration);

  configureBodyEnvironment(cold.state,cold.now,{temperature:22.5,humidity:62.5,expectedRevision:1});
  assert.deepEqual(cold.view.settings,{temperature:22.5,humidity:62.5,revision:2});
  for(const patch of [{temperature:-101},{temperature:101},{humidity:-1},{humidity:101}]){
    assert.throws(()=>configureBodyEnvironment(cold.state,cold.now,{temperature:23,humidity:50,expectedRevision:2,...patch}),/温度|湿度/);
  }
});

test('the desktop at -10°C allows more time to get help before the collapse timer starts',()=>{
  const f=fixture();
  configureBodyEnvironment(f.state,f.now,{temperature:-10,humidity:50,expectedRevision:0});
  assert.match(f.view.symptoms.join('、'),/发抖/);
  f.advance(15);
  assert.equal(f.view.organs.find(organ=>organ.id==='heart').value,6);
  assert.equal(f.view.collapseSeconds,undefined);
  assert.equal(episodeEvents(f.state).filter(kind=>kind==='help').length,1);
  f.advance(1);
  assert.equal(f.view.collapseSeconds,900);
});

test('rain wets the surface gradually and high humidity slows drying',()=>{
  const dry=fixture(), humid=fixture();
  for(const f of [dry,humid]){
    f.state.legacy.farm.day.weather='heavy-rain';
    f.state.legacy.farmVisit={id:'rain'};
    syncBodyExposure(f.state,f.now);
    assert.equal(f.view.humidity,100);
    assert.equal(f.view.wetness,0);
    f.advance(2);
    assert.equal(f.view.wetness,40);
    f.advance(2);
    assert.equal(f.view.moisture,'湿透');
    assert.equal(f.view.wetness,80);
    assert.ok(f.view.feel<f.view.ambient);
    delete f.state.legacy.farmVisit;
    configureBodyEnvironment(f.state,f.now,{temperature:23,humidity:f===dry?0:100,expectedRevision:0});
    f.advance(2);
  }
  assert.ok(dry.view.wetness<humid.view.wetness);
  assert.equal(dry.view.humidity,0);
  assert.equal(humid.view.humidity,100);
});

test('contact is directional and tracked once at the trusted observation boundary',async()=>{
  const f=fixture(), observer={};
  const human=new CanonicalHumanityAdapter({loadEnvelope:async()=>f.state},f.uow,gate,{},observer,()=>f.now);
  const contact={edge:'left',speed:2200};
  await human.react('main','collision',contact,'trusted-contact-1',observer);
  const first=f.view;
  assert.equal(first.parts.find(part=>part.id==='leftArm').value,80);
  assert.equal(first.parts.find(part=>part.id==='rightArm').value,100);
  assert.equal(first.organs.find(part=>part.id==='lungs').value,90);
  await human.react('main','collision',contact,'trusted-contact-1',observer);
  await human.react('main','collision',contact,'trusted-contact-2',observer); // Same physical cooldown.
  assert.deepEqual(f.view.parts,first.parts);
  f.advance(11);
  const arm=f.view.parts.find(part=>part.id==='leftArm');
  assert.equal(arm.low,90);
  assert.ok(arm.low<arm.value);
});

test('ongoing pain tracks current injuries after the temporary pain has worn off',()=>{
  const f=fixture(), human=f.state.humanity;
  human.stats.pain=0;
  human.health.health.torso=51;
  human.health.health.heart=78;
  assert.equal(projectBody(f.state).body.pain,29);
  assert.equal(describeHumanitySnapshot(human,f.now).stats.pain,29);
  assert.equal(human.stats.pain,0);
  f.advance(20);
  assert.equal(projectBody(f.state).body.pain,9);
  f.advance(10);
  assert.equal(projectBody(f.state).body.pain,0);
  human.stats.pain=65;
  assert.equal(projectBody(f.state).body.pain,65);
  assert.equal(projectBody(oldSave()).body.pain,3);
});

test('one core at 20 stops work, and two zeros are required to start the coma timer',()=>{
  const f=fixture(), s=f.state;
  s.humanity.health.health.heart=20;
  syncBodyExposure(s,f.now);
  assert.equal(f.view.status,'critical');
  assert.equal(f.view.collapseSeconds,undefined);
  for(const action of ['labor.step','work.begin','body.activity','farm.tend'])assert.match(healthActionBlock(s.humanity,action),/危重/);
  assert.equal(episodeEvents(s).filter(kind=>kind==='help').length,1);
  s.humanity.health.health.lungs=20;
  syncBodyExposure(s,f.now);
  assert.equal(f.view.collapseSeconds,undefined);
  s.humanity.health.health.heart=s.humanity.health.health.lungs=0;
  syncBodyExposure(s,f.now);
  assert.equal(f.view.collapseSeconds,900);
  f.advance(14);
  assert.equal(f.view.collapseSeconds,60);
  assert.equal(projectBody(f.state).emotions.fear,100);
  enterBodyShelter(s,f.now);
  f.advance(1);
  assert.equal(f.view.collapseSeconds,undefined);
  assert.equal(f.view.status,'critical');
  assert.equal(episodeEvents(s).filter(kind=>kind==='help').length,1);
});

test('survival speech has one independent opportunity per minute while conscious and outside a running chat',async t=>{
  t.mock.timers.enable({apis:['Date'],now:start});
  const f=fixture(),day='2026-12-08',calls={totalCalls:12,modelCalls:12,interactiveCalls:5};
  configureBodyEnvironment(f.state,f.now,{temperature:-14,humidity:30,expectedRevision:0});
  f.state.humanity.health.health.heart=f.state.humanity.health.health.lungs=0;
  syncBodyExposure(f.state,f.now);
  f.state.legacy.config={learning:{dailyModelCalls:12},modelBudget:{interactiveDailyCalls:5}};
  f.state.legacy.usage={[day]:{...calls}};
  f.state.life.spirit={value:0};
  const store={loadEnvelope:async()=>structuredClone(f.state),load:async()=>({version:f.state.version})};
  const budget=new DurableCognitiveBudget(store,f.uow,gate),published=[];
  let generation=0;
  const model={agentDefaultModel:{currentSelection:()=>({provider:'test',model:'test'})},llm:{async *stream({signal}){
    const release=await budget.reserve('test','test',signal);
    await release();
    ++generation;
    if(generation===3)f.state.legacy.chatTurns={overlap:{status:'running',at:f.now}};
    yield {type:'text',text:generation===1?'<quiet/>':'把温度调高一点，好吗？'};
  }}};
  const startSpeech=()=>createSurvivalSpeech(store,gate,f.uow,budget,model,'熟悉的鱼',text=>published.push(text),()=>f.now);
  const nextMinute=()=>{f.advance(1);t.mock.timers.tick(minute);};
  const run=speech=>speech('main',gate.signal);
  f.state.legacy.chatTurns={busy:{status:'running',at:f.now}};
  await run(startSpeech());
  assert.equal(generation,0);
  f.state.legacy.chatTurns={};
  await run(startSpeech());
  await run(startSpeech());
  assert.equal(generation,1);
  assert.deepEqual(published,[]);
  nextMinute();
  await run(startSpeech());
  assert.equal(published.length,1);
  nextMinute();
  await run(startSpeech());
  assert.equal(generation,3);
  assert.equal(published.length,1);
  f.advance(16);
  t.mock.timers.tick(16*minute);
  assert.equal(f.view.status,'unconscious');
  await run(startSpeech());
  assert.equal(generation,3);
  const {survivalSpeechDetails,...usage}=f.state.legacy.usage[day];
  assert.deepEqual(usage,calls);
  assert.equal(f.state.life.spirit.value,0);
  assert.deepEqual(survivalSpeechDetails.map(detail=>detail.status),['completed','completed','completed']);
  assert.equal(f.state.life.events.filter(event=>event.type==='conversation.assistant').length,1);
});

test('a survival model call crossing the minute boundary does not skip the next minute',async t=>{
  t.mock.timers.enable({apis:['Date','setTimeout'],now:start+minute-2000});
  const f=fixture(),controller=new AbortController(),times=[];
  f.state.humanity.health.health.heart=f.state.humanity.health.health.lungs=0;
  syncBodyExposure(f.state,f.now);
  let finish;
  const observe=watchSurvivalSpeech(async petId=>{
    assert.equal(petId,'main');
    times.push(Date.now());
    if(times.length===1)await new Promise(resolve=>{finish=resolve;});
  },controller.signal,()=>assert.fail('Survival minute failed'));
  observe(f.state);
  t.mock.timers.tick(1);
  t.mock.timers.tick(4000);
  assert.equal(times.length,1);
  finish();
  await new Promise(setImmediate);
  t.mock.timers.tick(1);
  assert.equal(times.length,2);
  assert.equal(Math.floor(times[1]/minute),Math.floor(times[0]/minute)+1);
  await new Promise(setImmediate);
  f.state.legacy.chatTurns={busy:{status:'running',at:Date.now()}};
  observe(f.state);
  t.mock.timers.tick(minute);
  assert.equal(times.length,2);
  f.state.legacy.chatTurns={};
  observe(f.state);
  t.mock.timers.tick(1);
  assert.equal(times.length,3);
  controller.abort();
});

test('weather danger asks for help and leaves her in the scene until the owner sends her to the hospital',async()=>{
  const f=fixture(), s=f.state;
  s.legacy.farmVisit={id:'rainy-visit'};
  s.legacy.farm.day.weather='heavy-rain';
  syncBodyExposure(s,f.now);
  f.advance(5);
  assert.equal(f.view.status,'warning');
  const care=createBodyCare(f.uow,()=>{},()=>f.now);
  await care.observe(s);
  assert.ok(f.state.legacy.farmVisit);
  assert.equal(f.view.sheltered,false);
  assert.equal(f.view.exposure,'稻田大雨');
  assert.equal(episodeEvents(f.state).filter(kind=>kind==='help').length,1);
  assert.equal(episodeEvents(f.state).filter(kind=>kind==='shelter').length,0);
  await care.write('main',{operation:'body-shelter',sheltered:true,requestId:randomUUID()});
  assert.equal(f.state.legacy.farmVisit,undefined);
  assert.equal(f.view.sheltered,true);
  assert.equal(f.view.exposure,'医院');
  assert.equal(episodeEvents(f.state).filter(kind=>kind==='shelter').length,1);
});

test('unconscious work and ordinary wake are blocked, and an episode is rescued once',async()=>{
  const f=fixture(), s=f.state;
  s.life.constraints.paused=true;
  s.legacy.worksite={inside:true,forced:true,workState:'running'};
  s.legacy.labor={contracts:[{id:'kept',status:'working',forced:true,workPermit:true,carrying:true,done:2,trips:3}]};
  s.humanity.health.health.heart=s.humanity.health.health.lungs=0;
  syncBodyExposure(s,f.now);
  f.advance(14);
  assert.equal(f.view.status,'critical');
  assert.equal(f.view.collapseSeconds,60);
  f.advance(1);
  assert.equal(f.view.status,'unconscious');
  const {unconscious,sleeping,confirmedSleep}=projectDesktopWorld(f.state,f.now);
  assert.deepEqual({unconscious,sleeping,confirmedSleep},{unconscious:true,sleeping:false,confirmedSleep:false});
  const locks=[];
  const care=createBodyCare(f.uow,id=>locks.push(id),()=>f.now);
  await care.observe(f.state);
  assert.equal(f.state.legacy.worksite.workState,'stopped');
  assert.equal(f.state.legacy.labor.contracts[0].done,2);
  assert.equal(f.state.legacy.labor.contracts[0].workPermit,false);
  const store={loadEnvelope:async()=>structuredClone(f.state)};
  const site=createWorksite(store,gate,f.uow,()=>null,()=>{});
  await assert.rejects(site.act('main','force-work'),/昏迷/);
  assert.throws(()=>checkFarmBody(f.state,f.now,false),/昏迷/);
  assert.match(healthActionBlock(f.state.humanity,'body.wake'),/抢救/);
  const chat=new CanonicalChat(store,gate,f.uow,{},null,async()=>[]);
  assert.match(await chat.turn({requestId:'unconscious-chat-01',petId:'main',actorId:'dad',channel:'desktop',text:'醒醒'},gate.signal),/昏迷/);
  assert.equal(await chat.qqTurn({petId:'main',scene:'group',messages:[{text:'醒醒',eventId:'later-message'}]},gate.signal),null);
  assert.ok(!f.state.life.events.some(event=>event.type==='conversation.assistant'));
  f.advance(120);
  assert.equal(f.view.organs[1].value,0);
  const request={operation:'body-rescue',requestId:randomUUID(),episodeId:f.view.unconsciousId};
  await assert.rejects(care.write('main',{...request,episodeId:'previous-episode'}),/变化/);
  await care.write('main',request);
  await care.write('main',request);
  assert.equal(episodeEvents(f.state).filter(kind=>kind==='rescued').length,1);
  assert.equal(f.view.status,'recovering');
  assert.equal(f.view.organs[1].value,40);
  assert.equal(f.state.legacy.worksite.inside,false);
  assert.ok(locks.length);
  f.advance(19);
  assert.equal(f.view.status,'recovering');
  f.advance(1);
  assert.equal(f.view.status,'stable');
  assert.equal(f.view.organs[1].value,60);
  assert.ok(healthActionBlock(f.state.humanity,'farm.tend'));
  await care.write('main',{operation:'body-shelter',requestId:randomUUID(),sheltered:false});
  assert.equal(healthActionBlock(f.state.humanity,'farm.tend'),undefined);
});

test('legacy health events inform chat and cognition of the interruption, recovery and return risk',()=>{
  const f=fixture(),s=f.state;
  configureBodyEnvironment(s,f.now,{temperature:-10,humidity:50,expectedRevision:0});
  s.humanity.stats.satiety=10;
  assert.equal(foodRequestPolicy(s,f.now).eligible,true);
  s.humanity.health.health.heart=s.humanity.health.health.lungs=0;
  syncBodyExposure(s,f.now);
  assert.equal(projectBody(s).body.continuity.untilUnconsciousSeconds,900);
  assert.equal(projectBody(s).emotions.fear,95);
  assert.equal(foodRequestPolicy(s,f.now).eligible,false);
  f.advance(15);
  const coma=f.view.unconsciousId;
  f.advance(12);
  rescueBody(s,f.now,coma);
  // Older archives already have the same observed transitions with a shorter description.
  s.life.events.find(e=>e.payload.kind==='collapse-risk').payload.description='多个核心器官衰竭，大肥鱼进入濒危倒计时';
  const reloaded=structuredClone(s);
  const {body,emotions}=projectBody(reloaded);
  const rescue=s.life.events.find(e=>e.payload.kind==='rescued');
  assert.equal(body.health.exposure,'医院');
  assert.equal(body.health.ambient,23);
  assert.deepEqual(body.continuity.desktopRisk,{temperature:-10,condition:'持续受冷'});
  assert.equal(body.continuity.episodes[0].blackoutSeconds,720);
  assert.ok(body.continuity.episodes[0].sourceIds.includes(rescue.eventId));
  assert.equal(body.continuity.untilUnconsciousSeconds,undefined);
  assert.equal(emotions.fear,65);
  assert.equal(foodRequestPolicy(s,f.now).eligible,false);
  const prompt=bodyHealthPrompt(reloaded.humanity,reloaded.life);
  assert.match(prompt,/昏迷期间没有你的见闻/);
  assert.match(prompt,/"blackoutSeconds":720/);
  assert.match(prompt,/"temperature":-10/);
  const workspace={...s.life,...projectBody(s),identity:{name:'大肥鱼',role:'桌宠'},sourceEvents:s.life.events};
  const projected=JSON.parse(buildCognitiveContext(workspace,{},{}).input);
  assert.equal(projected.当前.body.continuity.episodes[0].blackoutSeconds,720);
  assert.equal(projected.来源[rescue.eventId].type,'body.health');
  f.advance(8);
  assert.ok(projectBody(s).emotions.fear<emotions.fear);
  s.life.invalidSources[coma]='removed';
  assert.equal(projectBody(s).body.continuity.episodes[0].blackoutSeconds,undefined);
  assert.ok(!projectBody(s).body.continuity.episodes[0].sourceIds.includes(coma));
});

test('collapse cancels pending speech and a committed rescue gets one fresh reaction',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  const f=fixture(),s=f.state,controller=new AbortController(),calls=[],spoken=[];
  let finish;
  const observe=createInteractionReactions(s,async(_id,event,signal)=>{
    calls.push({event,signal});
    if(calls.length===1)return new Promise(resolve=>{finish=resolve;});
    return '我醒了，先在这里缓一缓。';
  },text=>spoken.push(text),controller.signal);
  const settle=async()=>{t.mock.timers.tick(INTERACTION_QUIET_MS);await new Promise(setImmediate);};
  s.humanity.health.health.heart=s.humanity.health.health.lungs=0;
  syncBodyExposure(s,f.now);
  observe(s);await settle();
  assert.match(calls[0].event.description,/可能失去意识/);
  f.advance(15);observe(s);
  assert.equal(calls[0].signal.aborted,true);
  finish('这是已经过时的回应。');await settle();
  assert.deepEqual(spoken,[]);
  rescueBody(s,f.now,f.view.unconsciousId);
  observe(s);observe(s);await settle();
  assert.equal(calls.length,2);
  assert.match(calls[1].event.description,/医院休养/);
  assert.deepEqual(calls[1].event.sourceIds,[s.life.events.at(-1).eventId]);
  assert.deepEqual(spoken,['我醒了，先在这里缓一缓。']);
  controller.abort();
});

test('accumulated discomfort limits activity even before organ damage',()=>{
  const f=fixture(),s=f.state;
  const discomfort=()=>s.life.events.filter(e=>e.payload.kind==='cold-discomfort');
  const setTemperature=temperature=>configureBodyEnvironment(s,f.now,{temperature,humidity:50,expectedRevision:f.view.settings.revision});
  const initial=projectBody(s);
  setTemperature(14);
  f.advance(2);assert.equal(discomfort().length,0);
  f.advance(1);assert.equal(discomfort().length,1);
  assert.equal(f.view.status,'stable');
  assert.equal(healthActionBlock(s.humanity,'body.activity'),undefined);
  f.advance(4);assert.equal(discomfort().length,1);
  f.advance(1);assert.equal(discomfort().length,2);
  assert.equal(f.view.status,'stable');
  assert.ok(f.view.organs.every(organ=>organ.value===100));
  assert.match(healthActionBlock(s.humanity,'body.activity'),/需要回暖/);
  assert.equal(healthActionBlock(s.humanity,'self.express'),undefined);
  assert.ok(projectBody(s).body.comfort<initial.body.comfort);
  assert.ok(projectBody(s).emotions.curiosity<initial.emotions.curiosity);
  assert.match(bodyHealthPrompt(s.humanity),/以前拒绝过也可以重新决定/);
  f.advance(15);assert.equal(discomfort().length,2);
  setTemperature(23);
  assert.equal(f.view.cold,undefined);
  assert.equal(healthActionBlock(s.humanity,'body.activity'),undefined);
  setTemperature(-10);
  f.advance(1);
  assert.equal(discomfort().length,3);
  assert.equal(f.view.cold.discomfort,32);
  assert.equal(f.view.status,'warning');
  f.advance(2);
  assert.equal(f.view.cold.discomfort,96);
  assert.match(discomfort().at(-1).payload.description,/冷痛持续压过其他感受/);
  assert.equal(f.view.cold.sourceId,discomfort().at(-1).eventId);
});

test('cold appraisal is reserved once per escalation and does not replay offline time',()=>{
  const f=fixture(),s=f.state;
  const setTemperature=temperature=>configureBodyEnvironment(s,f.now,{temperature,humidity:50,expectedRevision:f.view.settings.revision});
  setTemperature(-10);
  s.humanity.sleeping=true;
  f.advance(1);
  assert.equal(pendingColdAppraisal(s.humanity),undefined);
  assert.equal(f.view.cold.discomfort,32);
  resumeBodyClock(s,f.now+2*minute);
  assert.equal(f.view.cold.discomfort,32);
  s.humanity.sleeping=false;
  f.advance(3);
  const first=pendingColdAppraisal(s.humanity);
  assert.ok(first);
  markColdAppraised(s.humanity,first);
  assert.equal(pendingColdAppraisal(s.humanity),undefined);
  f.advance(1);
  assert.ok(pendingColdAppraisal(s.humanity));
  assert.notEqual(pendingColdAppraisal(s.humanity),first);
  setTemperature(23);
  assert.equal(pendingColdAppraisal(s.humanity),undefined);
});

test('after resuming a collapse countdown, unresolved severe cold can be reconsidered before coma',()=>{
  const f=fixture(),s=f.state;
  configureBodyEnvironment(s,f.now,{temperature:-14,humidity:50,expectedRevision:0});
  s.humanity.health.health.heart=s.humanity.health.health.lungs=0;
  syncBodyExposure(s,f.now);
  assert.equal(f.view.collapseSeconds,900);
  f.advance(1);
  const first=pendingColdAppraisal(s.humanity);
  assert.ok(first);
  markColdAppraised(s.humanity,first);
  resumeBodyClock(s,f.now);
  f.advance(2);
  const severe=pendingColdAppraisal(s.humanity);
  assert.ok(severe);
  assert.notEqual(severe,first);
  markColdAppraised(s.humanity,severe);
  f.advance(1);
  assert.equal(pendingColdAppraisal(s.humanity),undefined);
  f.advance(1);
  assert.equal(pendingColdAppraisal(s.humanity),severe);
  assert.equal(f.view.collapseSeconds,600);
  f.advance(10);
  assert.equal(f.view.status,'unconscious');
  assert.equal(pendingColdAppraisal(s.humanity),undefined);
});

const database=process.env.SILICON_BODY_TEST_POSTGRES_URL;
test('old JSONB archives and contact observations persist on isolated PostgreSQL',
  {skip:!database},async()=>{
    const url=new URL(database);
    assert.equal(url.hostname,'127.0.0.1');
    assert.match(url.pathname,/^\/silicon_body_test_[a-f0-9]+$/u);
    const db=new pg.Client({connectionString:database,connectionTimeoutMillis:3000});
    await db.connect();
    try {
      await db.query(await readFile(new URL('../src/storage/schema.sql',import.meta.url),'utf8'));
      await db.query(await readFile(new URL('../src/storage/impact-journal.sql',import.meta.url),'utf8'));
      const save=oldSave();
      save.humanity.stats.pain=27;
      await db.query('INSERT INTO silicon_genesis.life_state_base(pet_id,version,payload) VALUES($1,0,$2::jsonb)',[save.petId,save]);
      const archive=new ChatArchiveReader();
      const uow=new UnitOfWork({connect:async()=>({query:db.query.bind(db),release(){}})},gate,archive);
      assert.equal((await archive.read(db,'main')).humanity.health,undefined);
      await uow.applyCurrent('main',draft=>{resumeBodyClock(draft,start);return {};});
      const care=createBodyCare(uow,()=>{},()=>start);
      const setting={operation:'body-environment',requestId:randomUUID(),temperature:'hot',humidity:'dry',expectedRevision:0};
      await care.write('main',setting);
      await care.write('main',setting);
      const persisted=await new ChatArchiveReader().read(db,'main');
      assert.equal(persisted.humanity.stats.pain,27);
      assert.equal(persisted.humanity.health.settings.revision,1);
      assert.equal(bodyHealthView(persisted.humanity,start).ambient,37);
      assert.equal(persisted.version,3);
      const helper={};
      const human=new CanonicalHumanityAdapter({loadEnvelope:id=>archive.read(db,id)},uow,gate,{},helper,()=>start);
      await human.react('main','knock',{count:6},'trusted-db-hit-01',helper);
      await human.react('main','knock',{count:6},'trusted-db-hit-01',helper);
      const observed=await new ChatArchiveReader().read(db,'main');
      assert.equal(bodyHealthView(observed.humanity,start).parts[0].value,96);
      assert.equal(observed.life.events.filter(event=>event.eventId==='body-observation:trusted-db-hit-01').length,1);
    }finally{await db.end();}
  });
