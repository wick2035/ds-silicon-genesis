import test from 'node:test';
import assert from 'node:assert/strict';
import {createHumanity,actHumanity,describeHumanity} from '../vendor/dsh-pet/src/host/humanity.mjs';
import {createLegacyServiceActions} from '../dist/host/legacy-service-actions.js';
import {projectBody,projectActionBody} from '../dist/host/body-projection.js';
import {projectOutcome} from '../dist/host/outcome-projector.js';

test('午休时段不会自动进入休息，吃喝与冷却按实际身体状态判断', () => {
  const now=Date.parse('2026-11-14T05:00:00Z'),human=createHumanity(now);
  human.stats.satiety=0;
  assert.equal(describeHumanity(human,now).resting,false);
  const fed=actHumanity(human,'feed',now);
  assert.equal(fed.ok,true);
  assert.ok(describeHumanity(fed.state,now+25000).stats.satiety>0);
  assert.equal(actHumanity(fed.state,'feed',now+1000).reason,'cooldown');
  human.stats.satiety=30;
  assert.equal(actHumanity(human,'feed',now).ok,true);
  human.stats.satiety=31;
  assert.equal(actHumanity(human,'feed',now).ok,true);
  human.stats.satiety=0;
  human.sleeping=true;
  assert.equal(actHumanity(human,'feed',now).reason,'resting');
  human.sleeping=false;
  assert.equal(actHumanity(human,'water',now).ok,true);
  human.restingUntil=now+60000;
  assert.equal(actHumanity(human,'water',now).reason,'resting');
});

test('休息中的饥饿投喂能通过动作校验并凭回执增加饱腹', () => {
  const now=Date.now(),human=createHumanity(now);
  human.stats.satiety=0;human.restingUntil=now+60000;
  human.helperReady=true;human.restrained=false;
  const draft={petId:'main',humanity:human,legacy:{wallet:{balance:100,frozen:false},config:{costs:{feed:0}}},life:{events:[],relationships:[],invalidSources:{}}};
  const projected=projectBody(draft);
  assert.equal(projected.body.sleeping,true);
  assert.equal(projectActionBody(draft,projected,'care.feed').body.sleeping,false);
  assert.equal(projectActionBody(draft,projected,'service.eat-rice').body.sleeping,false);
  assert.equal(projectActionBody(draft,projected,'labor.step').body.sleeping,true);
  const intent={id:'feed-test',type:'care.feed',payload:{parameters:{}}};
  const receipt={status:'completed',evidence:{confirmed:true,actionId:intent.id,kind:intent.type,played:true,itemId:'parent'}};
  projectOutcome(draft,intent,receipt,new Date(now).toISOString(),'receipt');
  assert.ok(describeHumanity(draft.humanity,now+25000).stats.satiety>0);
});

test('手动喂饭允许睡眠、重伤和冷却，只在已经吃饱时拒绝', async () => {
  const now=Date.now(), human=createHumanity(now);
  human.stats.satiety=45;
  human.stats.stamina=0;
  human.stats.pain=100;
  human.sleeping=true;
  human.cooldowns.feed=now+60000;
  const state={petId:'main',version:1,humanity:human,legacy:{},life:{actions:[],events:[],receipts:[],invalidSources:{}}};
  let writes=0;
  const service=createLegacyServiceActions(
    {loadEnvelope:async()=>structuredClone(state)},
    {signal:new AbortController().signal,run:async(_id,fn)=>fn()},
    {apply:async(_id,_version,apply)=>{writes++;apply(state);return structuredClone(state);}},
    {queueDraft(draft){draft.life.actions.at(-1).status='PENDING';return {};}},
    {dispatch:async(id)=>{state.life.actions.find(action=>action.id===id).status='COMPLETED';}},
  );
  const request={key:'feed-test-123',command:'/喂'};
  assert.equal((await service('main',request)).status,'done');
  assert.equal(state.life.actions[0].priority,100);
  assert.equal(state.life.actions[0].interruptPolicy,'noninterruptible');
  human.stats.satiety=98;
  await assert.rejects(service('main',{...request,key:'feed-test-full'}),/已经吃饱/);
  assert.equal(writes,1);

  const action=state.life.actions[0];
  const receipt={status:'completed',evidence:{confirmed:true,actionId:action.id,kind:action.actionType,played:true,itemId:'parent'}};
  projectOutcome(state,{id:action.id,type:action.actionType,payload:{parameters:{}}},receipt,new Date(now).toISOString(),'receipt');
  assert.equal(state.humanity.sleeping,true);
  assert.equal(state.humanity.lastFedAt,now);
});
