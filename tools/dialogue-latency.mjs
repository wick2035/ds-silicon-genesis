// Uses synthetic speech and session-local PostgreSQL tables. The QQ executor
// returns a local receipt. --model calls the configured provider with this fixture.
import fs from 'node:fs/promises';
import pg from 'pg';
import {setTimeout as delay} from 'node:timers/promises';
import {createInitialState} from '../dist/kernel/index.js';
import {ChatArchiveReader} from '../dist/storage/chat-write.js';
import {PostgresKernelStore} from '../dist/storage/postgres.js';
import {UnitOfWork,OutboxDispatcher} from '../dist/storage/uow.js';
import {CanonicalActionLifecycle} from '../dist/host/action-lifecycle.js';
import {projectBody} from '../dist/host/body-projection.js';
import {legacyContext} from '../dist/host/legacy-context.js';
import {createHumanity} from '../vendor/dsh-pet/src/host/humanity.mjs';
import {CompanionStore} from '../vendor/pet-plugins/behavior/core.mjs';
import {DurableCognitiveBudget} from '../dist/host/cognitive-budget.js';
import {CanonicalChat} from '../dist/host/chat-service.js';
import {CanonicalQQ,createQQExecutor} from '../dist/host/qq-canonical.js';
import {CanonicalQQGateway} from '../dist/host/qq-gateway.js';
import {CanonicalMemoryRetrieval} from '../dist/host/memory-retrieval.js';
import {createModelFacade} from '../dist/host/model-facade.js';
import {createEmbodiedSpeech} from '../dist/host/embodied-speech.js';
const real=process.argv.includes('--model'),rounds=Number(process.env.DIALOGUE_SAMPLES??(real?5:20));
if(!Number.isInteger(rounds)||rounds<1||rounds>100)throw Error('invalid sample count');
const file=rel=>fs.readFile(new URL('../'+rel,import.meta.url),'utf8');
const db=new pg.Client(JSON.parse(await file('data/dsh/dsh-pet/companion/postgres.json')).connection);
const abort=new AbortController(),gate={signal:abort.signal,run:(_id,fn)=>fn()};
const pet='fixture',auth={},rows=[],phases={};
const now=()=>Math.round(performance.now());
let gateway,facade;
await db.connect();
try{
  await db.query('CREATE TEMP TABLE fixture_anchor(n int)');
  const sql={query:(query,args)=>db.query(query.replaceAll('silicon_genesis.','pg_temp.'),args)};
  await sql.query((await file('src/storage/schema.sql')).replace('CREATE SCHEMA IF NOT EXISTS silicon_genesis;','').replaceAll('silicon_genesis:writer','silicon_genesis:fixture:'+process.pid));
  const pool={connect:async()=>({...sql,release(){}})};
  const archive=new ChatArchiveReader(),uow=new UnitOfWork(pool,gate,archive);
  const store=new PostgresKernelStore(sql,projectBody,gate,legacyContext('你是大肥鱼，住在桌面的小鱼。'),sql,archive);
  const seed=createInitialState(pet,new Date().toISOString());
  const {body,emotions,petId,version,...life}=seed;
  const previous=new Date(Date.now()-2*86400000).toISOString();
  for(let i=0;i<30000;i++){
    const talk=i%10===0;
    life.events.push({eventId:'seed-'+i,type:talk?'conversation.user':'body.observed',source:talk?'desktop':'helper',petId,
      ...(talk?{actorId:'dad'}:{}),evidenceLevel:'observed',occurredAt:previous,receivedAt:previous,payload:talk?{text:'那天在窗边看见一朵小花。'}:{event:'rest'}});
  }
  const old=Object.create(CompanionStore.prototype);
  Object.assign(old,{data:{version:2,pets:{}},loaded:true,clock:Date.now,save(){},load(){}});
  const legacy=old.read(pet);legacy.wallet.balance=10000;
  await sql.query('INSERT INTO silicon_genesis.life_state(pet_id,version,payload) VALUES($1,$2,$3)',[pet,version,{petId,version,life,legacy,humanity:createHumanity(Date.now())}]);
  const qq=new CanonicalQQ(store,uow,gate,projectBody,auth);
  await qq.importState(pet,{appId:'test',ownerOpenid:'owner',groupOpenid:'room',groupEnabled:true,groupMode:'all'},[],[]);
  const exec=createQQExecutor({send:async(input)=>{phases.platformAck=now();return {messageId:'local-'+input.replyTo};}});
  const dispatcher=new OutboxDispatcher(pool,new Map([['qq.send',exec]]),gate,new CanonicalActionLifecycle(projectBody),new Map(),archive);
  const budget=new DurableCognitiveBudget(store,uow,gate);
  facade=real?createModelFacade(JSON.parse(await file('data/model-config.json')),{leaseSignal:abort.signal,budget}):{
    agentDefaultModel:{currentSelection:()=>({provider:'fixed',model:'fixed'})},llm:{async *stream(){await delay(100);yield {type:'text',text:'我喜欢看窗边的小花。'};}}};
  const measured={async *stream(o){phases.modelStart=now();try{yield* facade.llm.stream(o);}finally{phases.modelEnd=now();}}};
  const wrapped=createEmbodiedSpeech({loadEnvelope:(id,s)=>s?store.refreshEnvelope(s):store.loadEnvelope(id)},gate,uow,{},dispatcher).wrap(measured);
  const model={agentDefaultModel:facade.agentDefaultModel,llm:{...wrapped,embodiedTools:true}};
  const retrieval=new CanonicalMemoryRetrieval(sql);
  const chat=new CanonicalChat(store,gate,uow,budget,model,async(id,q,s,signal)=>{
    phases.retrieval=now();try{return await retrieval.searchSnapshot(s,q,8,{desktop:true,signal});}finally{phases.retrieved=now();}
  });
  let finish,generationFailure;
  const classify=error=>/timeout|timed out|超时/iu.test(String(error?.name)+' '+String(error?.message))?'timeout':'failed';
  // The same gateway handles the full sample burst, including send cooldown.
  const timedQQ={groupBlocked:qq.groupBlocked.bind(qq),pair:qq.pair.bind(qq),receive:async(...a)=>{
    phases.gateway=now();const r=await qq.receive(...a);phases.stored=now();return r;},enqueue:async(...a)=>{
    phases.sending=now();return qq.enqueue(...a);}};
  gateway=new CanonicalQQGateway({config:{enabled:true,petId:pet,appId:'test',appSecret:'fixture'},canonical:timedQQ,ingressAuthority:auth,signal:abort.signal,
    onTurn:async(input,s)=>{
      phases.turn=now();
      try{const result=await chat.qqTurn(input,s);if(!result)finish('listened');return result;}
      catch(error){generationFailure=classify(error);throw error;}
    },
    dispatch:async id=>{const r=await dispatcher.dispatch(id);finish(generationFailure??r.status);return r;}});
  const prompts=['你喜欢晴天还是雨天？','你好，窗边的花开了。','你觉得蓝色好看吗？','今天心情怎么样？','早呀，跟我打个招呼吧。'];
  samples: for(let i=0;i<rounds;i++)for(const channel of ['desktop','c2c','group']){
    for(const k of Object.keys(phases))delete phases[k];
    const start=now(),id=channel+i,text=prompts[i%prompts.length];
    let status='completed',first=null,timer;generationFailure=undefined;
    try{
      if(channel==='desktop'){const reply=await chat.turn({petId:pet,requestId:id,actorId:'dad',channel,text,onPartial:v=>{if(v&&first===null)first=now()-start;}},AbortSignal.timeout(65000));if(!reply||first===null)status='missed';}
      else{
        const done=new Promise(resolve=>{finish=resolve;timer=setTimeout(()=>{abort.abort();resolve('timeout');},70000);});
        await gateway.receive({id,content:text,timestamp:new Date().toISOString(),author:channel==='c2c'?{user_openid:'owner'}:{member_openid:'friend'},group_openid:'room'},channel,channel==='group'?'GROUP_AT_MESSAGE_CREATE':'C2C_MESSAGE_CREATE');
        status=await done;
      }
    }catch(error){status=classify(error);console.error('fixture error',channel,error.message);}
    finally{clearTimeout(timer);}
    const row={channel,ms:now()-start,first,status,stages:Object.fromEntries(Object.entries(phases).map(([key,val])=>[key,val-start]))};
    rows.push(row);console.log(JSON.stringify(row));
    if(abort.signal.aborted)break samples;
  }
  const p95=values=>values.length?values.toSorted((a,b)=>a-b)[Math.ceil(values.length*.95)-1]:null;
  console.log(JSON.stringify({real,events:30000,rounds,summary:Object.fromEntries(['desktop','c2c','group'].map(c=>{
    const all=rows.filter(r=>r.channel===c),success=all.filter(r=>r.status==='completed');
    return [c,{p95:p95(success.map(r=>c==='desktop'?r.first:r.ms).filter(Number.isFinite)),delivered:success.length,notRun:rounds-all.length,missed:all.filter(r=>r.status==='missed').length,
      timeouts:all.filter(r=>r.status==='timeout').length,listened:all.filter(r=>r.status==='listened').length,failed:all.filter(r=>!['completed','timeout','missed','listened'].includes(r.status)).length}];}))}));
}finally{abort.abort();gateway?.stop();facade?.dispose?.();await db.end();}
