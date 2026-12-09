import {randomUUID} from 'node:crypto';
import {failureCode} from '../cognition/diagnostics.js';
import type {CognitiveResult} from '../cognition/index.js';
import {validateProposal} from '../kernel/index.js';
import {checkSpirit} from '../kernel/spirit.js';
import type {ActionProposal} from '../kernel/types.js';
import type {CanonicalEnvelope} from '../storage/postgres.js';
import {hasRunningChat} from './active-conversation.js';
import {validateActionParameters} from './action-parameters.js';
import {projectBody} from './body-projection.js';
import {DESKTOP_IDLE_SECONDS} from './desktop-idle.js';
import type {DurableCognitiveBudget} from './cognitive-budget.js';
import {COMPANION_PERSONALITY} from './companion-personality.js';
import {farmDay,farmVisit} from './farm.js';
import type {createModelFacade} from './model-facade.js';

const purpose='桌面散步';
// Leave time for comprehensive cognition and daily initiatives between walks.
const cooldown=15*60_000;

function canWalk(state:CanonicalEnvelope,action:ActionProposal,now:number):boolean {
  const pet=state.legacy as Record<string,any>;
  if(pet.space?.mode!=='outside'||pet.worksite?.inside||farmVisit(state)||pet.config?.autonomousPaused||
    pet.growth?.stopAt||hasRunningChat(state,now)||pet.labor?.contracts?.some((contract:any)=>contract.status==='working')||
    state.life.actions.some(a=>['PROPOSED','PENDING','DISPATCHED'].includes(a.status))||
    state.life.cognitivePlans?.some(plan=>plan.status==='active'&&!plan.goalId&&
      plan.steps.some(step=>['pending','in_progress','awaiting_receipt'].includes(step.status))))return false;
  try{
    const life={...state.life,petId:state.petId,version:state.version,...projectBody(state)};
    const {body}=life;
    if(body.health?.status==='unconscious'||body.health?.collapseSeconds!==undefined||body.health?.cold?.sourceId||
      body.energy<25||body.stamina<25)return false;
    validateProposal(life,action);
    checkSpirit(life,action.actionType,now);
    return true;
  }catch{return false;}
}

/** Idle locomotion uses the canonical body executor and its movement receipts. */
export function createIdleDesktopActivity(store:{loadEnvelope(id:string):Promise<CanonicalEnvelope|null>},
  budget:Pick<DurableCognitiveBudget,'runAs'>,model:Pick<ReturnType<typeof createModelFacade>,'agentDefaultModel'|'llm'>,clock=Date.now) {
  return async(id:string,signal:AbortSignal,idleSeconds:number):Promise<CognitiveResult|null>=>{
    if(signal.aborted||idleSeconds<DESKTOP_IDLE_SECONDS)return null;
    const state=await store.loadEnvelope(id),now=clock();
    if(!state||signal.aborted)return null;
    const proposal:ActionProposal={id:randomUUID(),petId:id,expectedStateVersion:state.version,actionType:'body.activity',
      parameters:{},priority:50,interruptPolicy:'interruptible',requiredCapabilities:['body.activity'],sourceIds:[]};
    if(!canWalk(state,proposal,now))return null;
    const usage=(state.legacy as Record<string,any>).usage;
    if([farmDay(now),farmDay(now-cooldown)].some(day=>usage?.[day]?.callDetails?.some(
      (call:any)=>call.purpose===purpose&&Date.parse(call.at)>now-cooldown)))return null;
    const lastWalk=state.life.actions.filter(a=>a.actionType==='body.activity'&&['walk','run'].includes(String(a.parameters.activity))).at(-1);
    if(lastWalk&&Date.parse(lastWalk.createdAt)>now-cooldown)return null;

    // A short local walk needs no model call and still obeys body and spirit limits.
    let choice:Record<string,unknown>|null={activity:'walk',target:lastWalk?.parameters.target==='left'?'right':'left'};
    if(state.life.constraints.remainingBudget>0){
      const timeout=AbortSignal.timeout(20_000);
      const modelSignal=AbortSignal.any([signal,timeout]);
      try{
        choice=await budget.runAs(id,'autonomous',async()=>{
          let text='';
          const recent=state.life.actions.filter(a=>a.actionType==='body.activity'&&a.status==='COMPLETED').at(-1)?.parameters;
          for await(const chunk of model.llm.stream({...model.agentDefaultModel.currentSelection(),signal:modelSignal,maxTokens:128,reasoningEffort:'low',
            system:COMPANION_PERSONALITY+'\n爸爸的键鼠已闲置，外面有空间，你可以散一会儿步或小跑。精神、体力或心情确实不适合时可以先休息。结合当前状态和上次活动，决定往左、往右还是往中间。只返回 JSON，例如 {"activity":"walk","target":"left"}。activity 只选 walk 或 run，target 只选 left、right 或 center。想继续休息就返回 null。情况允许时可以起身活动一下。',
            messages:[{role:'user',content:JSON.stringify({...projectBody(state),spirit:state.life.spirit?.value,idleSeconds,recent})}]})){
            if(chunk.type==='text')text+=chunk.text??'';
            if(text.length>512)throw new SyntaxError('桌面活动决定过长');
          }
          modelSignal.throwIfAborted();
          return JSON.parse(text.trim().replace(/^```(?:json)?\s*/i,'').replace(/\s*```$/,''));
        },purpose);
      }catch(error){
        if(signal.aborted)return null;
        const reason=timeout.aborted?'model_timeout':failureCode(error);
        if(reason!=='budget_exhausted')return {status:'degraded',reason};
      }
    }
    const fresh=await store.loadEnvelope(id);
    if(!fresh||signal.aborted)return null;
    proposal.expectedStateVersion=fresh.version;
    if(!canWalk(fresh,proposal,clock()))return null;
    if(choice!==null){
      if(choice?.activity!=='walk'&&choice?.activity!=='run')return {status:'degraded',reason:'invalid_model_output'};
      try{validateActionParameters(proposal.actionType,choice);}catch{return {status:'degraded',reason:'invalid_model_output'};}
      proposal.parameters=choice;
    }
    return {status:'proposed',sourceVersion:fresh.version,proposal:choice===null?null:proposal,
      candidates:{thought:null,goals:[],goalUpdates:[],plan:[],interests:[],selfModel:[]}};
  };
}
