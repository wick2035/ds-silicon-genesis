import test from 'node:test';
import assert from 'node:assert/strict';
import {CompanionStore} from '../vendor/pet-plugins/behavior/core.mjs';
import {createHumanity} from '../vendor/dsh-pet/src/host/humanity.mjs';
import {createInitialState} from '../dist/kernel/index.js';
import {CanonicalChat,createChatHttp} from '../dist/host/chat-service.js';
import {createLifeApi} from '../dist/host/life-api.js';
import {createModelFacade} from '../dist/host/model-facade.js';
import {createEmbodiedSpeech} from '../dist/host/embodied-speech.js';

function completion(...deltas){
  const frames=deltas.map(delta=>'data: '+JSON.stringify({choices:[{index:0,delta}]})+'\n\n');
  return new Response(frames.join('')+'data: [DONE]\n\n',{headers:{'content-type':'text/event-stream'}});
}

test('desktop replies index their actual Bailian reasoning without adding it to chat text or prompt history',async t=>{
  const clock=new Date().toISOString(),legacyStore=Object.create(CompanionStore.prototype);
  Object.assign(legacyStore,{data:{version:2,pets:{}},loaded:true,clock:Date.now,save(){},load(){}});
  const life=createInitialState('main',clock);
  life.legacyContext={personaDescription:'角色测试'};
  const legacy=legacyStore.read('main');
  legacy.wallet.balance=500;
  let envelope={petId:'main',version:0,legacy,humanity:createHumanity(),life};
  const reader={loadEnvelope:async()=>structuredClone(envelope),load:async()=>structuredClone(envelope.life)};
  const gate={signal:new AbortController().signal,run:async(_id,fn)=>fn()};
  const uow={apply:async(_id,version,change)=>{
    assert.equal(version,envelope.version);
    const draft=structuredClone(envelope);
    change(draft);
    draft.version++;
    envelope=draft;
  }};
  const selection={provider:'test',model:'deepseek-v4.1-flash-1017'};
  const provider={api:'openai-completions',baseURL:'https://mock.cn-beijing.maas.aliyuncs.com/compatible-mode/v1',apiKey:'test',models:[selection.model]};
  const facade=createModelFacade({version:1,defaultSelection:selection,providers:{test:provider}},
    {leaseSignal:gate.signal,budget:{reserve:async()=>()=>{}}});
  t.after(()=>facade.dispose());
  const requests=[];
  t.mock.method(globalThis,'fetch',async(_url,init)=>{
    requests.push(JSON.parse(init.body));
    return requests.length===1
      ? completion({reasoning_content:'独立思考。'},{reasoning_content:'<b>第二段</b>'},{content:'第一句。第二句。'})
      : completion({content:'你好呀。'});
  });
  const chat=new CanonicalChat(reader,gate,uow,{runAs:async(_id,_kind,fn)=>fn()},facade,async()=>[]);
  const post=createChatHttp(chat,()=>true,()=> 'main');
  const send=(id,accept)=>post(new Request('http://app.local/api/life/chat',{method:'POST',headers:{accept},
    body:JSON.stringify({requestId:id,text:'你好呀'})}));
  const frames=await (await send('reasoning-first','text/event-stream')).text();
  assert.match(frames,/第一句。第二句。/);
  assert.doesNotMatch(frames,/独立思考/);
  const reasoningId=JSON.parse(/event: done\ndata: (.+)/u.exec(frames)[1]).reasoningId;
  assert.match(reasoningId,/^chat-assistant:/);
  assert.doesNotMatch(JSON.stringify(envelope.life.events.find(e=>e.eventId===reasoningId).payload),/独立思考/);
  assert.equal(requests[0].enable_thinking,true);
  assert.equal(requests[0].reasoning_effort,'low');
  assert.ok(requests[0].max_tokens>500);
  assert.equal((await (await send('reasoning-first','application/json')).json()).reasoningId,reasoningId);
  await send('reasoning-second','application/json');
  assert.doesNotMatch(JSON.stringify(requests[1].messages),/独立思考|reasoning_content/);

  const history=createLifeApi({authorize:request=>request.headers.has('test-auth'),petId:()=> 'main',getState:reader.load});
  const get=(path,auth=true)=>history(new Request('http://app.local/api/life/'+path,{headers:auth?{'test-auth':'1'}:{}}));
  const rows=(await (await get('chat-history')).json()).value;
  assert.equal(rows.find(r=>r.id===reasoningId).reasoningId,reasoningId);
  assert.equal(rows.at(-1).reasoningId,undefined);
  assert.doesNotMatch(JSON.stringify(rows),/独立思考/);
  assert.doesNotMatch(await (await get('timeline')).text(),/独立思考/);
  const path='chat-history?reasoning='+encodeURIComponent(reasoningId);
  assert.equal((await get(path,false)).status,403);
  assert.deepEqual((await (await get(path)).json()).value,{
    text:'独立思考。<b>第二段</b>',model:selection.model,truncated:false,replyAdjusted:false
  });
  envelope.life.invalidSources[reasoningId]='用户删除聊天';
  assert.equal((await get(path)).status,404);
});

test('DeepSeek tool continuation keeps the provider reasoning and emits it in reply order',async t=>{
  const signal=new AbortController().signal,selection={provider:'test',model:'deepseek-flash'};
  const life=createInitialState('main',new Date().toISOString());
  const envelope={petId:'main',version:0,life,legacy:{},humanity:createHumanity()};
  const model=createModelFacade({version:1,defaultSelection:selection,providers:{test:{
    api:'openai-completions',baseURL:'https://api.deepseek.com',apiKey:'test',models:[selection.model]
  }}},{leaseSignal:signal,budget:{reserve:async()=>()=>{}}});
  t.after(()=>model.dispose());
  let requests=0;
  t.mock.method(globalThis,'fetch',async(_url,init)=>{
    const {messages}=JSON.parse(init.body);
    if(++requests===1)return completion({reasoning_content:' 先查状态。 '},{tool_calls:[{
      index:0,id:'sense-1',type:'function',function:{name:'sense_self',arguments:'{}'}
    }]});
    assert.equal(messages.find(m=>m.tool_calls)?.reasoning_content,' 先查状态。 ');
    assert.equal(messages.at(-1).tool_call_id,'sense-1');
    return completion({reasoning_content:'根据状态回答。'},{content:'我在听。'});
  });
  const reader={loadEnvelope:async()=>structuredClone(envelope)};
  const speech=createEmbodiedSpeech(reader,{signal},{},{},{},async()=>{},async()=>{}).wrap(model.llm);
  const parts=[];
  for await(const part of speech.stream({...selection,system:'角色',captureReasoning:true,signal,
    messages:[{role:'user',content:'现在如何？'}],embodied:{petId:'main',requestId:'test',sourceIds:[],allowActions:false}
  }))parts.push(part);
  assert.equal(parts.filter(p=>p.type==='reasoning-delta').map(p=>p.text).join('').trim(),'先查状态。 \n\n根据状态回答。');
  assert.equal(parts.filter(p=>p.type==='text').map(p=>p.text).join(''),'我在听。');
});
