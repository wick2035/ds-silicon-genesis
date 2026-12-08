import test from 'node:test';
import assert from 'node:assert/strict';
import {createInitialState,workspace} from '../dist/kernel/index.js';
import {createCognitiveModel} from '../dist/host/cognitive-model.js';
import {buildCognitiveContext,COGNITIVE_INPUT_LIMIT} from '../dist/host/cognitive-context.js';
import {MOMENT_WRITING_RULE} from '../dist/host/moment-publishing.js';

test('growing relationship evidence and group history cannot block autonomous moments',async()=>{
  const at='2026-11-20T03:00:00.000Z',snapshot=workspace(createInitialState('main',at));
  const sourceIds=Array.from({length:4000},(_,i)=>'conversation:'+String(i).padStart(40,'0'));
  snapshot.relationships=[{personId:'dad',familiarity:95,trust:80,sourceIds,openCommitments:2,outstandingWages:12}];
  snapshot.legacyContext={personaDescription:'大肥鱼',traits:{},interests:[],skills:[],strategies:[],attempts:[],
    companion:{time:{now:at},food:{balance:3,inventory:[{id:'bowl',status:'available'}]},
      groupActivity:Array.from({length:12},(_,i)=>({id:'group:'+i,actorId:'qq-member:friend',text:'群友分享的经历'.repeat(100)})),
      money:{recentChanges:Array.from({length:6},(_,i)=>({id:'money:'+i,detail:{text:'历史账目'.repeat(200)}}))}}};
  const moment={text:'今天浇完水，突然觉得等水稻长大也挺有意思。',sourceId:'farm'};
  snapshot.recentEvents=[{eventId:'hit',type:'body.observed',occurredAt:at,evidenceLevel:'observed',payload:{event:'collision'},momentSource:true,momentContext:'撞到屏幕左边'},
    {eventId:'farm',type:'farm.tended',occurredAt:at,evidenceLevel:'observed',payload:'给水稻浇水',momentSource:true},
    ...Array.from({length:18},(_,i)=>({eventId:'chat:'+i,type:'conversation.user',occurredAt:at,evidenceLevel:'reported',payload:'聊天内容'.repeat(180),
      speakers:[{id:'speaker:'+i,actorId:'qq-member:friend',text:'朋友说的话'.repeat(180)}]}))];
  snapshot.relevantMemories=Array.from({length:12},(_,i)=>({id:'memory:'+i,kind:'episodic',content:'旧记忆'.repeat(900),sourceIds:['farm'],valid:true,evidenceLevel:'observed',createdAt:at}));
  snapshot.emotions.sadness=75;
  snapshot.momentFeelings=[{eventId:'feeling',at,text:'刚才还想躲一会儿',feeling:'委屈'},
    {eventId:'hit-reply',sourceId:'hit',at,text:'',feeling:'尾巴有点疼。'}];
  const before=structuredClone(snapshot);
  let request;
  const model=createCognitiveModel({async *stream(input){request=input;yield {type:'text',text:JSON.stringify({action:null,goals:[],plan:[],interests:[],selfModel:[],moment})};}},()=>({provider:'test',model:'test'}));
  const result=await model.generate(snapshot,new AbortController().signal,{observation:[],recall:[],appraisal:[],motivations:[],rankedGoals:[]});
  assert.ok(request.messages[0].content.length<=30000);
  const sent=JSON.parse(request.messages[0].content).当前;
  assert.deepEqual(sent.relationships[0],{...snapshot.relationships[0],sourceIds:sourceIds.slice(-2)});
  assert.deepEqual(sent.legacyContext.companion.food,snapshot.legacyContext.companion.food);
  assert.deepEqual(sent.constraints,snapshot.constraints);
  assert.deepEqual(sent.emotions,snapshot.emotions);
  assert.deepEqual(sent.momentFeelings,snapshot.momentFeelings);
  assert.ok(request.system.includes(MOMENT_WRITING_RULE));
  assert.ok(sent.recentEvents.some(e=>e.eventId==='chat:17'));
  assert.ok(sent.recentEvents.some(e=>e.eventId==='farm'&&e.momentSource));
  assert.ok(sent.recentEvents.some(e=>e.eventId==='hit'&&e.momentSource&&e.momentContext==='撞到屏幕左边'));
  assert.match(request.system,/本轮有可分享的新经历/);
  assert.deepEqual(result.moment,moment);
  assert.deepEqual(snapshot,before);
});

test('large environment history cannot crowd the current cold, last exchange and permissions out of cognition',()=>{
  const at='2026-12-08T09:16:35.000Z',snapshot=workspace(createInitialState('main',at));
  const event=(eventId,type,source,payload)=>({eventId,type,source,payload,petId:'main',occurredAt:at,receivedAt:at,evidenceLevel:'observed'});
  const cold=event('body-health:22','body.health','body',{kind:'cold-discomfort',description:'冷痛妨碍活动'});
  const last=event('sample:last','conversation.user','desktop',{text:'我走了，你想暖和再叫我。'});
  const reply=event('sample:reply','conversation.assistant','desktop',{text:'我自己扛。'});
  const images=Array.from({length:10},(_,i)=>event('attachment:'+String(i).padStart(64,'0'),'attachment.shared','desktop',{attachmentId:'image:'+i}));
  snapshot.sourceEvents=[...images,cold,last,reply];snapshot.recentEvents=[cold,last,reply];
  snapshot.body.health={cold:{discomfort:100,interferesWithActivity:true,sourceId:cold.eventId},status:'critical'};
  snapshot.constraints.capabilities=[{name:'self.express',enabled:true}];
  snapshot.environment={inventory:Array.from({length:30},(_,i)=>({id:'item:'+i,status:'available',name:'历史库存'.repeat(260)})),
    images:images.map(x=>({attachmentId:x.payload.attachmentId,sourceId:x.eventId})),
    space:{mode:'outside'},capabilities:snapshot.constraints.capabilities,recentResults:[]};
  const original=structuredClone(snapshot);
  const result=buildCognitiveContext(snapshot,{observation:[],recall:[],rankedGoals:[],appraisal:['warmth_needed'],motivations:['warmth_needed']},{});
  assert.ok(result.input.length<=COGNITIVE_INPUT_LIMIT);
  assert.equal(result.snapshot.body.health.cold.sourceId,cold.eventId);
  assert.ok([cold,last,reply].every(item=>result.snapshot.recentEvents.some(e=>e.eventId===item.eventId)));
  assert.ok(result.snapshot.environment.images.every(item=>JSON.parse(result.input).来源[item.sourceId]));
  assert.deepEqual(result.snapshot.constraints,snapshot.constraints);
  assert.deepEqual(snapshot,original);
});
