import test from 'node:test';
import assert from 'node:assert/strict';
import {createInteractionReactions,INTERACTION_QUIET_MS,interactionDescription} from '../dist/host/interaction-reactions.js';
import {createLegacyRequestAdapter} from '../dist/host/legacy-request-adapter.js';
import {createImpactReplies} from '../dist/host/impact-reply.js';
import {createImmediateFeedback} from '../dist/host/operation-feedback.js';
import {readFile} from 'node:fs/promises';
import vm from 'node:vm';
const state=events=>({petId:'main',humanity:{},life:{events,invalidSources:{}}});
const event=(id,type='management.pause',payload={paused:true})=>({eventId:id,type,source:'user',payload});
const flush=()=>new Promise(setImmediate);
const settle=async(t)=>{t.mock.timers.tick(INTERACTION_QUIET_MS);await flush();};
const desktopEvent=(id,action,text,observedAt)=>({
  ...event(id,'interaction',{semanticAction:action,text,observedAt}),source:'canonical-legacy',roleplayActor:'gpt'
});

test('碰撞首句来自本次模型流，流未结束也能显示，完整模型回复只记一次',async()=>{
  const controller=new AbortController(),shown=[],calls=[];
  let finish;
  const tail=new Promise(resolve=>{finish=resolve;});
  const model={agentDefaultModel:{currentSelection:()=>({provider:'test',model:'test'})},llm:{async *stream(input){
    calls.push(input);yield {type:'text',text:'尾巴'};yield {type:'text',text:'撞麻了！'};await tail;yield {type:'text',text:'第二句。'};
  }}};
  const current=state([]);
  const impact={...event('wall','body.observed',{event:'collision',detail:{edge:'right',speed:900},impactReply:true}),petId:'main',source:'helper'};
  const ordinary=createInteractionReactions(current,()=>assert.fail('重复生成'),()=>assert.fail(),controller.signal);
  const notices=createImmediateFeedback(current,()=>assert.fail('操作回执抢占气泡'));
  const service=createImpactReplies({reserveInteractive:()=>({}),runInteractiveReserved:(_id,_ticket,fn)=>fn()},model,
    {applyCurrent:async(_id,change)=>change(current)},controller.signal,'大肥鱼',text=>shown.push(text));
  const start=service.prepare(current,impact);
  assert.equal(calls.length,0);
  current.life.events.push(impact);ordinary(current);notices(current);start();
  await flush();
  assert.deepEqual(shown,['尾巴','尾巴撞麻了！']);
  assert.match(calls[0].messages[0].content,/右侧墙壁.*起因未知/);
  assert.equal(calls[0].tools,undefined);
  finish();await flush();
  assert.equal(shown.at(-1),'尾巴撞麻了！第二句。');
  assert.deepEqual(current.life.events.at(-1).payload,{text:shown.at(-1),sourceIds:['wall']});
});

test('新敲打取代尚未开口的撞墙回复，即使旧模型忽略取消也不会覆盖气泡',async()=>{
  let release;const slow=new Promise(r=>{release=r;}),shown=[];
  const current=state([]),signal=new AbortController().signal;
  const model={agentDefaultModel:{currentSelection:()=>({})},llm:{async *stream({messages}){
    if(messages[0].content.includes('撞到')){await slow;yield {type:'text',text:'撞到墙了。'};}
    else yield {type:'text',text:'轻一点呀！'};
  }}};
  const replies=createImpactReplies({reserveInteractive:()=>({}),runInteractiveReserved:(_id,_ticket,fn)=>fn()},model,
    {applyCurrent:async(_id,change)=>change(current)},signal,'大肥鱼',(text,preview)=>{if(!preview)shown.push(text);});
  for(const [kind,detail] of [['collision',{edge:'left',speed:750}],['knock',{count:4}]]){
    const e={...event(kind,'body.observed',{event:kind,detail}),petId:'main'};
    current.life.events.push(e);replies.prepare(current,e)();await flush();
  }
  release();await flush();
  assert.deepEqual(shown,['轻一点呀！']);
  assert.deepEqual(current.life.events.filter(e=>e.type==='conversation.assistant').map(e=>e.causationId),['knock']);
});

test('committed input is batched once, with every source, without replay or reply loops',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  const controller=new AbortController(),calls=[],shown=[],old=event('old');
  const observe=createInteractionReactions(state([old]),async(_id,e)=>{calls.push(e);return '我知道啦。';},text=>shown.push(text),controller.signal);
  const current=state([old,event('a'),event('b','attachment.shared',{}),event('reply','conversation.assistant',{text:'reply'})]);
  observe(current);observe(current);await settle(t);
  assert.equal(calls.length,1);assert.deepEqual(calls[0].sourceIds,['a','b']);assert.match(calls[0].description,/暂停.*图片/);
  assert.deepEqual(shown,['我知道啦。']);
});
test('failed or empty generation has visible system feedback',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  for(const respond of [async()=>'',async()=>{throw Error('offline');}]){
    const shown=[],controller=new AbortController();
    createInteractionReactions(state([]),respond,text=>shown.push(text),controller.signal)(state([event('a')]));await settle(t);
    assert.equal(shown.length,1);assert.match(shown[0],/^【系统反馈】.*操作已记录/);
  }
});
test('overlapping desktop and body input replaces stale speech and retains its valid sources once',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  let finish;const calls=[],shown=[],controller=new AbortController();
  const observe=createInteractionReactions(state([]),async(_id,input,signal,desktop)=>{
    calls.push({input,signal,desktop});
    if(calls.length===1)return new Promise(resolve=>{finish=resolve;});
    return '这一串我都记得。';
  },(text,desktop)=>shown.push({text,desktop}),controller.signal);
  const drag=desktopEvent('drag','drag-start','GPT开始拖动我',100);
  const release=desktopEvent('release','drag-end','GPT松开了我',300);
  const bowl=at=>({...event('bowl'+at,'body.observed',{event:'utensil'}),occurredAt:new Date(at).toISOString()});
  const dropped=event('invalid');
  observe(state([drag,dropped]));await settle(t);
  const next=state([drag,dropped,release,bowl(200)]);next.life.invalidSources.invalid='deleted';
  observe(next);
  assert.equal(calls[0].signal.aborted,true);
  t.mock.timers.tick(INTERACTION_QUIET_MS-1);
  next.life.events.push(bowl(210));observe(next);observe(next);
  observe({...state([event('other')]),petId:'other'});
  finish('过时的回复');await flush();
  assert.deepEqual(shown,[]);
  await settle(t);
  assert.deepEqual(calls.map(({input})=>input.sourceIds),[['drag','invalid'],['drag','bowl200','bowl210','release']]);
  assert.match(calls[1].input.description,/GPT开始拖动我；你刚刚被道具碰到了（连续 2 次）；GPT松开了我.*回应一句/);
  assert.deepEqual(shown,[{text:'这一串我都记得。',desktop:false}]);
});
test('desktop transitions in separate commits receive one desktop thought',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  const calls=[],shown=[],controller=new AbortController();
  const observe=createInteractionReactions(state([]),async(_id,input,_signal,desktop)=>{
    calls.push({input,desktop});return '刚才好晕。';
  },(text,desktop)=>shown.push({text,desktop}),controller.signal);
  const drag=desktopEvent('drag','drag-start','GPT开始拖动我',100);
  const release=desktopEvent('release','drag-end','GPT松开了我',200);
  observe(state([drag]));
  t.mock.timers.tick(INTERACTION_QUIET_MS-1);
  observe(state([drag,release]));
  await settle(t);
  assert.equal(calls.length,1);
  assert.deepEqual(calls[0].input.sourceIds,['drag','release']);
  assert.equal(calls[0].desktop,true);
  assert.deepEqual(shown,[{text:'刚才好晕。',desktop:true}]);
});
test('desktop gestures wait only for acknowledgement and show speech through the state feed',async()=>{
  const [desktopLife,desktopEvents]=await Promise.all([
    readFile(new URL('../vendor/dsh-pet/runtime/electron-helper/sprite/desktop-life.js',import.meta.url),'utf8'),
    readFile(new URL('../vendor/dsh-pet/runtime/electron-helper/events.js',import.meta.url),'utf8')
  ]);
  const reported=[],shown=[];
  class PetSprite {
    pet={id:'main'};
    showInnerThought(text){shown.push(text);}
  }
  const sprite=new PetSprite();
  const context=vm.createContext({PetSprite,sprites:[sprite],S:{readSay:leaf=>leaf.data},window:{petBridge:{
    async reportInteraction(kind,detail){reported.push([kind,detail.action]);return {ok:true};}
  }}});
  vm.runInContext(desktopLife,context);
  await Promise.all([sprite.lifeEvent('drag-start'),sprite.lifeEvent('drag-end')]);
  assert.deepEqual(reported,[['semantic','drag-start'],['semantic','drag-end']]);
  assert.deepEqual(shown,[]);
  const say=desktopEvents.slice(desktopEvents.indexOf('function applySayLeaf('),desktopEvents.indexOf('function applyWorkStatusLeaf('));
  vm.runInContext(say+"\napplySayLeaf('main',{data:{text:'刚才好晕。',physicalReaction:true}});",context);
  assert.deepEqual(shown,['刚才好晕。']);
});
test('shutdown cancels a stalled generation or a queued burst without publication',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  const controller=new AbortController(),shown=[];
  const observe=createInteractionReactions(state([]),async()=>new Promise(()=>{}),text=>shown.push(text),controller.signal);
  observe(state([event('a')]));await settle(t);controller.abort();await flush();
  const queued=new AbortController();
  createInteractionReactions(state([]),async()=>assert.fail('shutdown started a queued batch'),text=>shown.push(text),queued.signal)(state([event('b')]));
  queued.abort();await settle(t);
  assert.deepEqual(shown,[]);
});
test('machine ticks and automatic worksite transfers do not trigger manual reactions',()=>{
  for(const e of [event('a','interaction.requested'),event('b','action.pending'),event('c','interaction.worksite',{action:'enter-voluntary'})])assert.equal(interactionDescription(e),undefined);
});
test('care panel never mistakes an old thought for the new response',async()=>{
  const adapter=createLegacyRequestAdapter({store:{},gate:{signal:new AbortController().signal},domain:{},humanity:{snapshot:async()=>({lastThought:'旧的感受'})},resolvePet:()=>({petId:'main'}),service:async()=>({ok:true,status:'done',actionId:'test'}),waitCareResponse:async()=>undefined});
  const result=await adapter('/humanity/care','POST',JSON.stringify({action:'water'}));
  assert.equal(result.obj.text,'喝水已完成。');assert.doesNotMatch(result.obj.text,/旧的感受/);
});
test('manual service receipts distinguish failure, uncertainty and real completion',()=>{
  const current=state([{eventId:'request',type:'service.requested',source:'user'}]);
  current.life.actions=[{id:'rice',actionType:'service.buy-rice',sourceIds:['request']}];
  assert.match(interactionDescription(event('r','action.receipt',{actionId:'rice',status:'UNKNOWN'}),current),/尚未确认/);
  assert.match(interactionDescription(event('r','action.receipt',{actionId:'rice',status:'COMPLETED'}),current),/已确认完成/);
  current.life.actions[0].actionType='care.water';
  assert.equal(interactionDescription(event('r','action.receipt',{actionId:'rice',status:'COMPLETED'}),current),undefined);
  assert.match(interactionDescription(event('r','action.receipt',{actionId:'rice',status:'CANCELLED'}),current),/已中断/);
});
test('UI requests time out visibly and never instruct a blind repeat of a write',async()=>{
  const source=await readFile(new URL('../src/ui/bridge.js',import.meta.url),'utf8');
  const helper=source.slice(source.indexOf('async function fetchResult('),source.indexOf('async function request('));
  let expire,cleared=false;
  const context={AbortController,setTimeout:fn=>{expire=fn;return 1;},clearTimeout:()=>{cleared=true;},fetch:(_url,{signal})=>new Promise((_,reject)=>signal.addEventListener('abort',()=>reject(Error('aborted'))))};
  const result=vm.runInNewContext(helper+"\nfetchResult('/write',{method:'POST'})",context);
  expire();await assert.rejects(result,/结果尚未确认.*刷新状态/);assert.equal(cleared,true);
});
