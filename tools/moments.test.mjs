import test from 'node:test';
import assert from 'node:assert/strict';
import {Cognition} from '../dist/cognition/index.js';
import {CognitiveResultCoordinator} from '../dist/host/cognitive-result.js';
import {createLifeApi, createLifeManagement} from '../dist/host/life-api.js';
import {createInitialState, invalidateDependents} from '../dist/kernel/index.js';
import {momentEventType, momentLimitReason, momentSources, recentMomentFeelings, selectMomentEvents} from '../dist/kernel/moments.js';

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

test('说说按香港日期最多三条，并跨日保留两分钟的间隔', () => {
  const now = Date.parse('2026-11-19T15:59:00Z');
  const first = event('first', momentEventType, now - 240_000, {});
  const second = event('second', momentEventType, now - 120_000, {});
  const rain = event('rain', 'farm.weather', now - 60_000, {weather:'light-rain'});
  const history = {invalidSources:{}, events:[first, second, rain]};
  assert.ok(momentSources(history, now).has('rain'));
  history.events.push(event('third', momentEventType, now, {}));
  assert.match(momentLimitReason(history, now + 59_999), /发满三条/);
  assert.match(momentLimitReason(history, now + 60_000), /不足两分钟/);
  assert.equal(momentSources(history, now + 119_999).size, 0);
  assert.ok(momentSources(history, now + 120_000).has('rain'));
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
