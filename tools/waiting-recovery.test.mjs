import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import vm from 'node:vm';
import {createDesktopCommandChannel} from '../dist/host/desktop-command-channel.js';
import {budgetView} from '../dist/host/budget-view.js';
import {createDeterministicLife} from '../dist/host/deterministic-life.js';
import {CanonicalHumanityAdapter} from '../dist/host/humanity-adapter.js';
import {createInitialState,validateProposal} from '../dist/kernel/index.js';
import {ensureSpirit,setSpiritRest} from '../dist/kernel/spirit.js';
import {createHumanity} from '../vendor/dsh-pet/src/host/humanity.mjs';

test('saved stamina limits allow sleep and wake even at maximum exhaustion',()=>{
  const life=createInitialState('main',new Date().toISOString());
  life.constraints.paused=false;
  life.body.stamina=-100;
  life.body.pain=100;
  life.body.injured=true;
  for(const actionType of ['body.sleep','body.wake']){
    const waking=actionType==='body.wake';
    life.body.sleeping=waking;
    life.constraints.capabilities=[{name:actionType,enabled:true,physical:true,bodyLimits:{allowInjured:true,allowSleeping:waking,minStamina:-1,maxPain:101}}];
    const proposal={id:'rest-test',petId:'main',expectedStateVersion:0,actionType,parameters:{},priority:60,interruptPolicy:'safe-point',requiredCapabilities:[actionType],sourceIds:[]};
    assert.doesNotThrow(()=>validateProposal(life,proposal));
    life.body.restrained=true;
    assert.throws(()=>validateProposal(life,proposal),/body limits/);
    life.body.restrained=false;
    life.constraints.capabilities[0].enabled=false;
    assert.throws(()=>validateProposal(life,proposal),/Capability unavailable/);
  }
});

test('exhausted pets retry interrupted sleep and wake with new idempotency keys',async t=>{
  const start=Date.parse('2026-12-08T01:00:00Z');
  t.mock.timers.enable({apis:['Date'],now:start});
  const signal=new AbortController().signal,life=createInitialState('main',new Date().toISOString());
  life.constraints.paused=false;
  ensureSpirit(life).value=0;
  const humanity=Object.assign(createHumanity(start),{helperReady:true,restrained:false});
  const state={petId:'main',life,humanity,legacy:{tokens:{coins:[{status:'floor',surface:'desktop'}]}}};
  const calls=[],gate={run:async(_id,fn)=>fn()};
  const deterministic=createDeterministicLife({get:async()=>humanity},{loadEnvelope:async()=>structuredClone(state)},
    async(_id,input,origin)=>{assert.equal(origin,'autonomous');calls.push(input);return {status:'cancelled'};},gate,{}, {}, {},async()=>{});
  const run=()=>deterministic.run('main',signal,{allowAutonomous:true});
  await run();await run();
  assert.equal(calls[0].command,'/休息');
  assert.equal(calls[0].key,calls[1].key);
  t.mock.timers.tick(120000);
  life.actions.push({actionType:'body.sleep',status:'DISPATCHED'});
  await run();
  assert.equal(calls.length,2);
  life.actions[0].status='CANCELLED';
  await run();
  assert.notEqual(calls[1].key,calls[2].key);
  humanity.sleeping=true;
  setSpiritRest(life,'nap',Date.now());
  t.mock.timers.tick(1200000);
  await run();
  assert.equal(calls[3].command,'/醒来');
  t.mock.timers.tick(120000);
  await run();
  assert.equal(calls[4].command,'/醒来');
  assert.notEqual(calls[3].key,calls[4].key);
});

test('a trusted throw wakes the saved body and lets crying finish before automatic sleep',async t=>{
  const start=Date.parse('2026-12-08T01:00:00Z');
  t.mock.timers.enable({apis:['Date'],now:start});
  const signal=new AbortController().signal,observer={},gate={signal,run:async(_id,fn)=>fn()};
  const life=createInitialState('main',new Date().toISOString());
  life.constraints.paused=false;
  ensureSpirit(life).value=0;
  setSpiritRest(life,'sleep',start);
  const state={petId:'main',life,humanity:{...createHumanity(start),sleeping:true,helperReady:true,restrained:false},legacy:{}};
  const reader={loadEnvelope:async()=>structuredClone(state)};
  const uow={applyBodyObservation:async(_id,edit,committed)=>{edit(state);committed();}};
  const adapter=new CanonicalHumanityAdapter(reader,uow,gate,{},observer);
  await adapter.react('main','wake',{reason:'throw',origin:'user-throw'},'throw-wake-test',observer);
  assert.equal(state.humanity.sleeping,false);
  assert.equal(state.life.spirit.mode,'awake');
  await adapter.react('main','collision',{edge:'floor',speed:1400,origin:'user-throw'},'throw-hit-test',observer);
  assert.ok(state.humanity.cryingUntil>Date.now());
  const calls=[],deterministic=createDeterministicLife({get:async()=>state.humanity},reader,
    async(_id,input)=>calls.push(input.command),gate,{}, {}, {},async()=>{});
  const run=()=>deterministic.run('main',signal,{allowAutonomous:true});
  await run();
  assert.deepEqual(calls,[]);
  t.mock.timers.tick(state.humanity.cryingUntil-start);
  await run();
  assert.deepEqual(calls,['/休息']);
});

test('80 daily calls preserves usage and reserves two calls for records',()=>{
 const pet={config:{learning:{dailyModelCalls:80}},usage:{'2026-11-15':{totalCalls:18,interactiveCalls:236}}};
 assert.equal(budgetView(pet,new Date('2026-11-15T12:00:00Z')).remainingBudget,60);
 assert.equal(budgetView(pet,new Date('2026-11-15T16:00:00Z')).remainingBudget,78);
});

for(const kind of ['body.sleep','body.wake','care.feed','care.water'])test(`trusted interruption settles ${kind} without an unknown result`,async()=>{
 const channel=createDesktopCommandChannel({loadEnvelope:async()=>({legacy:{}})},{});
 try{
  const result=channel.bridge.execute('main',{id:'action',type:kind,payload:{petId:'main',actionId:'action',parameters:{}}},new AbortController().signal);
  await new Promise(setImmediate);
  assert.ok(channel.view('main'));
  if(kind==='care.feed')channel.cancelPet('main','桌面角色已断开',false);
  else channel.cancelPet('main','爸爸按住了身体');
  assert.equal((await result).status,'cancelled');
  assert.equal(channel.view('main'),undefined);
 }finally{channel.close();}
});

test('rest commands report an interruption when busy or unavailable instead of silently disappearing',async()=>{
 const source=await fs.readFile(new URL('../vendor/dsh-pet/runtime/electron-helper/sprite/desktop-body.js',import.meta.url),'utf8');
 for(const scenario of ['busy','dragging','flying','frozen','missing-assets','already-asleep','ready']){
  const receipts=[],calls=[];
  class Sprite{}
  const command={id:'sleep-action',source:'silicon-rest',restKind:'sleep'};
  const context={PetSprite:Sprite,window:{petBridge:{reportActionReceipt:async r=>receipts.push(r)}},
   fetch:async()=>({ok:true,json:async()=>({ok:true,world:{command,body:{phase:'well'}}})}),
   BASE:"http://localhost",AbortSignal,Date,console,setTimeout,clearTimeout,setInterval,clearInterval};
  vm.runInNewContext(source,context);
  const sprite=new Sprite();
  Object.assign(sprite,{ac:new AbortController(),pet:{id:'main'},syncPhoneBody(){},syncAffectBody(){},postSleepAction:kind=>calls.push(kind),
   animations:{sleep:scenario==='missing-assets'?[]:[{start:['start'],loop:['loop'],end:['end']}]},
   dragState:{active:scenario==='dragging'},throwRef:scenario==='flying'?1:null,bodyExecuting:scenario==='busy',frozen:scenario==='frozen',sleeping:scenario==='already-asleep'});
  await sprite.pollBody();await sprite.pollBody();
  if(scenario==='ready'){assert.deepEqual(calls,['sleep']);assert.equal(receipts.length,0);}
  else{assert.equal(receipts.length,1,scenario);assert.equal(receipts[0].status,'interrupted');assert.equal(receipts[0].played,false);assert.equal(calls.length,0);}
 }
});

test('a cancelled sleep command releases the renderer for the next attempt',async()=>{
 const source=await fs.readFile(new URL('../vendor/dsh-pet/runtime/electron-helper/sprite/desktop-body.js',import.meta.url),'utf8');
 class Sprite{}
 let idle=0;
 vm.runInNewContext(source,{PetSprite:Sprite,BASE:'http://localhost',AbortSignal,console,
  fetch:async()=>({ok:true,json:async()=>({ok:true,world:{confirmedSleep:false,body:{phase:'well'}}})})});
 const sprite=Object.assign(new Sprite(),{ac:new AbortController(),pet:{id:'main'},dragState:{active:false},
  sleeping:true,sleepPhase:'start',restAction:{id:'cancelled',kind:'sleep'},pending:{anim:'start'},
  syncPhoneBody(){},syncAffectBody(){},playIdle(){idle++;}});
 await sprite.pollBody();
 assert.equal(sprite.sleeping,false);
 assert.equal(sprite.restAction,null);
 assert.equal(sprite.pending,null);
 assert.equal(idle,1);
});
