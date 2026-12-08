import test from 'node:test';
import assert from 'node:assert/strict';
import {createInitialState,invalidateDependents,rebuildRelationships} from '../dist/kernel/index.js';
import {completeReceiptGoals,practiceGoalFor} from '../dist/kernel/goal-lifecycle.js';
import {experienceProvenance} from '../dist/kernel/experience-provenance.js';
import {createDevelopment} from '../dist/host/development.js';
import {createLifeApi,createLifeManagement} from '../dist/host/life-api.js';
import {developmentMaterial} from '../dist/host/development-material.js';
import {historicalMemory} from '../dist/host/conversation-history.js';
import {createHumanity} from '../vendor/dsh-pet/src/host/humanity.mjs';

const date='2026-12-08',now=Date.parse(date+'T20:00:00+08:00');
const stamp=(day,hour=12)=>new Date(Date.UTC(2026,11,day,hour-8)).toISOString();
const event=(eventId,type,occurredAt,payload,fields={})=>({eventId,type,petId:'main',source:'coordinator',occurredAt,
  receivedAt:occurredAt,evidenceLevel:'observed',payload,...fields});

test('trust changes only with attributed observed encounters and recovers separately',()=>{
 const life=createInitialState('main',stamp(6));
 life.events.push(
  event('gpt-story','conversation.user',stamp(6),{text:'（GPT 害你受伤）'},{source:'desktop',actorId:'dad',roleplayActor:'gpt'}),
  event('old-dad-hit','body.observed',stamp(6),{event:'knock'},{source:'helper',actorId:'dad'}),
  event('gpt-hit','body.observed',stamp(7),{event:'knock',relationshipImpact:true},{source:'helper',actorId:'dad',roleplayActor:'gpt'}),
  event('gpt-hit-burst','body.observed',stamp(7),{event:'knock',relationshipImpact:true},{source:'helper',actorId:'dad',roleplayActor:'gpt'}),
  event('dad-care','social.care',stamp(8),{action:'pet'},{source:'executor',actorId:'dad'}),
  event('gpt-care','social.care',stamp(8),{action:'pet'},{source:'executor',actorId:'dad',roleplayActor:'gpt'}),
 );
 rebuildRelationships(life);
 assert.equal(life.relationships.find(r=>r.personId==='dad').trust,50.5);
 assert.equal(life.relationships.find(r=>r.personId==='gpt').trust,45.5);
 assert.deepEqual(life.relationships.find(r=>r.personId==='gpt').sourceIds,['gpt-hit','gpt-care']);
 life.invalidSources['gpt-hit']='撤回';
 life.invalidSources['gpt-hit-burst']='撤回';
 rebuildRelationships(life);
 assert.equal(life.relationships.find(r=>r.personId==='gpt').trust,50.5);
});

test('a trust correction is replayed for its subject before future impacts',async()=>{
 const at='2026-11-14T00:00:00.000Z';
 const life=createInitialState('main',at);
 life.events.push(
  event('dad-message','social.message',at,{}, {actorId:'dad'}),
  event('gpt-message','social.message',at,{}, {actorId:'dad',roleplayActor:'gpt'}),
 );
 rebuildRelationships(life);
 const state={version:1,legacy:{},life};
 const gate={signal:new AbortController().signal,run:(_id,op)=>op()};
 const manage=createLifeManagement({loadEnvelope:async()=>state},gate,{apply:async(_id,_version,edit)=>edit(state)},()=>({}));
 const api=createLifeApi({authorize:()=>true,petId:()=> 'main',manage,getState:async()=>life});
 const post=(fields={})=>api(new Request('http://localhost/api/life/manage',{method:'POST',headers:{'content-type':'application/json'},
  body:JSON.stringify({kind:'relationship-trust',personId:'dad',expectedTrust:50,trust:95,reason:'校正历史记录',version:1,...fields})}));
 assert.equal((await post({trust:101})).status,400);
 assert.equal((await post({expectedTrust:5})).status,409);
 assert.equal((await post()).status,200);
 const read=(id)=>life.relationships.find(r=>r.personId===id);
 assert.equal(read('dad').trust,95);
 assert.equal(read('dad').familiarity,.4);
 assert.equal(read('gpt').trust,50);
 const correction=life.events.at(-1);
 life.events.push(event('later-dad-hit','body.observed',new Date(Date.parse(correction.occurredAt)+60_000).toISOString(),
  {event:'knock',relationshipImpact:true},{source:'helper',actorId:'dad'}));
 rebuildRelationships(life);
 assert.equal(read('dad').trust,90);
 life.invalidSources[correction.eventId]='撤回';
 rebuildRelationships(life);
 assert.equal(read('dad').trust,45);
});

test('diary and recollection preserve the provenance of edits, roleplay and observations',()=>{
 const life=createInitialState('main',stamp(8));
 const events=[
  event('scenario','conversation.user',stamp(8),{text:'（你被火烧伤了）'},{source:'desktop',actorId:'dad',roleplayActor:'gpt'}),
  event('diary-edit','management.memory',stamp(8),{kind:'diary-edit',diaryDate:date},{source:'user',evidenceLevel:'reported'}),
  event('felt','self.thought',stamp(8),{text:'我怕',sourceIds:['scenario']},{evidenceLevel:'inferred'}),
  event('real-contact','body.observed',stamp(8),{event:'collision'},{source:'helper'}),
  event('request','action.dispatched',stamp(8),{actionId:'dispatched'}),
  event('confirmed','action.receipt',stamp(8),{status:'COMPLETED',actionId:'confirmed'},{source:'outbox'}),
 ];
 life.events.push(...events);
 assert.deepEqual(events.map(experienceProvenance),['scenario','edited','subjective','observed','intent','observed']);
 const rows=developmentMaterial({life},date);
 assert.equal(rows.find(e=>e.id==='scenario').provenance,'scenario');
 assert.equal(rows.find(e=>e.id==='diary-edit').provenance,'edited');
 assert.equal(rows.find(e=>e.id==='felt').speakers[0].provenance,'scenario');
 assert.equal(rows.find(e=>e.id==='confirmed').provenance,'observed');
 const memory=historicalMemory({content:'更正后的日记',evidenceLevel:'reported',sourceIds:['diary-edit','scenario','real-contact']},life);
 assert.deepEqual(memory.sources.map(e=>e.provenance),['edited','scenario','observed']);
});

function recordResult(life,id,day,type,goalId,status='COMPLETED'){
 const at=stamp(day),receiptId='receipt:'+id,eventId='result:'+id;
 life.actions.push({id,goalId,actionType:type,autonomous:true,sourceIds:[],receiptId,status,createdAt:at,updatedAt:at});
 life.receipts.push({receiptId,actionId:id,status,occurredAt:at,evidenceLevel:'observed',details:{confirmed:true}});
 life.events.push(event(eventId,'action.receipt',at,{actionId:id,status},{source:'outbox',causationId:receiptId}));
 return {at,eventId};
}

test('reflection stores a durable goal, which takes successful autonomous receipts on two later days',async()=>{
 let state={petId:'main',version:0,life:createInitialState('main',stamp(6)),legacy:{},humanity:createHumanity(now)};
 const first=recordResult(state.life,'old-purchase',7,'service.buy-rice',undefined,'FAILED');
 const second=recordResult(state.life,'old-cook',8,'service.cook-rice',undefined,'CANCELLED');
 state.life.events.push(event('story-only','conversation.user',stamp(8),{text:'（早已煮好饭）'},{source:'desktop',actorId:'dad'}));
 const signal=new AbortController().signal,gate={signal,run:async(_id,fn)=>fn()};
 const uow={apply:async(_id,version,fn)=>{assert.equal(version,state.version);const draft=structuredClone(state);fn(draft);draft.version++;state=draft;}};
 const reader={loadEnvelope:async()=>structuredClone(state)};
 const engine=createDevelopment(reader,gate,uow,{runAs:async(_id,_kind,fn)=>fn()},{
   agentDefaultModel:{currentSelection:()=>({provider:'test',model:'test'})},
   llm:{async *stream(input){
    const {events,practiceEvidence}=JSON.parse(input.messages[0].content);
    assert.equal(practiceEvidence.length,2);
    assert.ok(practiceEvidence.every(e=>e.supports.includes('service.cook-rice')));
    const actual=events.find(e=>e.type==='action.receipt');
    assert.equal(actual.provenance,'observed');
    yield {type:'text',text:JSON.stringify({text:'等有米时本鱼想准备下一顿。',sources:[actual.id],
      practice:{actionType:'service.cook-rice',sources:practiceEvidence.map(e=>e.id)}})};
   }},
 },()=>now);
 assert.equal(await engine.task('main','reflection',signal,true,date),true);
 state=JSON.parse(JSON.stringify(state));
 const life=state.life,goal=practiceGoalFor(life,'service.cook-rice',now);
 assert.equal(goal.status,'active');
 assert.ok(goal.sourceIds.includes(first.eventId)&&goal.sourceIds.includes(second.eventId));
 assert.ok(!goal.sourceIds.includes('story-only'));
 const complete=(id,day,type,status='COMPLETED')=>{
  const result=recordResult(life,id,day,type,goal.id,status);
  if(status==='COMPLETED')completeReceiptGoals(life,id,result.eventId,result.at);
  return result;
 };
 complete('unrelated',9,'farm.tend');
 complete('failed',9,'service.cook-rice','FAILED');
 assert.equal(goal.status,'active');
 assert.equal(life.events.filter(e=>e.type==='goal.progress').length,0);
 complete('day-one',9,'service.cook-rice');
 complete('same-day',9,'service.cook-rice');
 assert.equal(goal.status,'active');
 assert.equal(practiceGoalFor(life,'service.cook-rice',Date.parse(stamp(9))),undefined);
 assert.equal(practiceGoalFor(life,'service.cook-rice',Date.parse(stamp(10)))?.id,goal.id);
 const completion=complete('day-two',10,'service.cook-rice');
 assert.equal(goal.status,'completed');
 const habit=life.selfModel.habits.find(h=>h.label===goal.title);
 assert.ok(habit?.valid&&habit.sourceIds.includes(completion.eventId));
 life.invalidSources[completion.eventId]='回执撤回';
 invalidateDependents(life);
 assert.equal(habit.valid,false);
 assert.equal(goal.status,'abandoned');
});
