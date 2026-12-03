import test from 'node:test';
import assert from 'node:assert/strict';
import {createDevelopment} from '../dist/host/development.js';
import {createModelFacade} from '../dist/host/model-facade.js';

test('错过晚间窗口次日补写，自动失败满十分钟后再试，已删除的日期不补写',async()=>{
  let now=Date.parse('2026-12-03T09:00:00+08:00');
  const date='2026-12-02',at='2026-12-02T13:00:00Z',signal=new AbortController().signal;
  let state={petId:'main',version:0,legacy:{config:{costs:{diary:10}},wallet:{balance:100,frozen:false},deletedDays:[date]},
    life:{events:[{eventId:'water',type:'social.care',occurredAt:at,evidenceLevel:'observed',payload:{action:'water'}}],memories:[],invalidSources:{},constraints:{paused:false}}};
  const gate={signal,run:async(_id,fn)=>fn()},store={loadEnvelope:async()=>structuredClone(state)};
  const uow={apply:async(_id,version,edit)=>{assert.equal(state.version,version);const draft=structuredClone(state);edit(draft);draft.version++;state=draft;}};
  let calls=0;
  const model={agentDefaultModel:{currentSelection:()=>({provider:'p',model:'m'})},llm:{async *stream(input){
    const material=JSON.parse(input.messages[0].content);
    assert.equal(material.date,date);
    if(++calls===1)throw Error('模型请求超时');
    yield {type:'text',text:JSON.stringify({text:'昨天喝了一口水。',sources:[material.events[0].id]})};
  }}};
  const dev=createDevelopment(store,gate,uow,{runAs:async(_id,kind,fn)=>{assert.equal(kind,'diary');return fn();}},model,()=>now);
  await dev.run('main',signal);assert.equal(calls,0);
  state.legacy.deletedDays=[];await dev.run('main',signal);
  assert.equal(calls,1);assert.equal(state.legacy.wallet.balance,100);
  now+=10*60000-1;await dev.run('main',signal);assert.equal(calls,1);
  now+=1;await dev.run('main',signal);await dev.run('main',signal);
  assert.equal(calls,2);assert.deepEqual(state.legacy.diaries[date].sources,['water']);assert.equal(state.legacy.wallet.balance,90);
});

test('自动日记格式错误也要等十分钟，重启后继续计数，第十次失败即停止',async()=>{
  const date='2026-12-02',signal=new AbortController().signal;
  let now=Date.parse('2026-12-03T09:00:00+08:00'),calls=0;
  let state={petId:'main',version:0,legacy:{config:{costs:{diary:10}},wallet:{balance:100,frozen:false}},
    life:{events:[{eventId:'water',type:'social.care',occurredAt:date+'T08:00:00Z',evidenceLevel:'observed',payload:{action:'water'}}],memories:[],invalidSources:{},constraints:{paused:false}}};
  const gate={signal,run:async(_id,fn)=>fn()},store={loadEnvelope:async()=>structuredClone(state)};
  const uow={apply:async(_id,version,edit)=>{assert.equal(state.version,version);const draft=structuredClone(state);edit(draft);draft.version++;state=draft;}};
  const budget={runAs:async(_id,_kind,fn)=>fn()};
  const model={agentDefaultModel:{currentSelection:()=>({provider:'p',model:'m'})},llm:{async *stream(){calls++;yield {type:'text',text:'{}'};}}};
  const start=()=>createDevelopment(store,gate,uow,budget,model,()=>now);
  let dev=start();
  for(let attempt=1;attempt<=10;attempt++){
    await dev.run('main',signal);
    assert.equal(calls,attempt);assert.equal(state.legacy.developmentClaims['diary:'+date].attempt,attempt);
    dev=start();
    now+=599_999;await dev.run('main',signal);assert.equal(calls,attempt);now++;
  }
  await dev.run('main',signal);
  assert.equal(calls,10);assert.equal(state.legacy.wallet.balance,100);
});

test('失败的日记可手动重试，成功后只结算一次',async()=>{
  const date=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Hong_Kong',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
  let state={petId:'main',version:0,legacy:{config:{diaryEnabled:true,costs:{diary:10}},wallet:{balance:100,frozen:false},diaries:{},deletedDays:[]},life:{events:[{eventId:'e1',type:'care',occurredAt:date+'T00:00:00.000Z',evidenceLevel:'observed',payload:{}}],memories:[],invalidSources:{},constraints:{paused:false}}};
  const gate={signal:new AbortController().signal,run:async(_id,fn)=>fn()},store={loadEnvelope:async()=>structuredClone(state)},uow={apply:async(_id,version,edit)=>{assert.equal(state.version,version);const draft=structuredClone(state);edit(draft);draft.version++;state=draft;}},budget={runAs:async(_id,_kind,fn)=>fn()};
  let attempts=0;const model={agentDefaultModel:{currentSelection:()=>({provider:'p',model:'m'})},llm:{stream:async function*(input){assert.equal(input.maxTokens,4096);assert.equal(input.reasoningEffort,'low');attempts++;if(attempts===1)throw Error('模型连接失败');yield {type:'text',text:'```json\n'+JSON.stringify({text:'今天一起度过了平静的一天。',sources:['e1']})+'\n```'};}}};
  const dev=createDevelopment(store,gate,uow,budget,model);
  await assert.rejects(dev.task('main','diary',gate.signal,true,date),/模型连接失败/);
  assert.equal(state.legacy.developmentClaims['diary:'+date].status,'failed');assert.equal(state.legacy.wallet.balance,100);
  assert.equal(await dev.task('main','diary',gate.signal,false,date),false);
  assert.equal(await dev.task('main','diary',gate.signal,true,date),true);
  assert.equal(state.legacy.diaries[date].text,'今天一起度过了平静的一天。');assert.equal(state.legacy.wallet.balance,90);
  assert.equal(await dev.task('main','diary',gate.signal,true,date),false);assert.equal(attempts,2);
});

test('独占宿主启动恢复中断的整理领取，仍须手动重试且不扣费',async()=>{
  let state={petId:'main',version:0,legacy:{wallet:{balance:100},developmentClaims:{'diary:2026-11-20':{status:'running'},'reflection:2026-11-19':{status:'completed'}}},life:{}};
  const gate={signal:new AbortController().signal,run:async(_id,fn)=>fn()},store={loadEnvelope:async()=>structuredClone(state)},uow={apply:async(_id,version,edit)=>{assert.equal(version,state.version);const draft=structuredClone(state);edit(draft);draft.version++;state=draft;}};
  const dev=createDevelopment(store,gate,uow,{},{});await dev.recoverInterrupted('main');
  assert.equal(state.legacy.developmentClaims['diary:2026-11-20'].status,'failed');assert.equal(state.legacy.developmentClaims['reflection:2026-11-19'].status,'completed');assert.equal(state.legacy.wallet.balance,100);
  await dev.recoverInterrupted('main');assert.equal(state.version,1);
});

test('百炼 DeepSeek 低延迟模式同时关闭隐式思考',async()=>{
  const original=globalThis.fetch;let body;
  try{
    globalThis.fetch=async(_url,init)=>{body=JSON.parse(init.body);return new Response('data: '+JSON.stringify({choices:[{index:0,delta:{content:'完成'},finish_reason:'stop'}]})+'\n\ndata: [DONE]\n\n',{status:200,headers:{'content-type':'text/event-stream'}})};
    const model=createModelFacade({version:1,defaultSelection:{provider:'p',model:'deepseek-v4.1-flash-1017'},providers:{p:{api:'openai-completions',baseURL:'https://workspace.cn-beijing.maas.aliyuncs.com/compatible-mode/v1',apiKey:'test-key',models:['deepseek-v4.1-flash-1017']}}},{leaseSignal:new AbortController().signal,budget:{reserve:async()=>()=>{}}});
    for await(const _part of model.llm.stream({provider:'p',model:'deepseek-v4.1-flash-1017',messages:[{role:'user',content:'test'}],reasoningEffort:'low'})){}
    assert.equal(body.reasoning_effort,'low');assert.equal(body.enable_thinking,false);model.dispose();
  }finally{globalThis.fetch=original;}
});

test('模型认证失败与输出截断给出可操作的错误，不泄露服务响应',async()=>{
  const original=globalThis.fetch,config={version:1,defaultSelection:{provider:'p',model:'reasoner'},providers:{p:{api:'openai-completions',baseURL:'https://example.invalid/v1',apiKey:'private-key',models:['reasoner']}}},options={leaseSignal:new AbortController().signal,budget:{reserve:async()=>()=>{}}};
  try{
    globalThis.fetch=async()=>new Response(JSON.stringify({error:{message:'private-key',type:'auth'}}),{status:401,headers:{'content-type':'application/json'}});
    let model=createModelFacade(config,options);const auth=await model.testConnection();assert.equal(auth.ok,false);assert.match(auth.message,/认证失败/);assert.ok(!auth.message.includes('private-key'));model.dispose();
    globalThis.fetch=async()=>new Response('data: '+JSON.stringify({choices:[{index:0,delta:{content:'部分'},finish_reason:'length'}]})+'\n\ndata: [DONE]\n\n',{status:200,headers:{'content-type':'text/event-stream'}});
    model=createModelFacade(config,options);const truncated=await model.testConnection();assert.equal(truncated.ok,false);assert.match(truncated.message,/截断/);model.dispose();
    globalThis.fetch=async()=>new Response(JSON.stringify({data:[{id:'reasoner'},{id:'available-model'}]}),{status:200,headers:{'content-type':'application/json'}});
    model=createModelFacade(config,options);const models=await model.discoverModels();assert.equal(models.ok,true);assert.deepEqual(models.models.map(x=>x.id),['reasoner','available-model']);model.dispose();
  }finally{globalThis.fetch=original;}
});
