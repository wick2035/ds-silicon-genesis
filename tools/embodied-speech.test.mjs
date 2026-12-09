import test from 'node:test';
import assert from 'node:assert/strict';
import {createInitialState} from '../dist/kernel/index.js';
import {CanonicalChat} from '../dist/host/chat-service.js';
import {createEmbodiedSpeech} from '../dist/host/embodied-speech.js';
import {createModelFacade} from '../dist/host/model-facade.js';
import {changeFarmWeather,farmFacts} from '../dist/host/farm.js';
import {ActionCoordinator} from '../dist/host/action-coordinator.js';
import {CanonicalActionLifecycle} from '../dist/host/action-lifecycle.js';
import {projectBody} from '../dist/host/body-projection.js';
import {createHumanity,advanceHumanity,reactHumanity} from '../vendor/dsh-pet/src/host/humanity.mjs';
import {actionFacts} from '../dist/host/semantic-grounding.js';
import {WriterLease} from '../dist/host/writer-lease.js';

function fixture(resultStatus='COMPLETED',enterFarm){
  const now=Date.now(),human=createHumanity(now);human.helperReady=true;human.restrained=false;
  let state={petId:'main',version:0,humanity:human,legacy:{services:{inventory:[{id:'rice-1',name:'白饭',status:'available'}]},wallet:{balance:100},config:{costs:{feed:20}}},life:{events:[{eventId:'user-1',type:'conversation.user',payload:{text:'先吃饭吧'}}],invalidSources:{},actions:[],receipts:[],goals:[],constraints:{paused:false,permissions:[],capabilities:[{name:'service.eat-rice',enabled:true},{name:'care.feed',enabled:true}]}}};
  let reads=0;const gate={signal:new AbortController().signal,run:async(_id,fn)=>fn()},reader={loadEnvelope:async()=>{reads++;return structuredClone(state);}};
  const uow={apply:async(_id,version,fn)=>{assert.equal(version,state.version);fn(state);state.version++;}};
  const actions={queue:async(_id,id)=>{state.life.actions.find(a=>a.id===id).status='PENDING';}};
  let dispatches=0;
  const dispatcher={dispatch:async id=>{dispatches++;const a=state.life.actions.find(a=>a.id===id);a.status=resultStatus;state.life.receipts.push({actionId:id,status:resultStatus});}};
  const speech=createEmbodiedSpeech(reader,gate,uow,actions,dispatcher,async()=>({status:'PENDING'}),async()=>({status:'done'}),undefined,undefined,enterFarm);
  const options={embodied:{petId:'main',requestId:'speech-test',sourceIds:['user-1'],allowActions:true},system:'角色',messages:[{role:'user',content:'先吃饭'}],signal:gate.signal};
  return {speech,options,actions,dispatcher,reader,gate,uow,get:()=>state,dispatches:()=>dispatches,reads:()=>reads};
}
const call=(id,name,input)=>({type:'tool-call-delta',index:1,id,name,argumentsDelta:JSON.stringify(input)});
async function collect(stream){let text='';for await(const p of stream)if(p.type==='text')text+=p.text;return text;}

test('a greeting can choose fridge rice while cooked rice is available, through the real queue',async()=>{
  const f=fixture(),state=f.get();
  state.life={...createInitialState('main',new Date().toISOString()),...state.life,
    legacyContext:{personaDescription:'大肥鱼'},body:{},emotions:{}};
  state.legacy.riceCooker={cooked:[{id:'cooked:test',name:'锅里的白饭',status:'available'}]};
  state.humanity.stats.satiety=20;
  f.reader.load=async()=>structuredClone(state.life);
  const queue=new ActionCoordinator(undefined,projectBody),lifecycle=new CanonicalActionLifecycle(projectBody);
  let intent,calls=0;
  f.actions.queue=async(_petId,id)=>{[intent]=queue.queueDraft(state,id).intents;};
  f.dispatcher.dispatch=async(id)=>{
    assert.equal(id,intent.id);
    assert.deepEqual(lifecycle.prepare(state,intent),{allowed:true});
    lifecycle.complete(state,intent,{status:'completed',evidence:{actionId:id,kind:'service.eat-rice',
      itemId:'rice-1',confirmed:true,played:true}});
  };
  const raw={async *stream(options){
    if(options.messages.at(-1).role==='tool'){
      assert.match(options.messages.at(-1).content,/"status":"COMPLETED"/);
      yield {type:'text',text:'冰箱那碗真香。'};
      return;
    }
    calls++;
    assert.match(options.system,/"itemIds":\["cooked:test","rice-1"\]/);
    assert.ok(options.tools.some(tool=>tool.name==='act'));
    yield call('eat-fridge','act',{actionType:'service.eat-rice',parameters:{itemId:'rice-1'}});
  }};
  const chat=new CanonicalChat(f.reader,f.gate,f.uow,{runAs:(_petId,_kind,fn)=>fn()},
    {agentDefaultModel:{currentSelection:()=>({provider:'test',model:'test'})},llm:{...f.speech.wrap(raw),embodiedTools:true}},async()=>[]);
  assert.equal(await chat.turn({requestId:'hello',petId:'main',channel:'desktop',actorId:'dad',text:'你好，今天过得开心吗？'},f.gate.signal),'冰箱那碗真香。');
  assert.equal(calls,1);
  assert.equal(state.legacy.services.inventory[0].status,'eaten');
  assert.equal(state.legacy.riceCooker.cooked[0].status,'available');
});

test('a 5 MB chat attachment reaches the model when live context would overflow the text budget',async t=>{
  const f=fixture(),attachment={petId:'main',id:'image:test'},caption='这张图里有什么？';
  f.get().life.memories=[];
  for(let index=0;index<12;index++)f.get().life.events.push({eventId:`care-${index}`,type:'social.care',
    source:'desktop',actorId:'dad',evidenceLevel:'observed',occurredAt:new Date(Date.now()-1000*(12-index)).toISOString(),
    payload:{action:'feed',detail:'历史照料记录'.repeat(90)}});
  const image=Buffer.alloc(5_000_000,42);
  const model=createModelFacade({version:1,defaultSelection:{provider:'test',model:'vision'},
    providers:{test:{api:'openai-completions',baseURL:'https://example.invalid/v1',apiKey:'test',models:['vision']}}},
    {leaseSignal:f.options.signal,budget:{reserve:async()=>()=>{}},async resolveImage(ref){
      assert.deepEqual(ref,attachment);return {mediaType:'image/png',data:image};
    }});
  t.after(()=>model.dispose());
  const requests=[];
  t.mock.method(globalThis,'fetch',async(_url,init)=>{
    const request=JSON.parse(init.body);
    requests.push(request);
    const chunk={choices:[{index:0,delta:{content:'[直答]我看到图了。'},finish_reason:'stop'}]};
    return new Response(`data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`,{headers:{'content-type':'text/event-stream'}});
  });
  const longSystem='角色规则\n'+'背景'.repeat(13000);
  const messages=[{role:'user',content:[{type:'text',text:caption},{type:'image',attachment}]}];
  const reply=await collect(f.speech.wrap(model.llm).stream({...f.options,provider:'test',model:'vision',
    system:longSystem,messages,desktopStream:true,embodied:{...f.options.embodied,privateTime:true}}));
  assert.equal(reply,'我看到图了。');
  assert.equal(requests.length,1);
  const [system,user]=requests[0].messages;
  assert.ok(system.content.startsWith(longSystem));
  assert.ok(system.content.length<=32768);
  assert.match(system.content,/当前身体与食物/);
  assert.equal(user.content[0].text,caption);
  const dataUrl=user.content[1].image_url.url;
  assert.ok(dataUrl.startsWith('data:image/png;base64,'));
  assert.ok(Buffer.from(dataUrl.split(',')[1],'base64').equals(image));
});

test('desktop shows a declared direct answer before generation finishes and retracts a stale preview',async()=>{
  const f=fixture();let rounds=0,finish;
  const barrier=new Promise(resolve=>{finish=resolve;});
  const model={async *stream(){
    yield {type:'text',text:'[直'};
    yield {type:'text',text:'答]'};
    if(++rounds===1){
      yield {type:'text',text:'爸爸，'};
      await barrier;
      f.get().legacy.wallet.balance++;
    }else yield {type:'text',text:'我在听。'};
  }};
  const stream=f.speech.wrap(model).stream({...f.options,desktopStream:true})[Symbol.asyncIterator]();
  try{assert.deepEqual((await stream.next()).value,{type:'text',text:'爸爸，'});}
  finally{finish();}
  assert.equal((await stream.next()).value.type,'text-reset');
  assert.deepEqual((await stream.next()).value,{type:'text',text:'我在听。'});
  assert.equal((await stream.next()).done,true);
});

test('ordinary speech reads the committed state once before generating and checks it again before publishing',async()=>{
  const f=fixture(),model={async *stream(){assert.equal(f.reads(),1);yield {type:'text',text:'爸爸，我在听。'};}};
  assert.equal(await collect(f.speech.wrap(model).stream(f.options)),'爸爸，我在听。');
  assert.equal(f.reads(),2);
});

test('speech knows the current farm weather at the worksite and refreshes when it changes mid-reply',async()=>{
  const f=fixture(),s=f.get(),now=Date.now();let rounds=0;
  s.legacy.worksite={inside:true};
  changeFarmWeather(s,'heavy-rain',now);
  const model={async *stream(o){
    assert.match(o.system,/稻田天气是全局环境实况/);
    const field=JSON.parse(o.system.split('稻田实况：')[1].split('。')[0]);
    assert.equal(field.inside,false);
    if(++rounds===1){
      assert.equal(field.weatherLabel,'大雨');
      changeFarmWeather(s,'heavy-typhoon',now);
      yield {type:'text',text:'稻田在下大雨。'};
    }else{
      assert.equal(field.weatherLabel,'重度台风');
      yield {type:'text',text:'稻田现在是重度台风。'};
    }
  }};
  assert.equal(await collect(f.speech.wrap(model).stream(f.options)),'稻田现在是重度台风。');
  assert.equal(rounds,2);
});

test('chat can enter the farm without submitting an order for seeds or farm work',async()=>{
  let entered=false,rounds=0;
  const f=fixture('COMPLETED',async(id,signal)=>{
    assert.equal(id,'main');assert.equal(signal.aborted,false);
    entered=true;
    return {status:'COMPLETED',inside:true};
  });
  changeFarmWeather(f.get(),'light-rain',Date.now());
  f.options.messages[0].content='自己进去稻田里，我教你种地';
  const model={async *stream(o){
    if(++rounds===1){
      assert.ok(o.tools.some(tool=>tool.name==='enter_farm'));
      yield call('enter','enter_farm',{});
    }else{
      assert.equal(entered,true);
      assert.deepEqual(JSON.parse(o.messages.at(-1).content).result,{status:'COMPLETED',inside:true});
      yield {type:'text',text:'我到田边了，等你教我。'};
    }
  }};
  assert.equal(await collect(f.speech.wrap(model).stream(f.options)),'我到田边了，等你教我。');
  assert.deepEqual(f.get().life.actions,[]);
  assert.equal(f.get().legacy.wallet.balance,100);
});

test('a chat farm proposal passes the real queue and dispatch checks with live weather evidence',async()=>{
  const f=fixture(),state=f.get();let rounds=0,intent;
  changeFarmWeather(state,'light-rain',Date.now());
  state.life.constraints.capabilities.push({name:'farm.tend',enabled:true,physical:true});
  const field=farmFacts(state);
  const queue=new ActionCoordinator(undefined,projectBody),lifecycle=new CanonicalActionLifecycle(projectBody);
  f.actions.queue=async(_id,actionId)=>{
    const proposal=state.life.actions.find(action=>action.id===actionId);
    assert.equal(proposal.interruptPolicy,'interruptible');
    assert.deepEqual(proposal.sourceIds,['user-1',field.weatherEventId]);
    [intent]=queue.queueDraft(state,actionId).intents;
  };
  f.dispatcher.dispatch=async(actionId)=>{
    assert.equal(intent.id,actionId);
    assert.deepEqual(lifecycle.prepare(state,intent),{allowed:true});
  };
  const model={async *stream(o){
    if(++rounds===1)yield call('plant','act',{actionType:'farm.tend',parameters:{operation:'plant',seedPurchase:field.seedPurchase}});
    else{
      assert.equal(JSON.parse(o.messages.at(-1).content).result.status,'DISPATCHED');
      yield {type:'text',text:'我准备播种。'};
    }
  }};
  assert.equal(await collect(f.speech.wrap(model).stream(f.options)),'我准备播种。');
});

test('model operation feedback retains time and meaning without internal event IDs',async()=>{
  const f=fixture(),at=new Date().toISOString();
  f.get().life.events.push({eventId:'private-operation-id',type:'interaction.operation',source:'user',occurredAt:at,payload:{description:'爸爸增加了饭钱'}});
  const model={async *stream(o){
    const feedback=JSON.parse(o.system.split('已经实时发生的操作与结果（按发生时间排列，结果仅在确认后出现）：')[1].split('\n')[0]);
    assert.equal(feedback[0].at,at);assert.equal(feedback[0].text,'爸爸增加了饭钱');assert.equal(feedback[0].eventId,undefined);
    yield {type:'text',text:'收到啦。'};
  }};
  assert.equal(await collect(f.speech.wrap(model).stream(f.options)),'收到啦。');
});

test('after eating, continuation replaces pre-action system facts with current inventory and body',async t=>{
  t.mock.timers.enable({apis:['Date'],now:Date.now()});
  const f=fixture();f.get().humanity.stats.satiety=13;f.get().legacy.wallet.balance=30;
  f.dispatcher.dispatch=async id=>{
    const state=f.get(),action=state.life.actions.find(a=>a.id===id);action.status='COMPLETED';
    state.life.receipts.push({actionId:id,status:'COMPLETED'});
    state.legacy.services.inventory[0].status='eaten';state.humanity.stats.satiety=25;
    state.humanity.lastFedAt=Date.now();state.legacy.wallet.balance=29.8;
  };
  let rounds=0;
  const model={async *stream(o){
    const live=JSON.parse(o.system.split('当前身体与食物（优先于旧对话和历史摘要）：').at(-1));
    if(++rounds===1){assert.equal(live.身体.satiety,13);yield call('eat','act',{actionType:'service.eat-rice',parameters:{itemId:'rice-1'}});}
    else{assert.equal(live.身体.satiety,25);assert.equal(live.饭钱,29.8);assert.deepEqual(live.库存,[]);assert.equal(live.food.lastFedAt,f.get().humanity.lastFedAt);yield {type:'text',text:'刚吃完了。'};}
  }};
  assert.equal(await collect(f.speech.wrap(model).stream(f.options)),'刚吃完了。');assert.equal(rounds,2);
});

test('prepared chat snapshots retain personality and current hunger in model input',async()=>{
 const f=fixture();f.get().humanity.stats.satiety=20;
 f.get().life.legacyContext={};f.get().life.memories=Array.from({length:20},(_,i)=>({id:'m'+i,content:'历史'.repeat(1000),sourceIds:[],valid:true}));
 const model={async *stream(o){assert.match(o.system,/【你自己的心思和口吻】/);assert.match(o.system,/仍然明显饥饿/);assert.match(o.system,/"craving":89/);yield {type:'text',text:'还饿，想吃白饭。'};}};
 assert.equal(await collect(f.speech.wrap(model).stream({...f.options,embodiedSnapshot:structuredClone(f.get())})),'还饿，想吃白饭。');
});

test('time and real care remain visible across tool rounds when optional context exceeds budget',async()=>{
 const f=fixture(),s=f.get(),at=new Date(Date.now()-90000).toISOString();
 s.life.events.push({eventId:'feed',type:'social.care',actorId:'dad',occurredAt:at,payload:{action:'feed'}});
 s.life.goals=Array.from({length:6},(_,i)=>({id:String(i),status:'active',sourceIds:[],title:'旧经历'.repeat(1000)}));
 let rounds=0;
 const model={async *stream(o){assert.match(o.system,/当前时间与睡眠时间：/);const timeline=JSON.parse(o.system.split('近期行为时间线：')[1].split('\n')[0]);assert.equal(JSON.parse(timeline.events[0].detail).action,'feed');if(++rounds===1)yield call('sense','sense_self',{});else yield {type:'text',text:'刚才爸爸喂过我。'};}};
 assert.equal(await collect(f.speech.wrap(model).stream({...f.options,embodiedSnapshot:structuredClone(s)})),'刚才爸爸喂过我。');assert.equal(rounds,2);
});

test('first speech after reopening gets exact previous message time and current hunger',async t=>{
  const now=Date.parse('2026-12-07T10:12:53Z'),old=now-(48*3600+75)*1000;
  t.mock.timers.enable({apis:['Date'],now});
  const f=fixture(),s=f.get();
  s.humanity=JSON.parse(JSON.stringify(createHumanity(old)));
  s.humanity.stats.satiety=40;
  s.life.events.push({eventId:'old',type:'conversation.user',source:'desktop',actorId:'dad',occurredAt:new Date(old).toISOString(),payload:{text:'今天先聊到这儿'}});
  Object.assign(s.life.events[0],{source:'qq-c2c',actorId:'dad',occurredAt:new Date(now).toISOString()});
  const model={async *stream(o){
    const clock=JSON.parse(o.system.split('当前时间与睡眠时间：').at(-1).split('\n')[0]).clock;
    const current=JSON.parse(o.system.split('当前身体与食物（优先于旧对话和历史摘要）：').at(-1));
    assert.match(clock.lastOwnerMessageLocalTime,/18:11:38/);
    assert.equal(clock.exactGapDescription,'2天1分钟15秒');
    assert.equal(current.food.secondsHungry,48*3600+75);
    assert.equal(current.身体.satiety,current.food.satiety);
    yield {type:'text',text:'爸爸上次是前天18点11分38秒说话的。'};
  }};
  assert.match(await collect(f.speech.wrap(model).stream(f.options)),/18点11分38秒/);
});

test('group speech does not receive the private time projection',async()=>{
 const f=fixture();
 const model={async *stream(o){assert.doesNotMatch(o.system,/当前时间与睡眠时间：|近期行为时间线：/);yield {type:'text',text:'大家好。'};}};
 assert.equal(await collect(f.speech.wrap(model).stream({...f.options,embodied:{...f.options.embodied,privateTime:false}})),'大家好。');
});

test('completed unpaid work remains explicit outside the worksite and after tool refresh',async()=>{
 const f=fixture(),s=f.get();
 s.legacy.labor={contracts:[{id:'finished',status:'unpaid',done:50,trips:50,wage:1,paid:0,finished:Date.now()}]};
 s.legacy.worksite={inside:false};
 // Oversized optional context must never hide the authoritative work ledger.
 s.life.goals=Array.from({length:6},(_,i)=>({id:String(i),status:'active',sourceIds:[],title:'旧经历'.repeat(1000)}));
 let rounds=0;
 const model={async *stream(o){
  const ledger=JSON.parse(o.system.split('当前工作账本（优先于旧发言和进出记录）：')[1].split('。taskCompleted')[0]);
  assert.equal(ledger.taskCompleted,true);assert.equal(ledger.completedTotal,50);assert.equal(ledger.completedTripsThisVisit,0);
  assert.equal(ledger.remainingPay,1);assert.equal(ledger.status,'unpaid');
  if(++rounds===1)yield call('sense','sense_self',{});else yield {type:'text',text:'五十趟搬完了，还没结工钱。'};
 }};
 assert.equal(await collect(f.speech.wrap(model).stream({...f.options,embodiedSnapshot:structuredClone(s)})),'五十趟搬完了，还没结工钱。');
 assert.equal(rounds,2);
});

test('工具之前的台词不发布，完成回执返回模型再说话；吃饭编号可见',async()=>{
  const f=fixture();let rounds=0;
  const model={async *stream(o){rounds++;assert.match(o.system,/rice-1/);if(rounds===1){assert.ok(o.tools.some(t=>t.name==='act'));yield {type:'text',text:'我已经吃完啦'};yield call('c1','act',{actionType:'service.eat-rice',parameters:{itemId:'rice-1'}});}else{const receipt=JSON.parse(o.messages.at(-1).content);assert.equal(receipt.result.status,'COMPLETED');yield {type:'text',text:'饭吃到了，热乎乎的。'};}}};
  assert.equal(await collect(f.speech.wrap(model).stream(f.options)),'饭吃到了，热乎乎的。');assert.equal(f.dispatches(),1);
});

test('重复失败不重放',async()=>{
  const f=fixture();let rounds=0;
  const model={async *stream(o){rounds++;if(rounds<3)yield call('c'+rounds,'act',{actionType:'service.eat-rice',parameters:{}});else{assert.match(JSON.parse(o.messages.at(-1).content).result.reason,/已尝试/);yield {type:'text',text:'这口还没吃上。'};}}};
  assert.equal(await collect(f.speech.wrap(model).stream(f.options)),'这口还没吃上。');assert.equal(f.dispatches(),0);
});

test('未知执行结果返回模型且阻止再次驱动身体',async()=>{
  const f=fixture('UNKNOWN');let rounds=0;
  const model={async *stream(o){
    rounds++;assert.ok(o.signal instanceof AbortSignal);
    if(rounds===1)yield call('c1','act',{actionType:'service.eat-rice',parameters:{itemId:'rice-1'}});
    else if(rounds===2){assert.equal(JSON.parse(o.messages.at(-1).content).result.status,'UNKNOWN');yield call('c2','act',{actionType:'care.water',parameters:{}});}
    else{assert.match(JSON.parse(o.messages.at(-1).content).result.reason,/未确认/);yield {type:'text',text:'还不知道刚才有没有吃到，先确认一下。'};}
  }};
  assert.match(await collect(f.speech.wrap(model).stream(f.options)),/还不知道/);assert.equal(f.dispatches(),1);
});

test('只说话只调用一次模型；取消后不执行工具',async()=>{
  const f=fixture();let rounds=0;
  const model={async *stream(){rounds++;yield {type:'text',text:'爸爸，陪我坐一会儿。'};}};
  assert.equal(await collect(f.speech.wrap(model).stream(f.options)),'爸爸，陪我坐一会儿。');assert.equal(rounds,1);assert.equal(f.dispatches(),0);
  const controller=new AbortController();controller.abort();
  await assert.rejects(collect(f.speech.wrap(model).stream({...f.options,signal:controller.signal})),/取消/);
});

test('真实敲打和扣钱进入事实依据，未知碰撞不自动认定是爸爸',()=>{
  const f=fixture(),s=f.get(),at=new Date().toISOString();
  s.life.events.push({eventId:'hit',type:'body.observed',actorId:'dad',occurredAt:at,payload:{event:'knock',detail:{count:3}}},{eventId:'wallet',type:'wallet',actorId:'dad',occurredAt:at,payload:{text:'爸爸扣了20'}},{eventId:'collision',type:'body.observed',occurredAt:at,payload:{event:'collision'}});
  const events=actionFacts(s).experiences;assert.equal(events.length,3);assert.equal(events[0].actorId,'dad');assert.equal(events[2].actorId,null);
});

test('新版恢复无需数小时，吃喝不足仍影响恢复，挨打有哭泣窗口',()=>{
  const now=Date.parse('2026-11-15T01:00:00Z'),h=createHumanity(now);h.stats.pain=60;h.stats.stamina=20;h.stats.energy=20;h.restingUntil=now+20*60000;
  const rested=advanceHumanity(h,now+15*60000);assert.ok(rested.stats.pain<16);assert.ok(rested.stats.stamina>=49);assert.ok(rested.stats.energy>40);
  const awake=structuredClone(h);awake.restingUntil=0;assert.ok(advanceHumanity(awake,now+15*60000).stats.pain>rested.stats.pain);
  const poor=structuredClone(awake);poor.stats.satiety=0;assert.ok(advanceHumanity(poor,now+15*60000).stats.stamina<advanceHumanity(awake,now+15*60000).stats.stamina);
  const hit=reactHumanity(createHumanity(now),'knock',now,{count:3});assert.ok(hit.cryingUntil>now+3000);assert.equal(hit.collision.origin,'user-knock');
});

test('等待动作回执期间触碰可取得状态锁，失败后续写仍串行',async()=>{
  const client={on(){return this;},removeListener(){return this;},release(){},async query(){return {rows:[{acquired:true}],rowCount:1};}};
  const lease=new WriterLease({connect:async()=>client});await lease.acquire();
  let unblock;const pending=new Promise(resolve=>unblock=resolve),sequence=[];
  try{
    const animation=lease.run('main',async()=>{sequence.push('start');await assert.rejects(lease.waitOutside(async()=>{await pending;throw Error('interrupted');}),/interrupted/);sequence.push('resume');});
    await new Promise(setImmediate);
    await lease.run('main',async()=>{sequence.push('touch');unblock();});await animation;
    assert.deepEqual(sequence,['start','touch','resume']);
  }finally{await lease.close();}
});


test('speech waits for a complete validated reply and returns tool results in the same turn',async()=>{
  const f=fixture();let finish;const barrier=new Promise(resolve=>{finish=resolve});let rounds=0;
  const model={async *stream(o){rounds++;if(rounds===1){yield call('c1','act',{actionType:'service.eat-rice',parameters:{itemId:'rice-1'}});}else{assert.equal(JSON.parse(o.messages.at(-1).content).result.status,'COMPLETED');yield {type:'text',text:'饭吃到了'};await barrier;yield {type:'text',text:'，热乎乎的。'};}}};
  const stream=f.speech.wrap(model).stream({...f.options,streamText:true})[Symbol.asyncIterator]();
  const next=stream.next();await new Promise(setImmediate);assert.equal(f.dispatches(),1);
  finish();assert.equal((await next).value.text,'饭吃到了，热乎乎的。');assert.equal((await stream.next()).done,true);assert.equal(rounds,2);
});

test('a wallet change while generating discards the stale reply and uses the new balance',async()=>{
  const f=fixture();let rounds=0;
  const model={async *stream(o){rounds++;if(rounds===1){f.get().legacy.wallet.balance=600;yield {type:'text',text:'还只有100。'};}else{assert.match(o.system,/"饭钱":600/);yield {type:'text',text:'饭钱到账啦。'};}}};
  assert.equal(await collect(f.speech.wrap(model).stream({...f.options,embodiedSnapshot:structuredClone(f.get()),streamText:true})),'饭钱到账啦。');assert.equal(rounds,2);
});

test('a stale action decision is rejected before dispatch and refreshed facts return to the model',async()=>{
  const f=fixture();let rounds=0;
  const model={async *stream(o){if(++rounds===1){f.get().legacy.wallet.balance=600;yield call('eat','act',{actionType:'service.eat-rice',parameters:{itemId:'rice-1'}});}else{assert.match(JSON.parse(o.messages.at(-1).content).result.reason,/状态已变化/);assert.match(o.system,/"饭钱":600/);yield {type:'text',text:'先看看新情况。'};}}};
  assert.equal(await collect(f.speech.wrap(model).stream(f.options)),'先看看新情况。');assert.equal(f.dispatches(),0);
});


test('historical unknown actions do not block buying new rice, and the model can eat its new inventory in the same turn',async()=>{
  const f=fixture(),s=f.get();s.legacy.services.inventory=[];
  s.life.constraints.capabilities.push({name:'service.buy-rice',enabled:true},{name:'care.water',physical:true,enabled:true});
  s.life.constraints.capabilities.find(c=>c.name==='service.eat-rice').physical=true;
  s.life.actions.push({id:'old-eat',actionType:'service.eat-rice',status:'UNKNOWN',sourceIds:[],parameters:{itemId:'old-rice'}},{id:'old-feed',actionType:'care.feed',status:'UNKNOWN',sourceIds:[],parameters:{}},{id:'old-labor',actionType:'labor.step',status:'UNKNOWN',sourceIds:[],parameters:{commandId:'old-command'}});
  let rounds=0;const dispatched=[];
  f.dispatcher.dispatch=async id=>{const action=s.life.actions.find(a=>a.id===id);dispatched.push(action.actionType);action.status='COMPLETED';if(action.actionType==='service.buy-rice'){s.legacy.wallet.balance-=20;s.legacy.services.inventory.push({id:'rice:new-purchase',name:'大白饭',status:'available'});}else{assert.equal(action.parameters.itemId,'rice:new-purchase');s.legacy.services.inventory[0].status='eaten';}s.life.receipts.push({actionId:id,status:'COMPLETED'});};
  const model={async *stream(o){rounds++;if(rounds===1)yield call('buy','act',{actionType:'service.buy-rice',parameters:{}});else if(rounds===2){const data=JSON.parse(o.messages.at(-1).content);assert.equal(data.result.status,'COMPLETED');assert.equal(data.饭钱,80);assert.equal(data.库存[0].id,'rice:new-purchase');yield call('eat','act',{actionType:'service.eat-rice',parameters:{itemId:data.库存[0].id}});}else{assert.equal(JSON.parse(o.messages.at(-1).content).result.status,'COMPLETED');yield {type:'text',text:'饭买来吃到了。'};}}};
  assert.equal(await collect(f.speech.wrap(model).stream(f.options)),'饭买来吃到了。');
  assert.deepEqual(dispatched,['service.buy-rice','service.eat-rice']);assert.equal(rounds,3);assert.equal(s.legacy.wallet.balance,80);assert.equal(s.legacy.services.inventory[0].status,'eaten');assert.equal(s.life.actions.find(a=>a.id==='old-eat').status,'UNKNOWN');
});

test('an uncertain meal still blocks consuming that same bowl, without blocking unrelated later resources',async()=>{
  const f=fixture(),s=f.get();s.life.actions.push({id:'uncertain-eat',actionType:'service.eat-rice',status:'UNKNOWN',sourceIds:[],parameters:{itemId:'rice-1'}});let rounds=0;
  const model={async *stream(o){if(++rounds===1)yield call('eat','act',{actionType:'service.eat-rice',parameters:{itemId:'rice-1'}});else{assert.match(JSON.parse(o.messages.at(-1).content).result.reason,/未确认/);yield {type:'text',text:'这碗还没确认，先不重复吃。'};}}};
  await collect(f.speech.wrap(model).stream(f.options));assert.equal(f.dispatches(),0);
});

test('malformed tool arguments return an error to the same model instead of ending its turn',async()=>{
  const f=fixture();let rounds=0;const model={async *stream(o){if(++rounds===1)yield {type:'tool-call-delta',index:1,id:'bad',name:'act',argumentsDelta:'{'};else{assert.equal(o.messages.at(-1).isError,true);yield {type:'text',text:'我再想想。'};}}};
  assert.equal(await collect(f.speech.wrap(model).stream(f.options)),'我再想想。');assert.equal(f.dispatches(),0);
});


test('工作请求失败后工具返回当前工地位置',async()=>{
  const f=fixture();f.get().legacy.worksite={inside:true,forced:true};
  const speech=createEmbodiedSpeech({loadEnvelope:async()=>structuredClone(f.get())},{signal:f.options.signal,run:async(_id,fn)=>fn()},{},{},{},async()=>{throw Error('身体正被抓住，松开后才能工作');},async()=>{});
  let rounds=0;const model={async *stream(o){if(++rounds===1)yield call('work','begin_work',{});else{const result=JSON.parse(o.messages.at(-1).content);assert.equal(result.工地现状.inside,true);assert.match(result.result.reason,/抓住/);assert.match(o.system,/工作申请失败或未取得动作回执不等于没有进场/);yield {type:'text',text:'我已经在工地，等松开后再搬。'};}}};
  assert.match(await collect(speech.wrap(model).stream(f.options)),/已经在工地/);
});
