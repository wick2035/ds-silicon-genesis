import test from 'node:test';
import assert from 'node:assert/strict';
import {createHumanity,describeHumanity,advanceHumanity} from '../vendor/dsh-pet/src/host/humanity.mjs';
import {createCareReactions,careReactionLeaf} from '../dist/host/care-reactions.js';
import {createLegacyRequestAdapter} from '../dist/host/legacy-request-adapter.js';
import {createDeterministicLife} from '../dist/host/deterministic-life.js';
import {createDesktopCommandChannel} from '../dist/host/desktop-command-channel.js';
import {projectOutcome} from '../dist/host/outcome-projector.js';
import {validateManualService} from '../dist/host/manual-service-validation.js';
import {readFile} from 'node:fs/promises';
import vm from 'node:vm';
import {createInitialState} from '../dist/kernel/index.js';
import {projectBody} from '../dist/host/body-projection.js';
import {ActionCoordinator} from '../dist/host/action-coordinator.js';
import {CanonicalActionLifecycle} from '../dist/host/action-lifecycle.js';
import {createLegacyServiceActions} from '../dist/host/legacy-service-actions.js';
import {CanonicalHumanityAdapter} from '../dist/host/humanity-adapter.js';

test('桌宠只把有效的头部长按记为摸摸，短点仍可组成敲击',async()=>{
  const sources=await Promise.all(['input.js','rice-interaction.js'].map(name=>
    readFile(new URL('../vendor/dsh-pet/runtime/electron-helper/sprite/'+name,import.meta.url),'utf8')));
  let now=1000,requests=0,knocks=0;
  class Sprite{
    dragState={};pet={id:'main'};pos={x:0,y:0};winOffset={x:0,y:0};lastPressAt=-Infinity;
    hitRect={x:0,y:0,w:100,h:100};halfW=50;halfH=50;
    hit={classList:{add(){},remove(){}},setPointerCapture(){},
      getBoundingClientRect:()=>({left:0,top:0,width:100,height:100})};
    stopThrow(){this.throwState=null;} stopMove(){} stopDragFollow(){} setTip(){}
    syncInputBusy=()=>{};
    playRiceTap=()=>{};showRiceImpact=()=>{};showPainReaction=()=>{};
    animations={drag:[]};
    requestCare(action){assert.equal(action,'pet');requests++;return Promise.resolve();}
  }
  vm.runInNewContext(sources.join('\n'),{PetSprite:Sprite,window:{},console:{log(){}},
    performance:{now:()=>now},toLocal:x=>x,isOpenShortcut:e=>e.ctrlKey,playClickSound(){},
    S:{DRAG_THRESHOLD:5,SLINGSHOT_DOUBLE_MS:200,SCORE_MIN_SPEED:500}});
  const sprite=new Sprite();
  sprite.postRiceEvent=async({action})=>{assert.equal(action,'knock');knocks++;};
  const input=async({hold=450,y=20,endX=50,type='pointerup',airborne=false}={})=>{
    if(airborne)sprite.throwState={vx:10,vy:10};
    const down={button:0,pointerId:1,clientX:50,screenX:50,clientY:y,screenY:y};
    sprite.onPointerDown(down);
    now+=hold;
    sprite.onPointerUp({...down,type,clientX:endX,screenX:endX});
    sprite.onClick(down);
    await Promise.resolve();
    await Promise.resolve();
  };
  await input({hold:65});now+=100;
  await input({hold:65});now+=100;
  await input({hold:65});
  assert.equal(knocks,1);
  assert.equal(requests,0);
  now+=1000;
  await input({y:80});await input({type:'pointercancel'});await input({airborne:true});await input({endX:60});
  assert.equal(requests,0);
  await input();
  assert.equal(requests,1);
  sprite.onClick({});
  assert.equal(requests,1);
});

test('摸摸请求拒绝重复排队和冷却期请求，派发时取消旧请求',async()=>{
  const now=Date.now(),humanity=createHumanity(now);
  const life=createInitialState('main',new Date(now).toISOString());
  const id='queued-pet',action={id,petId:'main',actionType:'care.pet',parameters:{legacyCommand:'/摸摸'},
    status:'PENDING',createdAt:new Date(now).toISOString(),sourceIds:[]};
  life.actions.push(action);
  const state={petId:'main',version:1,life,humanity,legacy:{manualServiceRequests:{[id]:{kind:'care.pet'}}}};
  const gate={signal:new AbortController().signal,run:async(_id,fn)=>fn()};
  const service=createLegacyServiceActions({loadEnvelope:async()=>state},gate,
    {apply:async()=>assert.fail('重复请求不应写入')},{},{});
  await assert.rejects(service('main',{key:'second-touch',command:'/摸摸'}),/正在处理上一次/);
  action.createdAt=new Date(now-60_000).toISOString();
  humanity.cooldowns.pet=now+20_000;
  await assert.rejects(service('main',{key:'cooldown-touch',command:'/摸摸'}),/刚摸过头/);
  const lifecycle=new CanonicalActionLifecycle(projectBody,()=>new Date(now));
  const intent={id,type:action.actionType,payload:{petId:'main',actionId:id,actionType:action.actionType,parameters:action.parameters}};
  assert.deepEqual(lifecycle.prepare(state,intent),{allowed:false,reason:'摸摸请求已过期，请重新操作'});
  assert.equal(action.status,'PENDING');
});

test('身体快照按当前时间恢复姿态，且不改写已保存状态',async()=>{
  const then=Date.parse('2026-11-14T06:05:41Z'),now=then+180000,human=createHumanity(then);
  human.injury={at:then,curlUntil:then+47000,guardUntil:then+108000};
  const original=structuredClone(human);
  const adapter=new CanonicalHumanityAdapter({loadEnvelope:async()=>({humanity:human})},{}, {},{},{},()=>now);
  assert.equal((await adapter.snapshot('main')).body.phase,'well');
  assert.deepEqual(human,original);
});

test('受伤保护姿态中喝水仍播放对应动作，完成后恢复原保护状态',async()=>{
  const source=await readFile(new URL('../vendor/dsh-pet/runtime/electron-helper/sprite/desktop-body.js',import.meta.url),'utf8');
  const crying=await readFile(new URL('../vendor/dsh-pet/runtime/electron-helper/sprite/crying.js',import.meta.url),'utf8');
  const receipts=[],classes=new Set(['is-crying']);
  const video={readyState:2,paused:false,playbackRate:1,addEventListener(name,cb){if(name==='ended')setImmediate(cb);}};
  class Sprite {playIdle(){} switchTo(name){this.anim=name;} dispose(){} showWhisper(){}}
  const context={PetSprite:Sprite,window:{petBridge:{reportActionReceipt:async r=>{receipts.push(r);}}},document:{hidden:false},
    requestAnimationFrame:fn=>setImmediate(fn),cancelAnimationFrame:clearImmediate,setTimeout,clearTimeout,setInterval,clearInterval,performance};
  vm.runInNewContext(crying+'\n'+source,context);
  const sprite=new Sprite();Object.assign(sprite,{ac:new AbortController(),pet:{id:'main'},bodyProtected:true,dragState:{active:false},
    humanity:{body:{phase:'guarded'},crying:false},painStage:{dataset:{bodyPhase:'guarded'},classList:{add:x=>classes.add(x),remove:x=>classes.delete(x)}},
    stopMove(){},front:0,videoA:video,videoB:video,pos:{x:0,y:0}});
  await sprite.executeBody({id:'drink',actionId:'drink',itemId:'water',index:0,source:'silicon-eat',steps:[{action:'drink'}]},{drink:['喝水']});
  assert.deepEqual(receipts.map(r=>r.status),['playing','completed']);
  assert.equal(receipts[1].played,true);assert.equal(sprite.bodyProtected,true);assert.ok(classes.has('is-crying'));
});

test('时段会影响困意但不强制入睡，清醒修复慢于主动休息',()=>{
  const now=Date.parse('2026-11-14T05:00:00Z'),state=createHumanity(now);
  state.stats.energy=60;state.stats.stamina=60;
  assert.equal(describeHumanity(state,now).resting,false);
  assert.ok(describeHumanity(state,now).desires.rest>40);
  const later=advanceHumanity(state,now+3600000);
  const resting=structuredClone(state);resting.restingUntil=now+3600000;
  const recovered=advanceHumanity(resting,now+3600000);
  assert.equal(describeHumanity(later,now+3600000).resting,false);
  assert.ok(later.stats.energy>60 && later.stats.energy<recovered.stats.energy);
  assert.ok(later.stats.stamina>60 && later.stats.stamina<recovered.stats.stamina);
});

test('体力很低不会自动入睡，真正睡着也不会自动唤醒',async()=>{
  const now=Date.now(),human=createHumanity(now);
  human.stats.energy=1;human.stats.stamina=1;human.stats.satiety=80;human.helperReady=true;human.restrained=false;
  const state={humanity:human,legacy:{services:{inventory:[]},wallet:{},config:{},labor:{contracts:[]}},life:{events:[],actions:[],commitments:[],constraints:{paused:false,capabilities:[]},invalidSources:{}}};
  let writes=0;
  const gate={signal:new AbortController().signal,run:async(_id,fn)=>fn()};
  const life=createDeterministicLife({get:async()=>human},{loadEnvelope:async()=>state},async()=>{throw Error('不应触发服务');},gate,{apply:async()=>{writes++;}},{queue:async()=>{throw Error('不应排队');}},{dispatch:async()=>{throw Error('不应派发');}},async()=>{});
  await life.run('main',gate.signal,{allowAutonomous:true});
  human.sleeping=true;human.stats.energy=100;human.stats.stamina=100;
  await life.run('main',gate.signal,{allowAutonomous:true});
  assert.equal(writes,0);
});

test('只有真实提交的吃喝触发回应，模型失败不会编造回应',async()=>{
  const base={petId:'main',humanity:{lastThought:'咕噜，谢谢爸爸'},life:{events:[{eventId:'old'}],invalidSources:{}}};
  const calls=[],shown=[];
  const observe=createCareReactions(base,async(_id,event)=>{calls.push(event);if(event.eventId==='water')throw Error('模型不可用');return '好香呀，爸爸';},text=>shown.push(text));
  const state=structuredClone(base);
  state.life.events.push({eventId:'water',type:'social.care',payload:{action:'water'}},{eventId:'feed',type:'social.care',payload:{action:'feed'}},{eventId:'pending',type:'action.pending',payload:{action:'feed'}});
  observe(state);observe(state);
  await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(calls.map(x=>x.eventId),['water','feed']);
  assert.match(calls[0].description,/喝了水/);
  assert.match(calls[1].description,/喂了你一口饭/);
  assert.equal(shown.length,2);assert.match(shown[0],/^【系统反馈】.*照料已完成/);assert.equal(shown[1],'好香呀，爸爸');
});

test('喝水必须播放对应动作，完成回执后才增加水分',async()=>{
  const now=Date.now(),human=createHumanity(now);human.stats.hydration=20;
  const draft={petId:'main',legacy:{},humanity:human,life:{events:[],relationships:[],invalidSources:{}}};
  const channel=createDesktopCommandChannel({loadEnvelope:async()=>structuredClone(draft)},{});
  const intent={id:'drink-action',type:'care.water',payload:{petId:'main',actionId:'drink-action',parameters:{}}};
  const pending=channel.bridge.execute('main',intent,new AbortController().signal);await new Promise(setImmediate);
  const visual=channel.view('main');assert.equal(visual.steps[0].action,'drink');assert.equal(visual.itemId,'water');
  assert.equal(draft.humanity.stats.hydration,20);
  await assert.rejects(channel.receipt({petId:'main',id:intent.id,actionId:intent.id,itemId:'parent',index:0,surface:'desktop',status:'completed',played:true}));
  await channel.receipt({petId:'main',id:intent.id,actionId:intent.id,itemId:'water',index:0,surface:'desktop',status:'completed',played:true});
  const receipt=await pending;assert.equal(receipt.status,'completed');
  projectOutcome(draft,intent,receipt,new Date(now).toISOString(),'receipt');
  assert.ok(describeHumanity(draft.humanity,now+25000).stats.hydration>20);
  assert.equal(draft.life.events[0].payload.action,'water');channel.close();
});

test('喝水中断不会改变水分，手动来源才能使用已有照料权限',async()=>{
  const now=Date.now(),human=createHumanity(now);human.stats.hydration=20;
  const state={petId:'main',version:1,body:{sleeping:true,restrained:true,injured:true,pain:100,stamina:0},goals:[],events:[{eventId:'manual',type:'service.requested',source:'user',actorId:'dad',payload:{kind:'care.water',actionId:'drink'}}],invalidSources:{},constraints:{paused:true,permissions:[],capabilities:[{name:'care.feed',enabled:true,physical:true}]}};
  const draft={petId:'main',legacy:{manualServiceRequests:{drink:{kind:'care.water',sourceId:'manual'}}},humanity:human,life:{events:state.events,relationships:[],invalidSources:{}}};
  const proposal={id:'drink',petId:'main',actionType:'care.water',expectedStateVersion:1,priority:60,interruptPolicy:'safe-point',parameters:{},requiredCapabilities:['care.water'],sourceIds:['manual']};
  assert.doesNotThrow(()=>validateManualService(draft,state,proposal));
  assert.throws(()=>validateManualService({...draft,legacy:{}},state,proposal),/来源无效/);
  projectOutcome(draft,{id:'drink',type:'care.water',payload:{parameters:{}}},{status:'cancelled',evidence:{}},new Date(now).toISOString(),'receipt');
  assert.equal(draft.humanity.stats.hydration,20);
});

test('手动照料动作各自使用对应的桌面动作',async()=>{
  const channel=createDesktopCommandChannel({loadEnvelope:async()=>({legacy:{manualServiceRequests:{'care-water':{}}}})},{});
  for(const [care,expected] of [['feed','eat'],['water','drink'],['pet','pet'],['play','play'],['soothe','soothe'],['accompany','accompany']]){
    const id='care-'+care,intent={id,type:'care.'+care,payload:{petId:'main',actionId:id,parameters:{}}};
    const pending=channel.bridge.execute('main',intent,new AbortController().signal);await new Promise(setImmediate);
    const visual=channel.view('main');assert.equal(visual.steps[0].action,expected);
    assert.equal(visual.priorityCare,true);
    channel.cancelPet('main','碰撞');
    assert.equal(channel.view('main').id,id);
    await channel.receipt({petId:'main',id,actionId:id,itemId:care==='feed'?'parent':care,index:0,surface:'desktop',status:'completed',played:true});
    assert.equal((await pending).status,'completed');
  }
  channel.close();
});

test('被打断的照料保留桌面回执中的可解释原因',async()=>{
  const channel=createDesktopCommandChannel({loadEnvelope:async()=>({legacy:{}})},{});
  const id='interrupted-drink',intent={id,type:'care.water',payload:{petId:'main',actionId:id,parameters:{}}};
  const pending=channel.bridge.execute('main',intent,new AbortController().signal);await new Promise(setImmediate);
  await channel.receipt({petId:'main',id,actionId:id,itemId:'water',index:0,surface:'desktop',status:'interrupted',reason:'动作被其他互动打断'});
  const result=await pending;assert.equal(result.status,'cancelled');assert.equal(result.evidence.reason,'动作被其他互动打断');channel.close();
});

test('照料回应走桌面可见气泡，并按语音设置决定是否朗读',async()=>{
  const source=await readFile(new URL('../vendor/dsh-pet/runtime/electron-helper/events.js',import.meta.url),'utf8');
  const start=source.indexOf('function applySayLeaf('),end=source.indexOf('\n/** 工作状态叶子',start);
  assert.ok(start>=0&&end>start);
  const shown=[],sprite={pet:{id:'main'},showCareReaction:(text,duration)=>shown.push(['care',text,duration]),showWhisper:()=>shown.push(['random'])};
  const data=careReactionLeaf('喝到了',true),context={sprites:[sprite],S:{readSay:leaf=>({kind:'say',...leaf.data}),playSayVoice:said=>shown.push(['voice',said.voiceTo])}};
  context.leaf={data};vm.runInNewContext(source.slice(start,end)+'\napplySayLeaf("main",leaf);',context);
  assert.deepEqual(shown,[['care','喝到了',12000],['voice','desktop']]);
  assert.equal(careReactionLeaf('喝到了',false).voiceTo,undefined);
});

test('照料完成后面板立即显示真实结果，不等待模型回应',async()=>{
  const gate={signal:new AbortController().signal,run:async(_id,fn)=>fn()};
  const waits=[];
  const adapter=createLegacyRequestAdapter({store:{loadEnvelope:async()=>null},gate,domain:{},humanity:{snapshot:async()=>({lastThought:'备用回应'})},
    resolvePet:()=>({petId:'main',name:'大肥鱼'}),service:async()=>({ok:true,status:'done',actionId:'drink-id',message:'照料已完成'}),
    waitCareResponse:async id=>{waits.push(id);return '咕噜，谢谢爸爸。';}});
  const result=await adapter('http://localhost/humanity/care?pet=main','POST',JSON.stringify({action:'water'}));
  assert.equal(result.obj.text,'喝水已完成。');assert.deepEqual(waits,[]);
});

test('模型返回空内容时不会发布虚构的照料回应',async()=>{
  const base={petId:'main',humanity:{lastThought:'喝到啦'},life:{events:[],invalidSources:{}}},shown=[];
  const observe=createCareReactions(base,async()=>'',text=>shown.push(text));
  observe({...base,life:{...base.life,events:[{eventId:'care-water:test',type:'social.care',payload:{action:'water'}}]}});
  assert.match(await observe.wait('care-water:test'),/^【系统反馈】/);assert.equal(shown.length,1);assert.match(shown[0],/模型未返回完整回应/);
});

test('照料回应显示期间不会被普通心情气泡盖掉',async()=>{
  const source=await readFile(new URL('../vendor/dsh-pet/runtime/electron-helper/sprite/desktop-body.js',import.meta.url),'utf8');
  const shown=[];class Sprite{showWhisper(text){shown.push(text);}playIdle(){}switchTo(){}dispose(){}}
  vm.runInNewContext(source,{PetSprite:Sprite});const sprite=new Sprite();
  sprite.showCareReaction('喝到啦，谢谢爸爸。',12000);sprite.showInnerThought('其他心情');
  assert.deepEqual(shown,['喝到啦，谢谢爸爸。']);
});

test('即时操作反馈在空闲时带动画，正在播放真实身体动作时不打断它',async()=>{
  const source=await readFile(new URL('../vendor/dsh-pet/runtime/electron-helper/sprite/desktop-body.js',import.meta.url),'utf8');
  const shown=[];class Sprite{showWhisper(...args){shown.push(args);}playIdle(){}switchTo(){}dispose(){}}
  vm.runInNewContext(source,{PetSprite:Sprite});const sprite=new Sprite();sprite.animations={events:{whisper:['talk']}};
  sprite.showCareReaction('到账',8000,true);sprite.bodyExecuting=true;sprite.showCareReaction('已完成',8000,true);
  assert.equal(shown[0][4],true);assert.equal(shown[1][4],false);
});

test('喝水请求经过排队、桌面播放和可信回执后才落账',async()=>{
  const now=Date.now(),human=createHumanity(now);human.stats.hydration=20;human.helperReady=true;human.restrained=false;
  const life=createInitialState('main',new Date(now).toISOString());
  life.constraints.paused=false;life.constraints.capabilities=[{name:'care.feed',enabled:true,physical:true,bodyLimits:{allowInjured:true,minStamina:-1,maxPain:101}}];
  let state={petId:'main',version:0,humanity:human,legacy:{},life};
  const gate={signal:new AbortController().signal,run:async(_id,fn)=>fn()};
  const store={loadEnvelope:async()=>structuredClone(state)};
  const uow={apply:async(_id,version,fn)=>{assert.equal(version,state.version);const draft=structuredClone(state);fn(draft);draft.version++;state=draft;return draft;}};
  const actions=new ActionCoordinator(uow,projectBody),lifecycle=new CanonicalActionLifecycle(projectBody);
  const channel=createDesktopCommandChannel(store,{});
  const dispatcher={dispatch:async id=>{
    const action=state.life.actions.find(a=>a.id===id),intent={id,type:action.actionType,payload:{petId:'main',actionId:id,actionType:action.actionType,parameters:action.parameters}};
    assert.equal(lifecycle.prepare(state,intent).allowed,true);
    const pending=channel.bridge.execute('main',intent,gate.signal);await new Promise(setImmediate);
    const command=channel.view('main');assert.equal(command.steps[0].action,'drink');assert.equal(state.humanity.stats.hydration,20);
    await channel.receipt({petId:'main',id,actionId:id,itemId:'water',index:0,surface:'desktop',status:'completed',played:true});
    const receipt=await pending;lifecycle.complete(state,intent,receipt);return receipt;
  }};
  const service=createLegacyServiceActions(store,gate,uow,actions,dispatcher);
  const result=await service('main',{key:'drink-request-123',command:'/喝水'});
  assert.equal(result.status,'done');
  const care=state.life.events.find(e=>e.type==='social.care');
  assert.equal(care.actorId,'dad');assert.deepEqual(care.payload,{action:'water',selfInitiated:false});
  assert.equal(state.life.events.find(e=>e.type==='action.receipt').payload.feedback,'喝水已完成。');
  assert.ok(describeHumanity(state.humanity,Date.now()+25000).stats.hydration>20);
  channel.close();
});

test('口渴时自主播放喝水动画，完成后补水且不记作爸爸照料',async()=>{
  const now=Date.now(),human=createHumanity(now);
  Object.assign(human,{helperReady:true,restrained:false,lastInteraction:now-3600000});
  const life=createInitialState('main',new Date(now).toISOString());
  life.constraints.paused=false;
  life.constraints.capabilities=[{name:'care.feed',enabled:true,physical:true,bodyLimits:{allowInjured:true,minStamina:-1,maxPain:101}}];
  const state={petId:'main',version:0,humanity:human,legacy:{},life};
  const gate={signal:new AbortController().signal,run:async(_id,fn)=>fn()};
  const store={loadEnvelope:async()=>structuredClone(state)};
  const intents=new Map();
  const uow={apply:async(_id,version,fn)=>{
    assert.equal(version,state.version);
    const draft=structuredClone(state),result=fn(draft);
    for(const intent of result.intents??[])intents.set(intent.id,intent);
    Object.assign(state,draft,{version:version+1});
  }};
  const actions=new ActionCoordinator(uow,projectBody),lifecycle=new CanonicalActionLifecycle(projectBody);
  const channel=createDesktopCommandChannel(store,{});
  let interrupted=true;
  const dispatcher={dispatch:async id=>{
    const intent=intents.get(id);
    assert.equal(lifecycle.prepare(state,intent).allowed,true);
    const pending=channel.bridge.execute('main',intent,gate.signal);
    await new Promise(setImmediate);
    assert.equal(channel.view('main').steps[0].action,'drink');
    assert.equal(state.humanity.stats.hydration,20);
    await channel.receipt({petId:'main',id,actionId:id,itemId:'water',index:0,surface:'desktop',
      status:interrupted?'interrupted':'completed',played:!interrupted});
    lifecycle.complete(state,intent,await pending);
  }};
  const deterministic=createDeterministicLife({get:async()=>state.humanity},store,async()=>assert.fail('无需用户指令'),gate,uow,actions,dispatcher,async()=>{});
  const run=(allowAutonomous=true)=>deterministic.run('main',gate.signal,{allowAutonomous});
  try{
    state.humanity.stats.hydration=30;
    await run();
    state.humanity.stats.hydration=20;
    await run(false);
    state.humanity.sleeping=true;
    await run();
    state.humanity.sleeping=false;
    state.humanity.restrained=true;
    await run();
    state.humanity.restrained=false;
    state.legacy.chatTurns={live:{status:'running',at:now}};
    await run();
    delete state.legacy.chatTurns;
    state.life.constraints.capabilities.push({name:'care.water',enabled:false});
    await run();
    state.life.constraints.capabilities.pop();
    assert.equal(intents.size,0);

    await run();
    assert.equal(state.life.actions.at(-1)?.status,'CANCELLED');
    assert.equal(state.humanity.stats.hydration,20);
    assert.equal(state.life.events.some(e=>e.type==='social.care'),false);

    interrupted=false;
    await run();
    assert.equal(state.life.actions.at(-1).status,'COMPLETED');
    const care=state.life.events.find(e=>e.type==='social.care');
    assert.equal(care.actorId,undefined);
    assert.deepEqual(care.payload,{action:'water',selfInitiated:true});
    assert.equal(state.humanity.lastInteraction,human.lastInteraction);
    assert.equal(state.life.relationships.length,0);
    assert.ok(describeHumanity(state.humanity,Date.now()+25000).stats.hydration>20);
    await run();
    assert.equal(intents.size,2);
  }finally{channel.close();}
});
