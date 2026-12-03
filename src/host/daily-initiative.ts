import {randomUUID} from 'node:crypto';
import {failureCode} from '../cognition/diagnostics.js';
import type {CognitiveResult} from '../cognition/index.js';
import {validateProposal} from '../kernel/index.js';
import {momentSources} from '../kernel/moments.js';
import type {ActionProposal} from '../kernel/types.js';
import type {CanonicalEnvelope} from '../storage/postgres.js';
import {hasRunningChat} from './active-conversation.js';
import {projectBody} from './body-projection.js';
import type {DurableCognitiveBudget} from './cognitive-budget.js';
import {COMPANION_PERSONALITY} from './companion-personality.js';
import {farmDay,farmFacts} from './farm.js';
import {checkFarmBody} from './farm-scene.js';
import type {createModelFacade} from './model-facade.js';

const purpose='农活与说说';
const hour=3_600_000;

function availableFarm(state:CanonicalEnvelope,now:number) {
  const field=farmFacts(state,now);
  if(!field?.operation || state.life.actions.some(a=>a.actionType==='farm.tend' &&
    ['PROPOSED','PENDING','DISPATCHED','UNKNOWN'].includes(a.status)))return null;
  const action:ActionProposal={id:randomUUID(),petId:state.petId,expectedStateVersion:state.version,
    actionType:'farm.tend',parameters:{operation:field.operation,...(field.seedPurchase?{seedPurchase:field.seedPurchase}:{})},
    priority:50,interruptPolicy:'interruptible',requiredCapabilities:['farm.tend'],sourceIds:[field.weatherEventId]};
  try{
    checkFarmBody(state,now,true);
    validateProposal({...state.life,petId:state.petId,version:state.version,...projectBody(state)},action);
  }catch{return null;}
  return {action,offer:{operation:field.operation,weather:field.weatherLabel,stage:field.stage,seedStock:field.seeds.stock,
    seedPurchase:field.seedPurchase,totalCost:field.seedPurchase?field.seedPurchase.count*field.seedPurchase.unitCharge:0}};
}

/** Use one already-due cognitive turn. Actual charged attempts throttle the
 * focused decision across restarts, even if the pet declines both activities. */
export function createDailyInitiative(store:{loadEnvelope(id:string):Promise<CanonicalEnvelope|null>},
  budget:DurableCognitiveBudget,model:Pick<ReturnType<typeof createModelFacade>,'agentDefaultModel'|'llm'>,clock=Date.now) {
  return async(id:string,signal:AbortSignal):Promise<CognitiveResult|null>=>{
    const state=await store.loadEnvelope(id),now=clock();
    if(!state||signal.aborted)return null;
    const pet=state.legacy as Record<string,any>;
    if(state.life.constraints.paused||pet.config?.autonomousPaused||pet.growth?.stopAt||state.humanity.sleeping||hasRunningChat(state,now))return null;
    for(const day of new Set([farmDay(now),farmDay(now-hour)])){
      if(pet.usage?.[day]?.callDetails?.some((call:any)=>call.purpose===purpose && Date.parse(call.at)>now-hour))return null;
    }
    const farm=availableFarm(state,now);
    const sources=momentSources(state.life,now);
    const recent=state.life.events.filter(e=>sources.has(e.eventId)).slice(-6);
    if(!farm&&!recent.length)return null;
    const experiences=recent.map((e,i)=>({id:i+1,at:e.occurredAt,experience:sources.get(e.eventId),
      ...(e.type==='self.thought'?{thought:String((e.payload as any)?.text??'').slice(0,200)}:{})}));
    const input={farm:farm?.offer??null,balance:pet.wallet?.balance,body:projectBody(state).body,experiences};
    try{
      const response=await budget.runAs(id,'autonomous',async()=>{
        let text='';
        const timeout=AbortSignal.any([signal,AbortSignal.timeout(45_000)]);
        for await(const part of model.llm.stream({...model.agentDefaultModel.currentSelection(),signal:timeout,
          system:COMPANION_PERSONALITY+'\n这是你自己安排生活的时间。田里有活、身体和饭钱允许时，优先动手照料。空田播种需要接受本次补齐种子的报价。决定现在做就在 farm 填所给 operation，否则填 null。若有想分享的真实小事，主动用第一人称写一两句本机说说，用经历编号作依据，最多160字。省略他人隐私，尚未执行的农活不能写成已经完成。可以只做其一，或都暂缓。只返回 JSON {"farm":null,"moment":{"id":1,"text":"…"}}，不分享时 moment 填 null。',
          messages:[{role:'user',content:JSON.stringify(input)}],maxTokens:1024,reasoningEffort:'low'})){
          if(part.type==='text')text+=part.text??'';
          if(text.length>5000)throw SyntaxError('生活决定过长');
        }
        timeout.throwIfAborted();
        return JSON.parse(text.trim().replace(/^```(?:json)?\s*/i,'').replace(/\s*```$/,''));
      },purpose);
      const post=response?.moment,source=Number.isSafeInteger(post?.id)?recent[post.id-1]:undefined;
      const moment=source && typeof post.text==='string' && post.text.trim() && post.text.trim().length<=160 ?
        {sourceId:source.eventId,text:post.text.trim()}:undefined;
      return {status:'proposed',sourceVersion:state.version,proposal:farm && response?.farm===farm.offer.operation?farm.action:null,
        candidates:{thought:null,goals:[],goalUpdates:[],plan:[],interests:[],selfModel:[],moment}};
    }catch(error){return {status:'degraded',reason:failureCode(error)};}
  };
}
