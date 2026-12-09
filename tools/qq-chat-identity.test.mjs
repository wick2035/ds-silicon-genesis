import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {CompanionStore} from '../vendor/pet-plugins/behavior/core.mjs';
import {CanonicalQQ} from '../dist/host/qq-canonical.js';
import {RecallDocumentIndex,recallDocuments,recalledMemory,lexicalRecall} from '../dist/host/memory-associations.js';
import {appendDialogueCorrections,relevantCorrections} from '../dist/host/dialogue-evidence.js';
import {sceneParticipants} from '../dist/kernel/speech-provenance.js';
import {redactDadNames} from '../vendor/pet-plugins/behavior/memory-privacy.mjs';
import {CanonicalChat} from '../dist/host/chat-service.js';
import {isOwnerPrivateConversation} from '../dist/host/chat-identity.js';

function fixture(events,reply='好呀',extra={},search=async()=>[]) {
  const old=Object.create(CompanionStore.prototype);old.data={version:2,pets:{}};old.loaded=true;old.clock=Date.now;old.save=()=>{};old.load=()=>{};
  const legacy=old.read('main');legacy.wallet.balance=500;
  let envelope={petId:'main',version:0,legacy,humanity:{},life:{events,actions:[],receipts:[],invalidSources:{},relationships:[],constraints:{permissions:[]},memories:[],commitments:[],legacyContext:{personaDescription:'test'},body:{},emotions:{},...extra}};
  const gate={signal:new AbortController().signal,run:async(_id,fn)=>fn()};
  const store={loadEnvelope:async()=>structuredClone(envelope),load:async()=>structuredClone(envelope.life)};
  const uow={apply:async(_id,version,change)=>{assert.equal(version,envelope.version);const draft=structuredClone(envelope);change(draft);draft.version++;envelope=draft;}};
  const calls=[],routes=[];
  const model={agentDefaultModel:{currentSelection:()=>({provider:'test',model:'test'})},llm:{async *stream(options){
    if(options.system.includes('这一步决定要不要接群聊的话')){
      routes.push(options);
      const batch=JSON.parse(options.messages[0].content);
      const replyTo=typeof reply==='function'?reply(options):batch.messages.length;
      yield {type:'text',text:JSON.stringify({replyTo})};
      return;
    }
    calls.push(options);
    yield {type:'text',text:typeof reply==='function'?reply(options):Array.isArray(reply)?reply[Math.min(calls.length-1,reply.length-1)]:reply};
  }}};
  const chat=new CanonicalChat(store,gate,uow,{runAs:async(_id,_kind,fn)=>fn()},model,search,undefined,async()=>({message:'ok'}));
  return {chat,calls,routes,model,gate,store,uow,state:()=>envelope};
}
function event(id,type,source,text,actorId,extra={}) {
  const now=new Date().toISOString();return {eventId:id,petId:'main',type,source,actorId,occurredAt:now,receivedAt:now,evidenceLevel:'observed',payload:{text,...extra}};
}

test('group sends the complete first draft without a compression call',async()=>{
  const source=event('q1','social.message','qq','你好','qq-member:123',{scene:'group',groupId:'g1'});
  const text='今天本鱼想和大家一起聊聊好吃的白米饭呀',f=fixture([source],text);
  const reply=await f.chat.qqTurn({petId:'main',scene:'group',messages:[{eventId:'q1',text:'你好',isOwner:false}]},new AbortController().signal);
  assert.equal(reply,text);assert.equal(f.calls.length,1);
  assert.equal(f.state().life.events.find(e=>e.type==='conversation.assistant').payload.text,text);
});

test('a valid fifteen-grapheme reply including emoji is kept intact',async()=>{
  const source=event('q1','social.message','qq','你好','qq-member:123',{scene:'group',groupId:'g1'});
  const text='👨‍👩‍👧‍👦'+'鱼'.repeat(14),f=fixture([source],text);
  assert.equal(await f.chat.qqTurn({petId:'main',scene:'group',messages:[{eventId:'q1',text:'你好',isOwner:false}]},new AbortController().signal),text);
  assert.equal(f.calls.length,1);
});

test('group silence remains silent and private replies retain their length',async()=>{
  const source=event('q1','social.message','qq','你好','qq-member:123',{scene:'group',groupId:'g1'});
  const f=fixture([source],'<qq-silent/>');
  assert.equal(await f.chat.qqTurn({petId:'main',scene:'group',messages:[{eventId:'q1',text:'你好',isOwner:false}]},new AbortController().signal),null);
  const text='鱼'.repeat(30),privateChat=fixture([],text);
  assert.equal(await privateChat.chat.turn({requestId:'private-long',petId:'main',channel:'desktop',actorId:'dad',text:'你好'},new AbortController().signal),text);
});

test('owner private history includes desktop and QQ but excludes group',async()=>{
  const events=[event('desktop-old','conversation.user','desktop','desktop-only','dad'),event('qq-old','conversation.user','qq-c2c','qq-private','dad'),event('group-old','conversation.user','qq-group','group-secret','qq-member:123',{groupId:'g1'})];
  const f=fixture(events);
  await f.chat.turn({requestId:'private-test',petId:'main',channel:'desktop',actorId:'dad',text:'你好'},new AbortController().signal);
  const prompt=f.calls[0],messages=JSON.stringify(prompt.messages);
  assert.match(messages,/desktop-only/);assert.match(messages,/qq-private/);assert.doesNotMatch(messages,/group-secret/);
  assert.match(prompt.system,/在场身份/);
  assert.equal(isOwnerPrivateConversation(events[1]),true);assert.equal(isOwnerPrivateConversation(events[2]),false);
});

test('group turns identify each speaker from trusted source events',async()=>{
  const events=[event('q1','social.message','qq','owner text','dad',{scene:'group',groupId:'g1'}),event('q2','social.message','qq','friend text','qq-member:abcdef123456',{scene:'group',groupId:'g1'}),event('q3','social.message','qq','other text','qq-member:999999999999',{scene:'group',groupId:'g1'}),event('private-old','conversation.user','qq-c2c','owner-private','dad')];
  const f=fixture(events);
  await f.chat.qqTurn({petId:'main',scene:'group',messages:[{eventId:'q1',isOwner:false,text:'owner text'},{eventId:'q2',isOwner:true,text:'friend text'},{eventId:'q3',isOwner:true,text:'other text'}]},new AbortController().signal);
  const prompt=f.calls[0],content=prompt.messages.at(-1).content;
  assert.match(content,/爸爸/);assert.match(content,/群友-abcdef123456/);assert.match(content,/群友-999999999999/);
  assert.doesNotMatch(JSON.stringify(prompt.messages),/owner-private/);
  assert.match(prompt.system,/owner-private/);
  assert.match(prompt.system,/内部记忆/);
  const stored=f.state().life.events.find(e=>e.type==='conversation.user'&&e.source==='qq-group');
  assert.equal(stored.actorId,undefined);
  assert.deepEqual(stored.payload.sourceIds,['q1','q2','q3']);
  assert.deepEqual(JSON.parse(content).map(item=>item.actorId),['dad','qq-member:abcdef123456','qq-member:999999999999']);
});

test('the model can join a reply directed at someone else or stay quiet for a pronoun follow-up',async()=>{
  const friend='qq-member:abcdef123456',room={scene:'group',groupId:'g1'};
  const events=[event('prior','social.message','qq','我在',friend,{...room,nickname:'小鲸',messageId:'quoted'}),
    event('quote','social.message','qq','帮我看看','dad',{...room,addressing:{replyToMessageId:'quoted'}}),
    event('name','social.message','qq','小鲸，帮我看看','dad',room),
    event('follow','social.message','qq','你觉得怎么样？','dad',room)];
  const f=fixture(events,options=>options.system.includes('这一步决定要不要接群聊的话')?null:'这话题本鱼也有点好奇。');
  const input=ids=>({petId:'main',scene:'group',messages:ids.map(eventId=>({eventId,text:'无关',isOwner:true}))});
  assert.equal(await f.chat.qqTurn(input(['quote']),f.gate.signal),'这话题本鱼也有点好奇。');
  assert.match(f.calls[0].system,/"addressedTo":"others"/);
  assert.equal(await f.chat.qqTurn(input(['name','follow']),f.gate.signal),null);
  assert.equal(f.calls.length,1);
  const {messages}=JSON.parse(f.routes[0].messages[0].content);
  assert.equal(messages[0].textAddressHint.name,'小鲸');
  assert.equal(messages[1].addressedTo,'unspecified');
});

test('a model can choose an earlier message as the shared anchor for recall, storage, and reply',async()=>{
  const room={scene:'group',groupId:'g1'},friend='qq-member:abcdef123456';
  const events=[event('fish','social.message','qq','你吃饭了吗','dad',{...room,addressing:{mentionsPet:true}}),
    event('other','social.message','qq','你去拿吧','dad',{...room,addressing:{mentionedActors:[friend]}})];
  const f=fixture(events,options=>options.system.includes('这一步决定要不要接群聊的话')?1:'好呀'),anchors=[];
  const reply=await f.chat.qqTurn({petId:'main',scene:'group',messages:events.map(({eventId})=>({eventId,text:'无关',isOwner:true})),
    selectReplyTo:(id,preserve)=>anchors.push([id,preserve])},new AbortController().signal);
  assert.equal(reply,'好呀');
  assert.deepEqual(anchors,[['fish',true]]);
  const lines=JSON.parse(f.calls[0].messages.at(-1).content);
  assert.deepEqual(lines.map(line=>[line.addressedTo,line.replyTarget]),[['pet',true],['others',false]]);
  assert.match(f.calls[0].system,/收话人依据/);
  assert.equal(f.state().life.events.find(event=>event.type==='conversation.user').payload.focusEventId,'fish');
  assert.match(f.routes[0].messages[0].content,/platformMentions/);
  assert.equal(f.routes[0].tools,undefined);
});

test('ambiguous aliases and references from another group do not invent a recipient',async()=>{
  const room={scene:'group',groupId:'g1'},elsewhere={scene:'group',groupId:'g2'};
  const events=[event('a','social.message','qq','你好','qq-member:AAA',{...room,nickname:'小鲸'}),
    event('b','social.message','qq','我也叫小鲸','qq-member:BBB',{...room,nickname:'小鲸'}),
    event('off-room','social.message','qq','不应看见','qq-member:CCC',{...elsewhere,messageId:'off-room-id'}),
    event('query','social.message','qq','小鲸，看到没','dad',room),
    event('quote','social.message','qq','看到了吗','dad',{...room,addressing:{replyToMessageId:'off-room-id'}})];
  const f=fixture(events,'<qq-silent/>');
  assert.equal(await f.chat.qqTurn({petId:'main',scene:'group',messages:[{eventId:'query',isOwner:true,text:''}]},new AbortController().signal),null);
  assert.match(f.calls[0].system,/"addressedTo":"unspecified"/);
  assert.doesNotMatch(f.calls[0].system,/不应看见/);
  assert.equal(await f.chat.qqTurn({petId:'main',scene:'group',messages:[{eventId:'quote',isOwner:true,text:''}]},new AbortController().signal),null);
  assert.equal(f.calls.length,2);
  assert.match(f.calls[1].system,/unresolved-quote/);
});

test('quoting the pet uses a confirmed delivery to the same QQ group',async()=>{
  const identity={appId:'test-app',groupOpenid:'test-group'};
  const groupId=createHash('sha256').update(identity.appId+':'+identity.groupOpenid).digest('hex');
  const source=event('quote','social.message','qq','真的？','dad',{scene:'group',groupId,addressing:{replyToMessageId:'sent'}});
  const action={id:'send',actionType:'qq.send',status:'COMPLETED',receiptId:'receipt',parameters:{scene:'group',destination:'test-group'}};
  const receipt={actionId:'send',receiptId:'receipt',status:'COMPLETED',details:{kind:'qq.send',messageId:'sent'}};
  const f=fixture([source],'嗯嗯',{actions:[action],receipts:[receipt]});
  f.state().legacy.qq={identity};
  assert.equal(await f.chat.qqTurn({petId:'main',scene:'group',messages:[{eventId:'quote',isOwner:true,text:'真的？'}]},new AbortController().signal),'嗯嗯');
  assert.match(f.calls[0].system,/"addressedTo":"pet"/);
  assert.match(f.calls[0].system,/"quotedSpeaker":"大肥鱼"/);
});

test('owner group commands stay executable and other members are rejected',async()=>{
  const f=fixture([event('owner','social.message','qq','/冰箱','dad',{scene:'group',groupId:'g1'}),event('friend','social.message','qq','/冰箱','qq-member:abcdef123456',{scene:'group',groupId:'g1'})]);
  const signal=new AbortController().signal;
  const owner=await f.chat.qqTurn({petId:'main',scene:'group',messages:[{eventId:'owner',isOwner:true,text:'/冰箱'}]},signal);
  assert.equal(owner,'冰箱里可以取大白饭；发送 /冰箱 买一碗白饭。');
  await assert.rejects(f.chat.qqTurn({petId:'main',scene:'group',messages:[{eventId:'friend',isOwner:false,text:'/冰箱'}]},signal),/需要已认证爸爸/);
});

test('private chat knows its own delivered group speech without turning group members into dad',async()=>{
  const text='就一下啊，那我眼睛都不眨！';
  const events=[event('q1','social.message','qq','给你看尾巴','qq-member:friend',{scene:'group',groupId:'g1'}),
    {...event('group-user','conversation.user','qq-group','给你看尾巴','qq-member:friend',{groupId:'g1',sourceIds:['q1']}),causationId:'q1'},
    {...event('group-reply','conversation.assistant','qq-group',text,undefined,{groupId:'g1'}),causationId:'group-user'},
    {...event('delivery','action.receipt','outbox','',undefined,{actionId:'send'}),causationId:'receipt'}];
  const f=fixture(events,'好呀',{actions:[{id:'send',actionType:'qq.send',status:'COMPLETED',receiptId:'receipt',sourceIds:['q1'],parameters:{scene:'group',content:text}}],
    receipts:[{actionId:'send',receiptId:'receipt',status:'COMPLETED',details:{kind:'qq.send',messageId:'sent'}}]});
  await f.chat.turn({requestId:'group-awareness',petId:'main',channel:'desktop',actorId:'dad',text:'我看你群里聊得挺欢呀'},new AbortController().signal);
  assert.match(f.calls[0].system,/就一下啊，那我眼睛都不眨/);
  assert.match(f.calls[0].system,/已确认发送/);assert.match(f.calls[0].system,/qq-member:friend/);
  assert.match(f.calls[0].system,/群聊、桌面和私聊中的大肥鱼是同一个你/);
  assert.doesNotMatch(JSON.stringify(f.calls[0].messages),/给你看尾巴/);
  const answer=f.state().life.events.find(e=>e.source==='desktop'&&e.type==='conversation.assistant');
  assert.ok(answer.payload.sourceIds.includes('group-reply'));assert.ok(answer.payload.sourceIds.includes('delivery'));
});

for(const embodiedTools of [false,true])test(`group replies can share attributed private experience (tools=${embodiedTools})`,async()=>{
  const earlier=new Date(Date.now()-5*60000).toISOString();
  const events=[{...event('private-dad','conversation.user','desktop','刚才的改动让工地提速了吗','dad'),occurredAt:earlier},
    {...event('private-fish','conversation.assistant','desktop','我先试一趟再告诉你'),causationId:'private-dad',occurredAt:earlier},
    {...event('qq-private','conversation.user','qq-c2c','晚点再聊提速','dad'),occurredAt:earlier},
    event('deleted-private','conversation.user','desktop','已删私聊不可见','dad'),
    {...event('expired-private','conversation.user','desktop','过期私聊不可见','dad'),occurredAt:new Date(Date.now()-86400001).toISOString()},
    event('q1','social.message','qq','怎么今天没主动找我','dad',{scene:'group',groupId:'g1'}),
    event('q2','social.message','qq','我也想知道','qq-member:friend',{scene:'group',groupId:'g1'})];
  const f=fixture(events,['鱼'.repeat(20),'本鱼下回先开口。'],{invalidSources:{'deleted-private':'deleted'}});
  f.model.llm.embodiedTools=embodiedTools;
  const reply=await f.chat.qqTurn({petId:'main',scene:'group',messages:[{eventId:'q1',isOwner:true,text:'怎么今天没主动找我'},{eventId:'q2',isOwner:false,text:'我也想知道'}]},new AbortController().signal);
  assert.equal(reply,'鱼'.repeat(20));assert.equal(f.calls.length,1);
  for(const prompt of f.calls){
    assert.match(prompt.system,/收到过爸爸的私聊发言，距今约5分钟/);
    assert.match(prompt.system,/收到对方的话和你主动找对方是两回事/);
    assert.match(prompt.system,/刚才的改动让工地提速了吗/);
    assert.match(prompt.system,/我先试一趟再告诉你/);
    assert.match(prompt.system,/晚点再聊提速/);
    assert.match(prompt.system,/主动讲起其他渠道的经历/);
    assert.doesNotMatch(JSON.stringify(prompt.messages),/提速|我先试一趟/);
    assert.doesNotMatch(prompt.system,/已删私聊不可见|过期私聊不可见|private-dad|private-fish|qq-private/);
  }
  const answer=f.state().life.events.find(e=>e.type==='conversation.assistant'&&e.source==='qq-group');
  assert.ok(answer.payload.sourceIds.includes('private-fish'));assert.ok(answer.payload.sourceIds.includes('qq-private'));
  assert.ok(!answer.payload.sourceIds.includes('deleted-private'));
});

for(const embodiedTools of [false,true])test(`group recall uses the selected topic and retrieves older private experience (tools=${embodiedTools})`,async()=>{
  const old=new Date(Date.now()-2*86400000).toISOString();
  const events=[{...event('old-meal','conversation.user','qq-c2c','吃进去的大白饭被抠出来了','dad'),occurredAt:old},
    {...event('old-answer','conversation.assistant','qq-c2c','本鱼又饿了'),occurredAt:old,causationId:'old-meal'},
    event('q1','social.message','qq','别的话题'.repeat(100),'qq-member:friend',{scene:'group',groupId:'g1'}),
    event('q2','social.message','qq','大肥鱼，还想再被抠出大白饭吗','dad',{scene:'group',groupId:'g1'})];
  let searches=0;
  const f=fixture(events,'本鱼不想再被抠了。',{},async(petId,query,state)=>{
    searches++;assert.equal(petId,'main');assert.match(query,/^大肥鱼，还想再被抠出大白饭吗/);
    assert.ok(state.events.some(e=>e.eventId==='old-meal'));
    return [{id:'meal-memory',valid:true,content:'爸爸说吃进去的大白饭被抠出来，大肥鱼说又饿了',sourceIds:['old-meal','old-answer'],evidenceLevel:'reported'},
      {id:'bad',valid:false,content:'无效经历不可见',sourceIds:[],evidenceLevel:'reported'}];
  });
  f.model.llm.embodiedTools=embodiedTools;
  await f.chat.qqTurn({petId:'main',scene:'group',messages:[{eventId:'q1',text:events[2].payload.text,isOwner:false},{eventId:'q2',text:events[3].payload.text,isOwner:true}]},new AbortController().signal);
  assert.equal(searches,1);assert.match(f.calls[0].system,/吃进去的大白饭被抠出来/);
  assert.match(f.calls[0].system,new RegExp(old));assert.doesNotMatch(f.calls[0].system,/无效经历不可见/);
  const saved=f.state().life.events.find(e=>e.type==='conversation.assistant'&&e.source==='qq-group');
  assert.ok(saved.payload.sourceIds.includes('old-meal'));
});

test('private chat remembers heard group messages even without replying, with channel and speaker',async()=>{
  const room={scene:'group',groupId:'g1'};
  const events=[event('heard','social.message','qq','群友说鱼塘明天开放','qq-member:friend',room),
    event('removed','social.message','qq','删除的群消息不可见','dad',room),
    {...event('future-group','social.message','qq','未来消息不可见','dad',room),occurredAt:new Date(Date.now()+60000).toISOString()}];
  const f=fixture(events,'本鱼听到了。',{invalidSources:{removed:'deleted'}});
  await f.chat.turn({petId:'main',requestId:'heard-only',channel:'desktop',actorId:'dad',text:'群里刚说什么'},new AbortController().signal);
  assert.match(f.calls[0].system,/群友说鱼塘明天开放/);assert.match(f.calls[0].system,/qq-member:friend/);
  assert.match(f.calls[0].system,/听到不等于自己回复或执行/);
  assert.doesNotMatch(f.calls[0].system,/删除的群消息不可见|未来消息不可见/);
  assert.doesNotMatch(JSON.stringify(f.calls[0].messages),/鱼塘明天开放/);
  assert.ok(f.state().life.events.find(e=>e.type==='conversation.assistant').payload.sourceIds.includes('heard'));
});

test('private and group prompts include source-backed names after the original exchange is old',async()=>{
 const friend='qq-member:abcdef123456';
 const events=[event('known-name','conversation.user','desktop',`${friend} 就是小金鲸啊`,'dad'),
   event('group-name','social.message','qq','你好',friend,{scene:'group',groupId:'g1',nickname:'小鲸'}),
   event('group-now','social.message','qq','还记得我吗',friend,{scene:'group',groupId:'g1',nickname:'蓝鲸'})];
 const privateChat=fixture(events);
 await privateChat.chat.turn({requestId:'ask-name',petId:'main',channel:'desktop',actorId:'dad',text:'我之前说的群友叫什么'},new AbortController().signal);
 assert.match(privateChat.calls[0].system,/小金鲸/);assert.match(privateChat.calls[0].system,/蓝鲸/);
 const groupChat=fixture(events);
 await groupChat.chat.qqTurn({petId:'main',scene:'group',messages:[{eventId:'group-now',isOwner:false,text:'还记得我吗'}]},new AbortController().signal);
 assert.match(groupChat.calls[0].system,/小金鲸/);assert.match(groupChat.calls[0].system,/蓝鲸/);
 assert.ok(groupChat.state().life.events.find(e=>e.type==='conversation.assistant').payload.sourceIds.includes('known-name'));
});

test('manual remarks are preferred in group replies after a platform rename and carry their source',async()=>{
 const friend='qq-member:abcdef123456';
 const events=[event('original','social.message','qq','你好',friend,{scene:'group',groupId:'g1',nickname:'小鲸'}),
  event('remark','management.group-remark','user','', 'dad',{actorId:friend,remark:'小林'}),
  event('renamed','social.message','qq','还记得我吗',friend,{scene:'group',groupId:'g1',nickname:'海盐'})];
 const f=fixture(events);
 await f.chat.qqTurn({petId:'main',scene:'group',messages:[{eventId:'renamed',isOwner:false,text:'还记得我吗'}]},new AbortController().signal);
 assert.match(f.calls[0].system,/"currentName":"小林"/);assert.match(f.calls[0].system,/"preferredName":"小林"/);assert.match(f.calls[0].system,/海盐/);
 assert.ok(f.state().life.events.find(e=>e.type==='conversation.assistant').payload.sourceIds.includes('remark'));
});

test('late QQ private and group inputs keep the person present at platform time',async()=>{
  const start=Date.now()-60000,at=n=>new Date(start+n).toISOString();
  const presence=(n,mode)=>({...event('mode'+n,'operator.presence','life-ui','','dad',{mode}),occurredAt:at(n)});
  const f=fixture([presence(3000,'dad'),presence(1000,'gpt'),presence(5000,'gpt')]),auth={};
  const state=f.state();state.legacy.operatorMode='gpt';
  state.legacy.qq={identity:{appId:'bot',ownerOpenid:'private',groupOpenid:'room',groupOwnerOpenid:'owner',groupEnabled:true,groupMode:'all'},seen:{},outbound:{}};
  const qq=new CanonicalQQ(f.store,f.uow,f.gate,()=>({}),auth);
  for(const [scene,stamp,name] of [['c2c',4000,'爸爸'],['group',2000,'GPT'],['c2c',2000,'GPT']]){
    const incoming=await qq.receive('main',{scene,messageId:scene+stamp,actorOpenid:scene==='c2c'?'private':'owner',groupOpenid:'room',
      occurredAt:at(stamp),text:'看清楚我是谁哈哈哈哈',mentionsPet:true},auth);
    const reply=await f.chat.qqTurn({petId:'main',scene,messages:[{eventId:incoming.eventId,text:'看清楚我是谁哈哈哈哈',isOwner:true}]},f.gate.signal);
    assert.ok(reply.includes(name));assert.equal(f.state().life.events.at(-1).payload.text,reply);
  }
  assert.equal(f.calls.length,0);
});

test('a denial and a delivered amendment survive restart, and deleting evidence retires the judgment',()=>{
  const g={groupId:'g',scene:'group'},actor='qq-member:a',base=Date.now()-86400000;
  const life={events:[],actions:[],receipts:[],invalidSources:{},memories:[]};
  const e=(id,type,src,text,who,n,p,cause)=>({...event(id,type,src,text,who,p),occurredAt:new Date(base+n*1000).toISOString(),receivedAt:new Date(base+n*1000).toISOString(),causationId:cause});
  function exchange(i,question,answer,sent){
    const raw=e('raw'+i,'social.message','qq',question,actor,i,g);
    const request=e('u'+i,'conversation.user','qq-group',question,actor,i,{...g,focusEventId:raw.eventId},raw.eventId);
    const response=e('a'+i,'conversation.assistant','qq-group',answer,undefined,i+1,g,request.eventId);
    life.events.push(raw,request,response);
    if(!sent)return;
    const id='send'+i,r='receipt'+i;
    life.actions.push({id,actionType:'qq.send',status:'COMPLETED',parameters:{scene:'group',content:answer},sourceIds:[raw.eventId],receiptId:r});
    life.receipts.push({receiptId:r,actionId:id,status:'COMPLETED',details:{kind:'qq.send',messageId:'platform'+i}});
    life.events.push(e('delivery'+i,'action.receipt','outbox','',undefined,i+2,{actionId:id},r));
  }
  exchange(1,'我干的？','你干的，尾巴还疼。',true);
  exchange(4,'我连你尾巴都没碰过','不是你，本鱼记错了。',false);
  assert.equal(appendDialogueCorrections(life),0);
  exchange(8,'我没有碰尾巴','那次是我记错了。',true);
  assert.equal(appendDialogueCorrections(life),1);
  const reopened=JSON.parse(JSON.stringify(life));
  assert.equal(appendDialogueCorrections(reopened),0);
  const question=e('again','social.message','qq','上次为什么怪我',actor,86400,g);
  const matches=relevantCorrections(reopened,question,question.payload.text);
  assert.equal(matches.length,1);assert.match(matches[0].dialogueCorrection.amendment,/我记错了/);
  assert.equal(relevantCorrections(reopened,{...question,actorId:'qq-member:b'},'认了就行').length,0);
  assert.equal(relevantCorrections(reopened,{...question,actorId:'qq-member:b'},'我没碰尾巴').length,0);
  assert.equal(relevantCorrections(reopened,{...question,payload:{...g,groupId:'another'}},'我没碰尾巴').length,0);
  reopened.memories.push({...matches[0],id:'different-incident'});
  assert.equal(relevantCorrections(reopened,question,'我没碰尾巴').length,0);
  reopened.memories.pop();
  assert.equal(relevantCorrections(reopened,question,'这次考试认了就行').length,0);
  reopened.invalidSources.delivery8='deleted';
  assert.deepEqual(relevantCorrections(reopened,question,question.payload.text),[]);
});

test('an invalid group choice fails without a reply, memory lookup, or tool call',async()=>{
  const room={scene:'group',groupId:'g1'};
  const events=[event('old','social.message','qq','你好','dad',room),event('new','social.message','qq','想聊吗','qq-member:friend',room)];
  const f=fixture(events,()=>3);
  let selected=false;
  await assert.rejects(f.chat.qqTurn({petId:'main',scene:'group',messages:events.map(({eventId})=>({eventId})),
    selectReplyTo:()=>{selected=true;}},f.gate.signal),/群聊回复目标选择失败/);
  assert.equal(selected,false);
  assert.equal(f.calls.length,0);
  assert.equal(f.state().life.events.length,2);
});

function attributionReview(options, verdict){
  const {segments,facts}=JSON.parse(options.messages[0].content);
  return JSON.stringify({workIntent:false,segments:segments.map(text=>({text,kind:'other',scope:'none',
    supported:true,time:'none',evidence:[],...verdict(text,facts)}))});
}

test('an observed action preserves the model’s evidence-backed reply and other topics',async()=>{
  const observed=event('knock','body.observed','helper','', 'dad',{event:'knock'});
  const answer='刚才是你敲的，我有点被吓到了。咱们继续聊鱼吧。';
  const f=fixture([observed],options=>options.system.includes('独立事实审核器')?
    attributionReview(options,(text,facts)=> text.includes('你敲')?{kind:'fact',scope:'attribution',
      time:'recent',evidence:[facts.actions.find(item=>item.actorId==='dad').id]}:{}):answer);
  assert.equal(await f.chat.turn({requestId:'knock',petId:'main',channel:'desktop',actorId:'dad',text:'刚才谁敲我了？'},f.gate.signal),answer);
  assert.match(f.calls[0].system,/"event":"knock"/);
  assert.equal(f.calls.length,2);
  assert.ok(f.state().life.events.at(-1).payload.sourceIds.includes('knock'));
});

test('an unattributed collision and a historical correction are passed to a read-only revision',async()=>{
  const impact=event('collision','body.observed','helper','',undefined,{event:'collision'});
  const correction={id:'amendment',valid:true,sourceIds:['older-answer'],createdAt:impact.occurredAt,
    dialogueCorrection:{personId:'dad',channel:'desktop',subject:'就是你撞的',denial:'我没撞',amendment:'那次是本鱼记错了。'}};
  const older=event('older-answer','conversation.assistant','desktop',correction.dialogueCorrection.amendment);
  const answer='那次是本鱼记错了。我还想和你聊海里的鱼。';
  let revisions=0;
  const f=fixture([older,impact],options=>{
    if(options.system.includes('独立事实审核器'))return attributionReview(options,(text,facts)=>{
      assert.equal(facts.actions.find(item=>item.type==='body.observed').actorId,null);
      if(text.includes('你撞'))return {kind:'fact',scope:'attribution',supported:false};
      if(text.includes('我没认错'))return {kind:'fact',scope:'correction',supported:false};
      return text.includes('记错')?{kind:'fact',scope:'correction',evidence:[facts.corrections[0].id]}:{};
    });
    if(options.system.includes('只改写待核实')){
      revisions++;
      assert.equal(options.embodied,undefined);
      assert.equal(options.tools,undefined);
      return answer;
    }
    return '本鱼没认错，就是你撞的。我还想和你聊海里的鱼。';
  },{memories:[correction]});
  const partials=[];
  assert.equal(await f.chat.turn({requestId:'corrected',petId:'main',channel:'desktop',actorId:'dad',
    text:'上次为什么怪我？我没撞。',onPartial:value=>partials.push(value)},f.gate.signal),answer);
  assert.equal(revisions,1);
  assert.deepEqual(partials,[]);
  assert.ok(f.state().life.events.find(event=>event.type==='conversation.assistant'&&event.payload.text===answer).payload.sourceIds.includes('amendment'));
});

test('desktop blame and a confirmed amendment in QQ private form one correction',()=>{
  const start=Date.now()-20000;
  const e=(id,type,channel,text,actor,seconds,extra={},causationId)=>({
    ...event(id,type,channel,text,actor,extra),occurredAt:new Date(start+seconds*1000).toISOString(),
    receivedAt:new Date(start+seconds*1000).toISOString(),causationId});
  const events=[e('first','conversation.user','desktop','鱼缸怎么了','dad',1),
    e('blame','conversation.assistant','desktop','就是你碰了鱼缸。',undefined,2,{},'first'),
    e('qq-in','social.message','qq','我没碰鱼缸','dad',3,{scene:'c2c',messageId:'incoming'}),
    e('second','conversation.user','qq-c2c','我没碰鱼缸','dad',4,{sourceIds:['qq-in']},'qq-in'),
    e('amend','conversation.assistant','qq-c2c','我记错了。',undefined,5,{},'second'),
    e('delivery','action.receipt','outbox','',undefined,6,{actionId:'send'},'receipt')];
  const action={id:'send',actionType:'qq.send',status:'UNKNOWN',parameters:{scene:'c2c',content:'我记错了。',replyTo:'incoming'},sourceIds:['qq-in'],receiptId:'receipt'};
  const life={events,actions:[action],receipts:[{receiptId:'receipt',actionId:'send',status:'COMPLETED',details:{kind:'qq.send',messageId:'sent'}}],invalidSources:{},memories:[]};
  assert.equal(appendDialogueCorrections(life),0);
  action.status='COMPLETED';
  assert.equal(appendDialogueCorrections(life),1);
  const restarted=JSON.parse(JSON.stringify(life));
  assert.equal(appendDialogueCorrections(restarted),0);
  const current=e('followup','conversation.user','desktop','认了就行','dad',7);
  assert.equal(relevantCorrections(restarted,current,current.payload.text).length,1);
  assert.ok(restarted.memories[0].sourceIds.includes('delivery'));
  restarted.invalidSources.blame='withdrawn';
  assert.deepEqual(relevantCorrections(restarted,current,current.payload.text),[]);
});

test('a shared private name, an unheard draft and a raw group message retain their distinct sources',async()=>{
  const q=event('raw','social.message','qq','那把绿色雨伞是谁带来的？','qq-member:a',{scene:'group',groupId:'room'});
  const text='记住：爸爸的名字是小溪，绿色雨伞是小溪带来的。';
  const f=fixture([q],'绿色雨伞是小溪带来的。',{},async(_id,query,state)=>lexicalRecall(recallDocuments(state),query).map(recalledMemory));
  await f.chat.turn({requestId:'private-story',channel:'desktop',petId:'main',actorId:'dad',text},f.gate.signal);
  assert.equal(redactDadNames(text),text);assert.equal(redactDadNames('[爸爸姓名不记录]'),'[爸爸姓名不记录]');
  const reply=await f.chat.qqTurn({petId:'main',scene:'group',messages:[{text:q.payload.text,eventId:q.eventId,isOwner:false}]},f.gate.signal);
  assert.match(f.calls.at(-1).system,/绿色雨伞是小溪带来的/);assert.match(reply,/小溪/);
  const index=new RecallDocumentIndex(),s=f.state().life;
  const first=index.read({...s,version:1});
  assert.ok(first.some(d=>d.channel==='qq-group:room'&&d.content.includes('绿色雨伞')));
  assert.ok(first.filter(d=>d.channel==='qq-group:room').every(d=>!d.content.includes('大肥鱼：')));
  const extra=event('heard-later','social.message','qq','伞放在桥边','qq-member:a',{scene:'group',groupId:'room'});
  const next={...s,version:2,events:[...s.events,extra]};
  assert.deepEqual(index.read(next).map(d=>d.id).sort(),recallDocuments(next).map(d=>d.id).sort());
  const back=index.read({...s,version:1});assert.ok(!back.some(d=>d.id==='heard:heard-later'));
  assert.deepEqual(sceneParticipants('（GPT把你扶起来）','爸爸','大肥鱼'),[{narrator:'爸爸',actor:'GPT',affected:'大肥鱼',clause:'GPT把你扶起来'}]);
});
