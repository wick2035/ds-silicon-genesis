import test from 'node:test';
import assert from 'node:assert/strict';
import {createInitialState} from '../dist/kernel/index.js';
import {createHumanity} from '../vendor/dsh-pet/src/host/humanity.mjs';
import {CanonicalChat,createChatHttp} from '../dist/host/chat-service.js';
import {createEmbodiedSpeech} from '../dist/host/embodied-speech.js';
import {CanonicalActionLifecycle} from '../dist/host/action-lifecycle.js';
import {projectBody} from '../dist/host/body-projection.js';
import {changeFarmWeather,farmFacts} from '../dist/host/farm.js';

function fixture(weather='light-rain') {
  const now=Date.now(),at=new Date(now).toISOString();
  let state={petId:'main',version:0,legacy:{wallet:{balance:663.6},config:{costs:{riceSeed:9.9}}},humanity:createHumanity(now),
    life:createInitialState('main',at)};
  state.life.legacyContext={personaDescription:'大肥鱼'};
  state.life.constraints.capabilities.push({name:'farm.tend',enabled:true,physical:true});
  changeFarmWeather(state,weather,now);
  const gate={signal:new AbortController().signal,run:async(_id,fn)=>fn()};
  const reader={loadEnvelope:async()=>structuredClone(state),load:async()=>structuredClone(state.life)};
  const applyCurrent=async(_id,change)=>{
    const draft=structuredClone(state);
    change(draft);
    draft.version++;
    state=draft;
  };
  const uow={applyCurrent,apply:async(id,version,change)=>{
    assert.equal(state.version,version);
    await applyCurrent(id,change);
  }};
  const lifecycle=new CanonicalActionLifecycle(projectBody);
  function finishFarm(draft,id,sourceIds,status='completed'){
    const action=draft.life.actions.find(action=>action.id===id)??{
      id,petId:'main',actionType:'farm.tend',status:'DISPATCHED',sourceIds,requiredCapabilities:['farm.tend'],
      parameters:{operation:'plant',seedPurchase:farmFacts(draft).seedPurchase}
    };
    if(!draft.life.actions.includes(action))draft.life.actions.push(action);
    action.status='DISPATCHED';
    const intent={id,type:'farm.tend',payload:{actionId:id,petId:'main',actionType:'farm.tend',parameters:action.parameters}};
    lifecycle.complete(draft,intent,{status,evidence:{actionId:id,kind:'farm.tend',confirmed:true,settledAt:Date.now()}});
  }
  const speech=createEmbodiedSpeech(reader,gate,uow,
    {queue:async(id,actionId)=>applyCurrent(id,draft=>{draft.life.actions.find(a=>a.id===actionId).status='PENDING';})},
    {dispatch:async id=>applyCurrent('main',draft=>finishFarm(draft,id))},
    async()=>{},async()=>{});
  const chat=llm=>new CanonicalChat(reader,gate,uow,{runAs:async(_id,_kind,fn)=>fn()},
    {agentDefaultModel:{currentSelection:()=>({provider:'fixture',model:'fixture'})},llm},async()=>[]);
  return {get:()=>state,gate,chat,speech,finishFarm};
}

const input=(id,text)=>({requestId:id,petId:'main',channel:'desktop',actorId:'dad',text});
function reviewed(options, verdict) {
  const {segments,facts}=JSON.parse(options.messages[0].content);
  return JSON.stringify({segments:segments.map(text=>({text,time:'current',kind:'other',scope:'none',
    supported:true,evidence:[],...verdict(text,facts)})),workIntent:false});
}
const fact=(scope,id)=>({kind:'fact',scope,supported:!!id,evidence:id?[id]:[]});

test('a confirmed plant receipt returns to the model before the persisted SSE reply',async()=>{
  const f=fixture(),answer='总算把水稻种下了，泥巴凉凉的。明天还想听你讲海里的鱼。';
  let speechCalls=0,reviews=0;
  const chat=f.chat({...f.speech.wrap({async *stream(options){
    if(options.system.includes('独立事实审核器')){
      reviews++;
      yield {type:'text',text:reviewed(options,(text,{farm})=>text.includes('种下')?
        fact('farm-action',farm.outcomes.find(work=>work.sameTurn&&work.operation==='plant').id):{})};
    }else if(++speechCalls===1){
      yield {type:'tool-call-delta',index:1,id:'plant-call',name:'act',argumentsDelta:JSON.stringify({
        actionType:'farm.tend',parameters:{operation:'plant',seedPurchase:farmFacts(f.get()).seedPurchase}
      })};
    }else{
      const tool=options.messages.at(-1);
      assert.equal(tool.role,'tool');
      assert.match(tool.content,/"status":"COMPLETED"/);
      assert.match(tool.content,/"stage":"seedling"/);
      yield {type:'text',text:answer};
    }
  }}),embodiedTools:true});
  const serve=createChatHttp(chat,()=>true,()=>'main');
  const message=input('plant-live-reply','先去买点种子');
  const response=await serve(new Request('http://localhost/api/life/chat',{method:'POST',
    headers:{'content-type':'application/json',accept:'text/event-stream'},body:JSON.stringify({...message,stream:true})}));
  assert.equal(response.status,200);
  const wire=await response.text();
  assert.match(wire,/event: done/);
  assert.doesNotMatch(wire,/event: error|event: partial/);
  const [reply]=f.get().life.events.filter(e=>e.type==='conversation.assistant');
  assert.equal(reply.payload.text,answer);
  assert.match(wire,/泥巴凉凉的/);
  assert.ok(reply.payload.sourceIds.some(id=>id.startsWith('action-result:')));
  assert.equal(await chat.turn(message,f.gate.signal),reply.payload.text);
  assert.equal(speechCalls,2);
  assert.equal(reviews,1);
  assert.equal(f.get().legacy.wallet.balance,426);
});

test('failure after accounting still saves and returns the confirmed result exactly once',async()=>{
  for(const cancelled of [false,true]){
    const f=fixture(),request=new AbortController();
    let generated=0;
    const chat=f.chat({async *stream(o){
      generated++;
      f.finishFarm(f.get(),'already-planted',o.embodied.sourceIds);
      if(cancelled)request.abort();
      throw Error('模型请求已取消或超时');
    }});
    const message=input('plant-recovery','先去买点种子');
    const reply=await chat.turn(message,request.signal);
    assert.equal(reply,'稻田执行状态：已播种。');
    const [turn]=Object.values(f.get().legacy.chatTurns);
    assert.deepEqual(turn.failure,{phase:'generate',reason:cancelled?'cancelled':'timeout'});
    assert.equal(turn.status,'completed');
    assert.equal(await chat.turn(message,f.gate.signal),reply);
    assert.equal(generated,1);
    assert.equal(f.get().life.events.filter(e=>e.type==='conversation.assistant').length,1);
    assert.equal(f.get().life.events.filter(e=>e.type==='wallet.spend').length,1);
  }
});

test('a contradictory farm draft is revised without tools and keeps other topics',async()=>{
  const f=fixture();
  f.finishFarm(f.get(),'old-plant',[]);
  const partials=[],answer='早就种下啦。小雨只补了一次，还得再照料一次。对了，我还是想听你讲海。';
  let reviews=0,revisions=0;
  const chat=f.chat({async *stream(options){
    if(options.system.includes('独立事实审核器')){
      reviews++;
      yield {type:'text',text:reviewed(options,(text,{farm})=>{
        if(text.includes('水是够'))return fact('farm-state');
        if(text.includes('没有种'))return fact('farm-action');
        if(text.includes('种下'))return fact('farm-action',farm.outcomes.find(work=>work.operation==='plant').id);
        return text.includes('再照料')?fact('farm-state',farm.current.id):{};
      })};
    }else if(options.system.includes('只改写待核实')){
      revisions++;
      assert.equal(options.tools,undefined);
      assert.equal(options.embodied,undefined);
      yield {type:'text',text:answer};
    }else{
      assert.match(options.system,/"waterNeeded":1/);
      yield {type:'text',text:'田里还没有种。小雨下来了，水是够的。对了，我还是想听你讲海。'};
    }
  }});
  const reply=await chat.turn({...input('farm-followup','稻田种好了吗？水够不够？'),onPartial:text=>partials.push(text)},f.gate.signal);
  assert.equal(reply,answer);
  assert.deepEqual(partials,[]);
  assert.equal(reviews,2);
  assert.equal(revisions,1);
  assert.equal(f.get().life.events.filter(e=>e.type==='wallet.spend').length,1);
});

test('historical success and cancelled work cannot stand in for a completed turn',async()=>{
  for(const existingCrop of [false,true]){
    const f=fixture('heavy-rain');
    if(existingCrop)f.finishFarm(f.get(),'old-plant',[]);
    const chat=f.chat({async *stream(options){
      if(!existingCrop)f.finishFarm(f.get(),'cancelled-plant',options.embodied.sourceIds,'cancelled');
      throw Error('模型请求已取消或超时');
    }});
    await assert.rejects(chat.turn(input('farm-status','稻田的水够了吗？'),f.gate.signal),/超时/);
    assert.equal(f.get().life.events.filter(e=>e.type==='conversation.assistant').length,0);
  }
});

test('a second unsupported completion claim fails without another action',async()=>{
  const f=fixture();
  let revisions=0;
  const chat=f.chat({async *stream(options){
    if(options.system.includes('独立事实审核器')){
      assert.equal(JSON.parse(options.messages[0].content).facts.farm.outcomes.length,0);
      yield {type:'text',text:reviewed(options,()=>fact('farm-action'))};
    }else{
      if(options.system.includes('只改写待核实'))revisions++;
      yield {type:'text',text:'我已经成功播种了。'};
    }
  }});
  await assert.rejects(chat.turn(input('ask-empty','稻田播种成功了吗？'),f.gate.signal),/未核实/);
  assert.equal(revisions,1);
  assert.equal(f.get().life.events.filter(e=>e.type==='conversation.assistant').length,0);
});

test('chat can choose fertilizer in sunny weather and preserve its completed result',async()=>{
  const f=fixture('sunny');
  f.finishFarm(f.get(),'old-plant',[]);
  const chat=f.chat({...f.speech.wrap({async *stream(options){
    if(options.system.includes('独立事实审核器')){
      yield {type:'text',text:reviewed(options,(text,{farm})=>fact('farm-action',farm.outcomes.find(work=>work.sameTurn)?.id))};
    }else if(options.messages.at(-1).role==='tool'){
      yield {type:'text',text:'我给水稻施了一次肥。'};
    }else{
      assert.match(options.system,/"operations":\["water","fertilize"\]/);
      yield {type:'tool-call-delta',index:1,id:'fertilizer',name:'act',argumentsDelta:JSON.stringify({
        actionType:'farm.tend',parameters:{operation:'fertilize'}
      })};
    }
  }}),embodiedTools:true});
  assert.equal(await chat.turn(input('fertilizer-request','去给水稻施肥吧'),f.gate.signal),'我给水稻施了一次肥。');
  assert.equal(farmFacts(f.get()).careCompleted,1);
  assert.equal(farmFacts(f.get()).waterNeeded,2);
});
