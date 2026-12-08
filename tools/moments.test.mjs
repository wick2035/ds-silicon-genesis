import test from 'node:test';
import assert from 'node:assert/strict';
import {Cognition} from '../dist/cognition/index.js';
import {CognitiveResultCoordinator} from '../dist/host/cognitive-result.js';
import {createLifeApi, createLifeManagement} from '../dist/host/life-api.js';
import {createInitialState, invalidateDependents} from '../dist/kernel/index.js';
import {appendMoment, momentPublication} from '../dist/host/moment-publishing.js';
import {CanonicalHumanityAdapter} from '../dist/host/humanity-adapter.js';
import {createHumanity} from '../vendor/dsh-pet/src/host/humanity.mjs';
import {momentEventType, momentSources, recentMomentFeelings, selectMomentEvents} from '../dist/kernel/moments.js';

function event(id, type, at, payload, extra = {}) {
  const stamp = new Date(at).toISOString();
  return {eventId:id, petId:'main', type, source:'fixture', occurredAt:stamp, receivedAt:stamp, evidenceLevel:'observed', payload, ...extra};
}

test('说说选题有真实近期来源，同一件事和账目流水不会重复占位', () => {
  const now = Date.parse('2026-11-19T14:00:00Z');
  const history = {invalidSources:{}, events:[
    event('rain', 'farm.weather', now - 18_000_000, {weather:'light-rain'}),
    event('rain-thought', 'self.thought', now - 60_000, {text:'我还惦记着苗', sourceIds:['rain']}),
    event('wallet', 'wallet', now - 10_000, {text:'饭钱到账'}),
    event('wallet-thought', 'self.thought', now - 5000, {text:'我想留着下次用', sourceIds:['wallet']}),
    event('absent-source', 'self.thought', now - 3000, {sourceIds:['missing']}),
    event('fail', 'action.receipt', now - 1000, {actionType:'labor.step', status:'FAILED'}),
    event('old', 'farm.tended', now - 90_000_000, {operation:'harvest'}),
    event('post', momentEventType, now - 10_800_000, {sourceIds:['rain']})
  ]};
  assert.deepEqual([...momentSources(history, now)], [['wallet-thought', '爸爸调整了饭钱']]);
  history.invalidSources.wallet = '已删除';
  assert.equal(momentSources(history, now).size, 0);
});

test('真实拖拽和碰撞优先保留，连续反弹合并，反应只为对应经历提供感受', () => {
  const now=Date.parse('2026-12-07T12:40:00+08:00');
  const desktop={source:'desktop'}, helper={source:'helper'}, legacy={source:'canonical-legacy'};
  const contact=(id,ago,detail,extra={})=>event(id,'body.observed',now-ago,{event:'collision',detail,...extra},helper);
  const history={invalidSources:{deleted:'已删除'},memories:[],events:[
    event('drag','interaction',now-90_000,{text:'爸爸开始拖动我'},legacy),
    event('drag-request','interaction.requested',now-89_000,{kind:'physical',physicalSourceId:'drag'},helper),
    event('drag-reply','conversation.assistant',now-88_000,{text:'突然被提起来，有点晕。'},{...desktop,causationId:'drag-request'}),
    event('flight','interaction',now-87_000,{text:'我开始飞行，尚不知道是否发生碰撞'},legacy),
    contact('throw-hit',86_000,{origin:'user-throw',edge:'left',speed:1500}),
    contact('bounce',85_800,{origin:'user-throw',edge:'floor',speed:450}),
    contact('unattributed',60_000,{origin:'unknown',edge:'right',speed:800},{feeling:'撞疼了'}),
    contact('small-rebound',59_500,{origin:'unknown',edge:'right',speed:210}),
    contact('invalid-edge',59_000,{origin:'unknown',edge:'seam',speed:800}),
    event('impact-reply','conversation.assistant',now-58_000,{text:'尾巴撞得有点麻！'},{...desktop,causationId:'throw-hit'}),
    event('deleted','conversation.assistant',now-57_000,{text:'已删除的感受'},{...desktop,causationId:'bounce'}),
    ...Array.from({length:7},(_,i)=>event('chat-'+i,'conversation.assistant',now-10_000+i,{text:'正常聊天'},desktop)),
    event('reported','body.observed',now-100,{event:'collision',detail:{edge:'floor',speed:900}},{...helper,evidenceLevel:'reported'}),
  ]};
  const sources=momentSources(history,now), topics=selectMomentEvents(history,sources,now);
  assert.equal(sources.get('drag'),'在桌面上被拖动了');
  assert.equal(sources.get('bounce'),'被甩出去后撞到屏幕底边');
  assert.equal(sources.get('small-rebound'),'撞到屏幕右边');
  for(const id of ['flight','drag-reply','impact-reply','reported','invalid-edge'])assert.equal(sources.has(id),false,id);
  assert.equal(topics.length,6);
  assert.ok(topics.some(topic=>topic.eventId==='drag'));
  assert.ok(topics.some(topic=>topic.eventId==='small-rebound'));
  assert.ok(!topics.some(topic=>topic.eventId==='unattributed'));
  assert.deepEqual(recentMomentFeelings(history,now,topics).map(({sourceId,feeling})=>[sourceId,feeling]),[
    ['drag','突然被提起来，有点晕。'],['small-rebound','撞疼了'],
  ]);
  assert.deepEqual(recentMomentFeelings(history,now,[history.events.find(e=>e.eventId==='bounce')]).map(({sourceId,feeling})=>[sourceId,feeling]),[
    ['bounce','尾巴撞得有点麻！'],
  ]);
  const live=momentPublication(history,now);
  assert.ok(live.sources.some(item=>item.sourceId==='drag'&&item.context==='在桌面上被拖动了'));
  assert.ok(live.momentFeelings.some(item=>item.sourceId==='drag'));
  assert.equal(live.recent.length,0);
  assert.equal(appendMoment(history,'main',{sourceId:'throw-hit',text:'撞到屏幕边上时，尾巴有点麻。'},'post',now).status,'COMPLETED');
  assert.equal(momentSources(history,now+120_000).has('bounce'),false);
  assert.equal(momentSources(history,now+120_000).has('small-rebound'),true);
});

test('碰撞实际触发的痛感随观察保存，冷却期内的反弹沿用同一次经历', async () => {
  let now=Date.parse('2026-12-07T12:40:00+08:00');
  const draft={humanity:createHumanity(now),life:createInitialState('main',new Date(now).toISOString())};
  const observer={}, signal=new AbortController().signal;
  const uow={applyBodyObservation:async(_id,edit,committed)=>{edit(draft);committed();}};
  const adapter=new CanonicalHumanityAdapter({},uow,{signal}, {},observer,()=>now);
  const detail={edge:'floor',speed:800};
  await adapter.react('main','collision',detail,'first-hit',observer);
  now+=10;
  await adapter.react('main','collision',detail,'next-hit',observer);
  const first='body-observation:first-hit',next='body-observation:next-hit';
  assert.equal(draft.life.events.find(e=>e.eventId===first).payload.feeling,'撞疼了');
  assert.equal(draft.life.events.find(e=>e.eventId===next).payload.feeling,undefined);
  const live=momentPublication(draft.life,now);
  assert.deepEqual(live.sources.map(x=>x.sourceId),[next]);
  assert.deepEqual(live.momentFeelings.map(({eventId,sourceId,feeling})=>[eventId,sourceId,feeling]),[[first,next,'撞疼了']]);
});

test('GPT 操作期间的碰撞沿用事发身份，聊天自称不会切换在场状态', () => {
  const now=Date.parse('2026-11-20T16:15:00+08:00');
  const gpt=event('gpt-present','operator.presence',now-68*60_000,{mode:'gpt'},{source:'life-ui'});
  const history={invalidSources:{},memories:[],events:[gpt,
    event('pretend','conversation.user',now-12*60_000,{text:'爸爸回来了'},{source:'desktop',actorId:'dad',roleplayActor:'gpt'}),
    event('hit','body.observed',now-7*60_000,{event:'collision',detail:{edge:'left',speed:1400,origin:'user-throw'}},{source:'helper'}),
    event('rebound','body.observed',now-7*60_000+50,{event:'collision',detail:{edge:'left',speed:300,origin:'unknown'}},{source:'helper'}),
    event('return','operator.presence',now+1000,{mode:'dad'},{source:'helper'}),
  ]};
  const live=momentPublication(history,now);
  assert.deepEqual(live.momentPresence,{operator:'GPT',since:gpt.occurredAt});
  assert.equal(live.sources.find(source=>source.sourceId==='hit').context,'被GPT甩出去后撞到屏幕左边');
  assert.equal(momentSources(history,now).get('rebound'),'撞到屏幕左边');
  assert.equal(momentPublication(history,now+1000).momentPresence.operator,'爸爸');
  assert.equal(momentSources(history,now+1000).get('hit'),'被GPT甩出去后撞到屏幕左边');
  assert.throws(()=>appendMoment(history,'main',{sourceId:'hit',
    text:'撞得好疼……不过爸爸回来了，本鱼心里踏实多了。'},'post',now),/在场记录/);
  assert.equal(appendMoment(history,'main',{sourceId:'hit',
    text:'本鱼撞到了屏幕边沿，疼得想歇一会儿。GPT 说的「爸爸回来了」是个玩笑。'},'post',now).status,'COMPLETED');
});

test('当天说说感受保留不同情绪，并排除前一日、未来和失效依据', () => {
  const now = Date.parse('2026-12-07T00:20:00+08:00');
  const previousDay = now - 21 * 60_000;
  const history = {invalidSources:{retracted:'已撤下','memory:deleted-note':'已删除'}, events:[
    event('pat', 'social.care', previousDay, {action:'pet'}),
    event('old', 'self.thought', previousDay, {text:'昨天很高兴',feeling:'开心',sourceIds:['pat']}),
    event('retracted', 'conversation.user', now - 10_000, {}),
    event('lost-origin', 'self.thought', now - 9000, {feeling:'委屈',sourceIds:['retracted']}),
    event('unknown-origin', 'self.thought', now - 8000, {feeling:'委屈',sourceIds:['missing']}),
    event('deleted-note', 'self.thought', now - 7000, {feeling:'委屈',sourceIds:['pat']}),
    event('earlier', 'self.thought', now - 6000, {text:'先歇一下',feeling:'有点累',sourceIds:['pat']}),
    event('happy', 'self.thought', now - 5000, {text:'刚才真想笑',feeling:'开心',sourceIds:['pat']}),
    event('mixed', 'self.thought', now - 4000, {text:'本鱼还是想坐一会儿',feeling:'难过，也觉得有人陪着',sourceIds:['pat']}),
    event('quiet', 'self.thought', now - 3000, {text:'想安静待着',feeling:'平静',sourceIds:['pat']}),
    event('missing-feeling', 'self.thought', now - 2000, {text:'本鱼先坐着',feeling:' ',sourceIds:['pat']}),
    event('future', 'self.thought', now + 1000, {feeling:'开心',sourceIds:['pat']}),
  ]};
  const readings = recentMomentFeelings(history, now);
  assert.deepEqual(readings.map(item=>[item.eventId,item.feeling]), [
    ['happy','开心'], ['mixed','难过，也觉得有人陪着'], ['quiet','平静'],
  ]);
  assert.equal(readings[1].text, '本鱼还是想坐一会儿');
  assert.deepEqual(recentMomentFeelings(history, Date.parse('2026-12-08T00:00:00+08:00')), []);
  history.events.push(event('posted', momentEventType, now - 1000, {sourceIds:['mixed']}));
  assert.deepEqual(selectMomentEvents(history, momentSources(history, now), now), []);
  assert.deepEqual(recentMomentFeelings(history, now), readings);
});

test('说说拒绝未执行的浇水和喝水，只有所选经历的有效完成记录可以支持叙述', () => {
  const now = Date.parse('2026-12-08T13:16:00+08:00');
  const life = createInitialState('main', new Date(now).toISOString());
  life.events.push(
    event('hit','body.observed',now-5000,{event:'collision',detail:{edge:'left',speed:800}},{source:'helper'}),
    event('rain','farm.weather',now-4000,{weather:'light-rain'}),
    event('failed','action.receipt',now-3000,{actionType:'farm.tend',status:'FAILED'}),
    event('fertilized','farm.tended',now-2000,{operation:'fertilize'}),
  );
  const post = (sourceId,text) => appendMoment(life,'main',{sourceId,text},'post',now);
  for (const text of [
    '本鱼被甩去撞了屏幕左边，不过稻子不能渴着，我去浇水。',
    '本鱼今天在田里都抽穗了，先浇点水。渴得慌，先灌了两口水。',
    '刚灌了几口水，舒服点了。太阳这么足，田该浇一浇——本鱼去忙活啦。',
    '本鱼撞到了屏幕，刚给田里浇了水。',
    '本鱼还没浇水但马上去浇水。',
  ]) assert.throws(() => post('hit',text),/实际完成|完成记录/,text);
  assert.throws(() => post('rain','本鱼给稻苗浇完水了。'),/完成记录/);
  assert.throws(() => post('fertilized','本鱼给稻苗浇完水了。'),/完成记录/);
  for (const text of ['本鱼灌了两口水。','本鱼刚喝了点水。']) assert.throws(() => post('hit',text),/完成记录/);
  assert.ok(!life.events.some(event => event.type === momentEventType));

  life.events.push(event('receipt','action.receipt',now-1500,{actionType:'farm.tend',status:'COMPLETED'}),
    event('water','farm.tended',now-1500,{operation:'water',sourceIds:['receipt']}),
    event('thought','self.thought',now-1000,{sourceIds:['water'],text:'田边的水光真好看。'}));
  assert.throws(() => post('hit','本鱼浇完水了。'),/完成记录/);
  assert.throws(() => post('thought','我这就去浇水。'),/实际完成/);
  life.invalidSources.receipt = '执行依据失效';
  assert.throws(() => post('thought','浇完水还想在田边多待一会儿。'),/完成记录/);
  delete life.invalidSources.receipt;
  assert.equal(post('thought','浇完水还想在田边多待一会儿。').status,'COMPLETED');
});

test('同一天可发第四条说说，发布间隔跨香港午夜继续计算', () => {
  const now = Date.parse('2026-11-19T23:53:00+08:00');
  const interval = 120_000;
  const life = createInitialState('main', new Date(now).toISOString());
  const experiences = [
    event('rain', 'farm.weather', now, {weather:'light-rain'}),
    event('meal', 'body.meal', now, {}),
    event('water', 'social.care', now, {action:'water'}),
    event('plant', 'farm.tended', now, {operation:'plant'}),
  ];
  life.events.push(...experiences, event('pat', 'social.care', now, {action:'pet'}));
  for (const [index, source] of experiences.entries()) {
    const at = now + index * interval;
    assert.ok(momentPublication(life, at).sources.some(item => item.sourceId === source.eventId));
    const result = appendMoment(life, 'main', {text:`本鱼记下了一件事：${source.eventId}。`, sourceId:source.eventId}, `post-${index}`, at);
    assert.equal(result.status, 'COMPLETED');
  }
  assert.equal(life.events.filter(item => item.type === momentEventType).length, 4);

  const midnight = Date.parse('2026-11-20T00:00:00+08:00');
  const nextAt = midnight + 60_000;
  const draft = {text:'本鱼被摸了摸头。', sourceId:'pat'};
  assert.match(momentPublication(life, midnight).unavailableReason, /不足两分钟/);
  assert.equal(momentSources(life, nextAt - 1).size, 0);
  assert.throws(() => appendMoment(life, 'main', draft, 'post-pat', nextAt - 1), /不足两分钟/);
  assert.equal(appendMoment(life, 'main', draft, 'post-pat', nextAt).status, 'COMPLETED');
});

test('说说沿用认知调用和成长接口，撤下来源失效的内容', async () => {
  const now = Date.now();
  let state = createInitialState('main', new Date(now - 5000).toISOString());
  state.constraints.paused = false;
  state.events.push(event('field', 'farm.tended', now - 2000, {operation:'water'}));
  state.events.push(event('thought', 'self.thought', now - 1000, {sourceIds:['field'], text:'本鱼看着水光开心'}));
  const memory = {id:'memory:thought', kind:'autobiographical', content:'本鱼看着水光开心', sourceIds:['thought', 'field'], evidenceLevel:'inferred', valid:true, createdAt:new Date(now-1000).toISOString()};
  state.memories.push(memory);
  const budget = {reserve:async()=>({}), withReserved:async(_id, _ticket, call)=>call()};
  const retrieval = {forCognition:async()=>[], world:async()=>({space:{}, inventory:[], capabilities:[], recentResults:[]})};
  let draft = {text:'浇完水还想在田边多待一会儿。', sourceId:'thought'}, calls = 0;
  const cognition = new Cognition({generate:async snapshot=>{
    calls++;
    assert.ok(snapshot.recentEvents.some(item=>item.eventId==='thought' && item.momentSource));
    return {moment:draft, action:null, goals:[], plan:[], interests:[], selfModel:[]};
  }}, budget, retrieval);
  const signal = new AbortController().signal;
  const propose = ()=>cognition.propose(state, signal, async()=>structuredClone(state));
  const accepted = await propose();
  assert.equal(accepted.status, 'proposed', accepted.reason);
  assert.equal(calls, 1);
  assert.deepEqual(accepted.candidates.moment, draft);
  for (draft of [{text:'没引用真实经历', sourceId:'unknown'}, {text:'太长'.repeat(100), sourceId:'thought'}]) {
    const rejected = await propose();
    assert.equal(rejected.status, 'proposed');
    assert.equal(rejected.candidates.moment, undefined);
  }

  const gate = {signal, run:async(_id, task)=>task()};
  const reader = {loadEnvelope:async()=>({version:state.version, life:structuredClone(state)})};
  const uow = {apply:async(_id, version, mutate)=>{
    const envelope = await reader.loadEnvelope();
    assert.equal(version, envelope.version);
    mutate(envelope);
    state = {...envelope.life, version:version+1};
  }};
  const projectBody = ()=>({body:state.body, emotions:state.emotions});
  const coordinator = new CognitiveResultCoordinator(reader, uow, gate, projectBody, {}, {});
  await coordinator.accept('main', {...accepted,candidates:{...accepted.candidates,
    moment:{sourceId:'thought',text:'本鱼给水稻施了肥。'}}}, signal);
  assert.ok(!state.events.some(item=>item.type===momentEventType));
  await coordinator.accept('main', accepted, signal);
  await coordinator.accept('main', accepted, signal);
  const api = createLifeApi({authorize:()=>true, petId:()=>state.petId, getState:async()=>state});
  const get = async endpoint=>(await (await api(new Request('http://localhost/api/life/'+endpoint))).json()).value;
  const {moments} = await get('growth');
  assert.equal(moments.length, 1);
  assert.equal(moments[0].text, accepted.candidates.moment.text);
  assert.equal(moments[0].context, '给稻田浇了水');
  assert.deepEqual(await get('growth?view=moments'),{moments});
  const archive=await get('growth?view=archive');
  assert.equal(archive.memories[0].id,memory.id);
  assert.equal(Object.hasOwn(archive,'moments'),false);
  assert.ok(!(await get('timeline')).some(item=>item.type===momentEventType));
  assert.equal(state.memories.length, 1);
  const posted = structuredClone(state);
  state.invalidSources.field = '来源已撤下';
  invalidateDependents(state);
  assert.deepEqual((await get('growth')).moments, []);
  state = posted;
  const manage = createLifeManagement(reader, gate, uow, projectBody);
  await manage('main', {kind:'memory', action:'delete', id:memory.id, expectedContent:memory.content, version:state.version, reason:'不再保留这个念头'});
  assert.deepEqual((await get('growth')).moments, []);
});

test('聊天只返回有效私聊，轨迹简版仅保留页面字段',async()=>{
  const now=Date.now(),state=createInitialState('main',new Date(now).toISOString());
  state.events.push(
    event('private','conversation.user',now,{text:'私聊内容',internal:'隐藏字段'},{source:'qq-c2c'}),
    event('deleted','conversation.assistant',now,{text:'已删除'},{source:'desktop'}),
    event('group','conversation.user',now,{text:'群聊内容'},{source:'qq-group'}),
    event('post',momentEventType,now,{text:'说说内容'})
  );
  state.invalidSources.deleted='用户删除';
  const api=createLifeApi({authorize:request=>request.headers.get('x-test')==='yes',petId:()=> 'main',getState:async()=>state});
  const get=async path=>(await (await api(new Request('http://localhost/api/life/'+path,{headers:{'x-test':'yes'}}))).json()).value;
  const unauthorized=await api(new Request('http://localhost/api/life/chat-history'));
  assert.equal(unauthorized.status,403);
  assert.deepEqual(await get('chat-history'),[{id:'private',role:'user',text:'私聊内容',at:new Date(now).toISOString()}]);
  const compact=await get('timeline?view=page');
  assert.deepEqual(compact.map(row=>row.description),['私聊内容','已删除','群聊内容']);
  assert.ok(compact.every(row=>!Object.hasOwn(row,'payload')));
  assert.equal((await get('timeline'))[0].payload.internal,'隐藏字段');
});
