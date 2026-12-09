import {randomUUID} from 'node:crypto';
import {failureCode} from '../cognition/diagnostics.js';
import type {CognitiveResult} from '../cognition/index.js';
import {validateProposal} from '../kernel/index.js';
import {momentPresence,momentSources,recentMomentFeelings,selectMomentEvents} from '../kernel/moments.js';
import type {ActionProposal} from '../kernel/types.js';
import type {CanonicalEnvelope} from '../storage/postgres.js';
import {hasRunningChat} from './active-conversation.js';
import {projectBody} from './body-projection.js';
import type {DurableCognitiveBudget} from './cognitive-budget.js';
import {COMPANION_PERSONALITY} from './companion-personality.js';
import {MOMENT_WRITING_RULE} from './moment-publishing.js';
import {farmDay,farmFacts,farmSeedShop} from './farm.js';
import {checkFarmBody} from './farm-scene.js';
import {healthTakesPriority} from './body-health.js';
import type {createModelFacade} from './model-facade.js';

const purpose='农活与说说';
const hour=3_600_000;

function availableFarm(state:CanonicalEnvelope,now:number) {
  const field=farmFacts(state,now);
  if(!field?.operations.length || state.life.actions.some(a=>a.actionType==='farm.tend' &&
    ['PROPOSED','PENDING','DISPATCHED','UNKNOWN'].includes(a.status)))return null;
  const actions=field.operations.map((operation):ActionProposal=>({id:randomUUID(),petId:state.petId,expectedStateVersion:state.version,
    actionType:'farm.tend',parameters:{operation,...(operation==='plant'&&field.seedPurchase?{seedPurchase:field.seedPurchase}:{})},
    priority:50,interruptPolicy:'interruptible',requiredCapabilities:['farm.tend'],sourceIds:[field.weatherEventId]}));
  try{
    checkFarmBody(state,now,true);
    const life={...state.life,petId:state.petId,version:state.version,...projectBody(state)};
    for(const action of actions)validateProposal(life,action);
  }catch{return null;}
  return {actions,offer:{operations:field.operations,weather:field.weatherLabel,stage:field.stage,seedStock:field.seeds.stock,
    seedPurchase:field.seedPurchase,totalCost:field.seedPurchase?field.seedPurchase.count*field.seedPurchase.unitCharge:0}};
}

/** Use one already-due cognitive turn. Actual charged attempts throttle the
 * focused decision across restarts, even if the pet declines both activities. */
export function createDailyInitiative(store:{loadEnvelope(id:string):Promise<CanonicalEnvelope|null>},
  budget:DurableCognitiveBudget,model:Pick<ReturnType<typeof createModelFacade>,'agentDefaultModel'|'llm'>,clock=Date.now) {
  return async(id:string,signal:AbortSignal):Promise<CognitiveResult|null>=>{
    const state=await store.loadEnvelope(id),now=clock();
    if(!state||signal.aborted||healthTakesPriority(state.humanity))return null;
    const pet=state.legacy as Record<string,any>;
    if(state.life.constraints.paused||pet.config?.autonomousPaused||pet.growth?.stopAt||state.humanity.sleeping||hasRunningChat(state,now))return null;
    for(const day of new Set([farmDay(now),farmDay(now-hour)])){
      if(pet.usage?.[day]?.callDetails?.some((call:any)=>call.purpose===purpose && Date.parse(call.at)>now-hour))return null;
    }
    const farm=availableFarm(state,now);
    const shop=farmSeedShop(state.legacy);
    const maxCount=Math.min(shop.missing,shop.maxPurchase);
    const canShop=maxCount>0 && state.life.constraints.capabilities.some(c=>c.name==='farm.buy-seeds' && c.enabled &&
      (!c.requiresPermission||state.life.constraints.permissions.includes(c.requiresPermission))) &&
      !state.life.actions.some(a=>a.actionType==='farm.buy-seeds' && ['PROPOSED','PENDING','DISPATCHED','UNKNOWN'].includes(a.status));
    const seedShop=canShop?{stock:shop.stock,perSeason:shop.perSeason,missing:shop.missing,maxCount,unitCharge:shop.charge}:null;
    const sources=momentSources(state.life,now);
    const recent=selectMomentEvents(state.life,sources,now);
    if(!farm&&!seedShop&&!recent.length)return null;
    const experiences=recent.map((event,i)=>{
      const thought=event.type==='self.thought'?event.payload as {text?:unknown;feeling?:unknown}|null:null;
      return {id:i+1,at:event.occurredAt,experience:sources.get(event.eventId),
        ...(typeof thought?.text==='string'?{thought:thought.text.slice(0,500)}:{}),
        ...(typeof thought?.feeling==='string'?{feeling:thought.feeling.slice(0,200)}:{})};
    });
    const {body,emotions}=projectBody(state);
    const momentFeelings=recent.length?recentMomentFeelings(state.life,now,recent).map(feeling=>{
      const topic=recent.findIndex(event=>event.eventId===feeling.sourceId);
      return topic<0?feeling:{...feeling,experienceId:topic+1};
    }):[];
    const input={farm:farm?.offer??null,seedShop,balance:pet.wallet?.balance,body,emotions,
      momentPresence:recent.length?momentPresence(state.life,now):null,momentFeelings,experiences};
    try{
      const response=await budget.runAs(id,'autonomous',async()=>{
        let text='';
        const timeout=AbortSignal.any([signal,AbortSignal.timeout(45_000)]);
        for await(const part of model.llm.stream({...model.agentDefaultModel.currentSelection(),signal:timeout,
          system:COMPANION_PERSONALITY+'\n这是你自己安排生活的时间。田里有活、身体和饭钱允许时，优先动手照料。seedShop 给出库存、缺口、单价和本次最多能买几束。有闲钱而种子还没攒齐时，优先买得起的几束存起来，也可以留些饭钱。选择分次买就填 buySeeds 为 1 至 maxCount 的整数，farm 填 null。即使天气不适合进田，也可以先买种子。选择直接播种时只需补当前缺口。决定现在做就在 farm 填 operations 中的一个值，否则填 null。若决定分享，在 moment.id 填 experiences 中对应的经历编号。可以只做其一，或都暂缓。只返回 JSON {"farm":null,"buySeeds":0,"moment":{"id":1,"text":"…"}}。分次买种和下田每轮只选其一，本轮不单独买种就填 0，不分享时 moment 填 null。'+'\n'+MOMENT_WRITING_RULE,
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
      let proposal=farm?.actions.find(action=>action.parameters.operation===response?.farm)??null;
      const count=response?.buySeeds;
      if(!proposal && seedShop && Number.isSafeInteger(count) && count>=1 && count<=seedShop.maxCount){
        proposal={id:randomUUID(),petId:id,expectedStateVersion:state.version,actionType:'farm.buy-seeds',
          parameters:{count,unitCharge:seedShop.unitCharge,stock:seedShop.stock},priority:50,
          interruptPolicy:'safe-point',requiredCapabilities:['farm.buy-seeds'],sourceIds:[]};
      }
      return {status:'proposed',sourceVersion:state.version,proposal,
        candidates:{thought:null,goals:[],goalUpdates:[],plan:[],interests:[],selfModel:[],moment}};
    }catch(error){return {status:'degraded',reason:failureCode(error)};}
  };
}
