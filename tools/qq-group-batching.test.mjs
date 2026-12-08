import test from 'node:test';
import assert from 'node:assert/strict';
import {CanonicalQQGateway} from '../dist/host/qq-gateway.js';

const settle=()=>new Promise(resolve=>setImmediate(resolve));
function fixture(t,onTurn,dispatch=async()=>({status:'completed',evidence:{}})) {
  t.mock.timers.enable({apis:['Date','setTimeout'],now:Date.now()});
  const controller=new AbortController(),turns=[],sent=[],batches=[],statuses=[];
  const gateway=new CanonicalQQGateway({config:{enabled:true,appId:'test',appSecret:'test',groupEnabled:true,groupMode:'all'},
    canonical:{pair:async()=>({paired:false}),receive:async(_pet,message)=>({accepted:true,isOwner:false,eventId:message.messageId}),
      enqueue:async(...args)=>{sent.push(args);return args[1];},
      enqueueGroupBatch:async(pet,parts)=>{
        batches.push(parts);
        const anchor=parts.at(-1),id='reply:'+anchor.messageId;
        sent.push([pet,id,'group',parts.map(part=>part.text.trim()).join('\n'),anchor.sourceEventId,anchor.messageId]);
        return id;
      }},ingressAuthority:{},signal:controller.signal,
    onTurn:async(input,signal)=>{turns.push(input.messages);return onTurn?onTurn(input,signal):'本鱼也来聊聊';},dispatch,onStatus:status=>statuses.push(status)});
  t.after(()=>{controller.abort();gateway.stop();});
  let seq=0;
  const receive=(content,eventType='GROUP_MESSAGE_CREATE')=>gateway.receive({id:'m'+(++seq),content:content??'消息'+seq,timestamp:new Date().toISOString(),group_openid:'group',author:{member_openid:'friend'}},'group',eventType);
  const tick=async ms=>{t.mock.timers.tick(ms);await settle();};
  return {gateway,turns,sent,batches,statuses,receive,tick};
}

test('busy group coalesces the whole waiting burst instead of replaying old batches',async t=>{
  const f=fixture(t);
  for(let i=0;i<12;i++)await f.receive();
  await f.tick(0);
  assert.deepEqual(f.turns.map(batch=>batch.length),[12]);
  await f.tick(20000);assert.equal(f.sent.length,1);assert.equal(f.turns.length,1);
  assert.deepEqual(f.turns.flat().map(m=>m.eventId),Array.from({length:12},(_,i)=>'m'+(i+1)));
  assert.equal(f.sent[0][5],'m12');
});

test('quiet group gets a turn after one second without filling a batch',async t=>{
  const f=fixture(t);await f.receive();
  await f.tick(999);assert.equal(f.turns.length,0);
  await f.tick(1);assert.equal(f.turns[0].length,1);
});

test('send uses the chosen eligible batch message as the QQ reply anchor',async t=>{
  const f=fixture(t,input=>{input.selectReplyTo('not-in-this-batch');input.selectReplyTo('m2');return '在这儿';});
  for(let i=0;i<4;i++)await f.receive();
  await f.tick(0);
  assert.equal(f.sent.length,1);
  assert.deepEqual(f.sent[0].slice(1,6),['reply:m2','group','在这儿','m2','m2']);
});

test('a continuously active group sends the ready reply and coalesces later input',async t=>{
  let release;
  const pending=new Promise(resolve=>{release=resolve;});
  const f=fixture(t,()=>pending);
  for(let i=0;i<4;i++)await f.receive();
  await f.tick(0);
  for(let i=0;i<4;i++)await f.receive();
  await f.tick(20000);assert.equal(f.turns.length,1);
  release('本鱼来啦');await settle();
  assert.deepEqual(f.sent.map(args=>args[5]),['m4']);
  await f.tick(0);assert.equal(f.turns.length,2);
  assert.deepEqual(f.turns[1].map(m=>m.eventId),['m5','m6','m7','m8']);
  assert.equal(f.sent.length,1);await f.tick(10000);
  assert.deepEqual(f.sent.map(args=>args[5]),['m4','m8']);
});

test('generation overlaps cooldown while actual group sends remain ten seconds apart',async t=>{
  const f=fixture(t);await f.receive();await f.tick(1000);
  await f.receive();await f.tick(2000);
  assert.equal(f.turns.length,2);assert.equal(f.sent.length,1);
  await f.tick(7999);assert.equal(f.sent.length,1);
  await f.tick(1);assert.equal(f.sent.length,2);
});

test('spare time during cooldown collects two arrivals for one generation',async t=>{
  const f=fixture(t);await f.receive();await f.tick(1000);
  await f.receive();await f.tick(1500);assert.equal(f.turns.length,1);
  await f.receive();await f.tick(999);assert.equal(f.turns.length,1);
  await f.tick(1);
  assert.deepEqual(f.turns.map(batch=>batch.map(item=>item.eventId)),[['m1'],['m2','m3']]);
});

test('a slow previous turn leaves no extra collection time during cooldown',async t=>{
  let release;
  const slow=new Promise(resolve=>{release=resolve;});
  const f=fixture(t,input=>input.messages[0].eventId==='m1'?slow:'接下来');
  await f.receive();await f.tick(1000);
  await f.tick(12000);release('前一条');await settle();
  await f.receive();await f.tick(999);assert.equal(f.turns.length,1);
  await f.tick(1);assert.equal(f.turns.length,2);
  assert.equal(f.sent.length,1);
});

test('ready ordinary replies are joined oldest first under the newest anchor at the send slot',async t=>{
  const f=fixture(t,input=>'回复 '+input.messages.at(-1).eventId);await f.receive();await f.tick(1000);
  await f.receive();await f.tick(2000);assert.equal(f.turns.length,2);
  await f.receive();await f.tick(1000);assert.equal(f.turns.length,3);
  await f.tick(6999);assert.equal(f.sent.length,1);
  await f.tick(1);
  assert.deepEqual(f.sent.map(args=>args.slice(3,6)),[['回复 m1','m1','m1'],['回复 m2\n回复 m3','m3','m3']]);
  assert.deepEqual(f.batches[0].map(part=>part.sourceEventId),['m2','m3']);
  await f.tick(10000);assert.equal(f.sent.length,2);
});

test('a running generation never holds up an already ready reply',async t=>{
  let release;
  const pending=new Promise(resolve=>{release=resolve;});
  const f=fixture(t,input=>input.messages[0].eventId==='m3'?pending:'本鱼在');
  await f.receive();await f.tick(1000);
  await f.receive();await f.tick(2000);
  await f.receive();await f.tick(1000);
  assert.equal(f.turns.length,3);
  await f.tick(7000);
  assert.deepEqual(f.sent.map(args=>args[5]),['m1','m2']);
  release('下一条');await settle();
  await f.tick(9999);assert.equal(f.sent.length,2);
  await f.tick(1);assert.deepEqual(f.sent.map(args=>args[5]),['m1','m2','m3']);
});

test('unfitting replies stay whole and use consecutive slots',async t=>{
  const f=fixture(t,input=>input.messages[0].eventId==='m1'?'开场':'鱼'.repeat(900));
  await f.receive();await f.tick(1000);
  await f.receive();await f.tick(2000);
  await f.receive();await f.tick(1000);
  await f.tick(7000);assert.deepEqual(f.sent.map(args=>[args[5],args[3].length]),[['m1',2],['m2',900]]);
  await f.tick(10000);assert.deepEqual(f.sent.at(-1).slice(3,6),['鱼'.repeat(900),'m3','m3']);
  assert.equal(f.batches.length,0);
});

test('a directed reply retains its own slot even when an ordinary reply is ready',async t=>{
  const f=fixture(t,input=>{
    const {eventId}=input.messages.at(-1);
    if(eventId==='m3')input.selectReplyTo(eventId,true);
    return '回复 '+eventId;
  });
  await f.receive();await f.tick(1000);
  await f.receive();await f.tick(2000);
  await f.receive();await f.tick(1000);
  await f.tick(7000);assert.deepEqual(f.sent.map(args=>args[5]),['m1','m2']);
  await f.tick(10000);assert.deepEqual(f.sent.map(args=>args[5]),['m1','m2','m3']);
  assert.equal(f.batches.length,0);
});

test('a failed merged dispatch does not replay either part or stop later messages',async t=>{
  const dispatched=[];
  const f=fixture(t,undefined,async id=>{
    dispatched.push(id);
    return {status:id==='reply:m3'?'unknown':'completed',evidence:{}};
  });
  await f.receive();await f.tick(1000);
  await f.receive();await f.tick(2000);
  await f.receive();await f.tick(1000);
  await f.tick(7000);assert.deepEqual(f.statuses,['message-failed']);assert.equal(f.batches.length,1);
  await f.receive();await f.tick(3000);
  await f.tick(7000);assert.deepEqual(dispatched,['reply:m1','reply:m3','reply:m4']);
});

test('a group can respond while a private turn is still generating',async t=>{
  let release;
  const privateTurn=new Promise(resolve=>{release=resolve;});
  const f=fixture(t,input=>input.scene==='c2c'?privateTurn:'跟上啦');
  await f.gateway.receive({id:'private',content:'你好',timestamp:new Date().toISOString(),author:{user_openid:'owner'}});
  await settle();
  for(let i=0;i<4;i++)await f.receive();await f.tick(0);
  assert.deepEqual(f.turns.map(batch=>batch.length),[1,4]);
  assert.deepEqual(f.sent.map(args=>args[5]),['m4']);
  release('爸爸好');await settle();
  assert.deepEqual(f.sent.map(args=>args[5]),['m4','private']);
});

test('private replies stay ordered while a group turn is stalled',async t=>{
  let release;
  const waiting=new Promise(resolve=>{release=resolve;});
  const f=fixture(t,input=>input.scene==='group'?waiting:'爸爸好');
  await f.receive();await f.tick(1000);
  for(const id of ['private1','private2']){
    await f.gateway.receive({id,content:'你好',timestamp:new Date().toISOString(),author:{user_openid:'owner'}});
  }
  await settle();
  assert.deepEqual(f.sent.map(args=>args[5]),['private1','private2']);
  release('跟上啦');await settle();
  assert.deepEqual(f.sent.map(args=>args[5]),['private1','private2','m1']);
});

test('an overflowing burst keeps the newest 24 messages in one bounded turn',async t=>{
  const f=fixture(t);for(let i=0;i<40;i++)await f.receive();await f.tick(0);
  assert.equal(f.turns.length,1);assert.equal(f.turns[0].length,24);
  assert.equal(f.turns[0][0].eventId,'m17');assert.equal(f.sent[0][5],'m40');
});

test('stop cancels pending group timers',async t=>{
  const f=fixture(t);await f.receive();f.gateway.stop();
  await f.tick(30000);assert.equal(f.turns.length,0);assert.equal(f.sent.length,0);
});

test('a ready mention keeps its anchor when another member speaks during generation',async t=>{
 let release;const pending=new Promise(resolve=>{release=resolve;});
 const f=fixture(t,()=>pending);for(let i=0;i<4;i++)await f.receive();await f.tick(0);
 await f.receive();release({replies:[{anchorEventId:'m2',text:'请回答',mentionActorId:'qq-member:friend'}]});await settle();
 assert.equal(f.sent.length,1);assert.equal(f.sent[0][5],'m2');assert.equal(f.sent[0][7],'qq-member:friend');
});

test('structured mentions retain their selected reply anchor',async t=>{
 const g=fixture(t,()=>({replies:[{anchorEventId:'m2',text:'请回答',mentionActorId:'qq-member:friend'}]}));
 for(let i=0;i<4;i++)await g.receive();await g.tick(0);
 assert.equal(g.sent[0][5],'m2');assert.equal(g.sent[0][7],'qq-member:friend');
});

test('queued mentions retain the chosen message during cooldown',async t=>{
 const f=fixture(t,input=>({replies:[{anchorEventId:input.messages.at(-1).eventId,text:'请回答',mentionActorId:'qq-member:friend'}]}));
 for(let i=0;i<4;i++)await f.receive();await f.tick(0);assert.equal(f.sent.length,1);
 for(let i=0;i<4;i++)await f.receive();await f.tick(0);assert.equal(f.sent.length,1);
 await f.receive();await f.tick(1000);await f.tick(9000);
 assert.deepEqual(f.sent.map(args=>args[5]),['m4','m8']);
 await f.tick(1000);await f.tick(9000);assert.equal(f.sent[2][5],'m9');
});

test('group ban discards buffered and prohibited messages while private QQ stays available',async t=>{
  const f=fixture(t);await f.receive();f.gateway.setGroupBlocked(true);
  await f.receive();await f.tick(20000);assert.equal(f.turns.length,0);
  await f.gateway.receive({id:'private',content:'爸爸来了',timestamp:new Date().toISOString(),author:{user_openid:'owner'}});
  await settle();assert.equal(f.sent.length,1);assert.equal(f.sent[0][2],'c2c');
  f.gateway.setGroupBlocked(false);await f.tick(20000);assert.equal(f.turns.length,1);
  await f.receive();await f.tick(4000);assert.equal(f.turns.length,2);
  assert.deepEqual(f.turns[1].map(m=>m.eventId),['m3']);
});

test('group ban aborts generation and prevents old output even after restoring access',async t=>{
  let release,groupSignal;
  const pending=new Promise(resolve=>{release=resolve;});
  const f=fixture(t,(input,signal)=>{if(input.scene==='group'){groupSignal=signal;return pending;}return '爸爸好';});
  for(let i=0;i<4;i++)await f.receive();await f.tick(0);
  f.gateway.setGroupBlocked(true);assert.equal(groupSignal.aborted,true);
  f.gateway.setGroupBlocked(false);release('不该发出去');await settle();
  assert.equal(f.sent.length,0);
});
