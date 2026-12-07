import test from 'node:test';
import assert from 'node:assert/strict';
import {createInitialState} from '../dist/kernel/index.js';
import {recallDocuments,lexicalRecall,memoryGraph} from '../dist/host/memory-associations.js';
import {CanonicalMemoryRetrieval} from '../dist/host/memory-retrieval.js';
import {promptData} from '../dist/host/prompt-data.js';

const at='2026-11-14T05:00:00.000Z';
const event=(id,type,text,extra={})=>({eventId:id,petId:'main',type,source:'desktop',actorId:'dad',occurredAt:at,receivedAt:at,evidenceLevel:'observed',payload:{text},...extra});
test('原始私聊可按话题回忆，未完成、群聊和失效来源不进入结果',()=>{
 const s=createInitialState('main',at);
 s.events.push(event('chat-user:a','conversation.user','我昨天喝了茉莉花茶'),event('chat-assistant:a','conversation.assistant','本鱼想尝尝', {causationId:'chat-user:a'}),event('chat-user:pending','conversation.user','还没回复的茉莉花茶'),event('group','conversation.user','群友喜欢茉莉花茶',{source:'qq-group',actorId:'qq-member:42'}));
 let docs=recallDocuments(s),found=lexicalRecall(docs,'茉莉花茶',8);assert.equal(found.length,1);assert.match(found[0].content,/爸爸：我昨天喝了茉莉花茶/);assert.match(found[0].content,/大肥鱼：本鱼想尝尝/);
 s.invalidSources['chat-user:a']='删除';docs=recallDocuments(s);assert.equal(lexicalRecall(docs,'茉莉花茶').length,0);assert.equal(memoryGraph(s,'茉莉花茶').nodes.length,0);
});
test('记忆和原文共享来源可显示关系，修正后旧内容失效',()=>{
 const s=createInitialState('main',at);s.events.push(event('user','conversation.user','爸爸喜欢茉莉花茶'));
 s.memories.push({id:'old',kind:'semantic',content:'爸爸喜欢茉莉花茶',sourceIds:['user'],evidenceLevel:'reported',valid:true,createdAt:at});
 let graph=memoryGraph(s,'茉莉花茶');assert.equal(graph.nodes.length,2);assert.equal(graph.edges[0].kind,'source');
 s.memories[0].valid=false;s.invalidSources.old='纠正';graph=memoryGraph(s,'茉莉花茶');assert.equal(graph.nodes.length,1);
});
test('群聊按群友身份和群渠道保留，不与私聊混为一人',()=>{
 const s=createInitialState('main',at);s.events.push(event('group-user','conversation.user','群友喜欢乌龙茶',{source:'qq-group',actorId:'qq-member:42',payload:{text:'群友喜欢乌龙茶',groupId:'g1'}}));
 const doc=recallDocuments(s).find(d=>d.id==='conversation:group-user');assert.match(doc.content,/群友-.*42/);assert.equal(doc.channel,'qq-group:g1');
});
test('压缩排序结果时优先保留排名靠前的内容',()=>{
 const items=Array.from({length:8},(_,i)=>({id:'item'+i,text:'内容'.repeat(100)}));
 const output=JSON.parse(promptData(items,400,{arrayOrder:'first'}));assert.equal(output[0].id,'item0');assert.ok(output.length<items.length);
});

test('昵称反复出现时，亲口取名和自己发布的说说仍排在转述前',async()=>{
 const state=createInitialState('main',at);
 state.events.push(
  event('chat-user:name','conversation.user','现在告诉我'),
  event('chat-assistant:name','conversation.assistant','那本鱼就叫“饭团”吧——既有白饭，又圆滚滚一团。',{causationId:'chat-user:name'}),
  event('moment:name','self.moment','本鱼给自己取名叫饭团，因为本鱼又白又软又圆。',{source:'model',payload:{text:'本鱼给自己取名叫饭团，因为本鱼又白又软又圆。',context:'和爸爸聊了一会儿',sourceIds:['chat-assistant:name']}}),
  event('chat-user:quote','conversation.user','关于你这条说说「本鱼给自己取名叫饭团，因为本鱼又白又软又圆。」，\n还有这个哈哈'),
  event('chat-assistant:quote','conversation.assistant','又提这个',{causationId:'chat-user:quote'}));
 for(let i=0;i<35;i++)state.events.push(event('mention:'+i,'conversation.user','大肥肥肥鱼饭团饭团 哦鲸鲸！'));
 const distractor=recallDocuments(state).find(d=>d.id==='conversation:mention:0');
 const query='大肥肥肥鱼饭团饭团 哦鲸鲸！！！';
 const lexical=new CanonicalMemoryRetrieval({});
 const hybrid=new CanonicalMemoryRetrieval({},undefined,{score:async(_query,docs)=>docs.map(()=>0)},undefined,{candidates:async()=>[distractor]});
 for(const recall of [lexical,hybrid]){
  const hits=await recall.searchSnapshot(state,query,8);
  assert.deepEqual(hits.slice(0,2).map(m=>m.id),['self-naming:chat-assistant:name','moment:name']);
  assert.deepEqual(hits[1].sourceIds,['moment:name','chat-assistant:name']);
 }
 const quote=recallDocuments(state).find(d=>d.id==='conversation:chat-user:quote');
 assert.match(quote.content,/爸爸：（回应说说）还有这个哈哈/);
 assert.doesNotMatch(quote.content,/本鱼给自己取名/);
 assert.equal((await lexical.searchSnapshot(state,'又白又软又圆',8))[0].id,'moment:name');
 state.invalidSources['chat-assistant:name']='删除';
 assert.ok((await lexical.searchSnapshot(state,query,8)).every(m=>m.id!=='moment:name'&&!m.id.startsWith('self-naming:')));
});
