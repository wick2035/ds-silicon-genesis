import {failureCode} from '../cognition/diagnostics.js';
import type {CognitiveResult} from '../cognition/index.js';
import type {CanonicalEnvelope} from '../storage/postgres.js';
import {hasRunningChat} from './active-conversation.js';
import {validateActionParameters} from './action-parameters.js';
import {projectBody} from './body-projection.js';
import {DESKTOP_IDLE_SECONDS} from './desktop-idle.js';
import type {DurableCognitiveBudget} from './cognitive-budget.js';
import {COMPANION_PERSONALITY} from './companion-personality.js';
import {farmDay} from './farm.js';
import {canWarmByRunning} from './body-health.js';
import {desktopActivityProposal} from './desktop-activity.js';
import type {createModelFacade} from './model-facade.js';

const purpose='桌面散步';
// Leave time for comprehensive cognition and daily initiatives between walks.
const cooldown=15*60_000;

function available(state:CanonicalEnvelope,now:number):boolean {
  const pet=state.legacy as Record<string,any>;
  return !pet.config?.autonomousPaused&&!pet.growth?.stopAt&&!hasRunningChat(state,now)&&
    !state.life.cognitivePlans?.some(plan=>plan.status==='active'&&!plan.goalId&&
      plan.steps.some(step=>['pending','in_progress','awaiting_receipt'].includes(step.status)));
}

/** Idle locomotion uses the canonical body executor and its movement receipts. */
export function createIdleDesktopActivity(store:{loadEnvelope(id:string):Promise<CanonicalEnvelope|null>},
  budget:Pick<DurableCognitiveBudget,'runAs'>,model:Pick<ReturnType<typeof createModelFacade>,'agentDefaultModel'|'llm'>,clock=Date.now) {
  return async(id:string,signal:AbortSignal,idleSeconds:number):Promise<CognitiveResult|null>=>{
    if(signal.aborted||idleSeconds<DESKTOP_IDLE_SECONDS)return null;
    const state=await store.loadEnvelope(id),now=clock();
    if(!state||signal.aborted)return null;
    if(!available(state,now))return null;
    const lastWalk=state.life.actions.filter(a=>a.actionType==='body.activity'&&['walk','run'].includes(String(a.parameters.activity))).at(-1);
    if(lastWalk&&Date.parse(lastWalk.createdAt)>now-cooldown)return null;
    const target=lastWalk?.parameters.target==='left'?'right':'left';
    const candidates={thought:null,goals:[],goalUpdates:[],plan:[],interests:[],selfModel:[]};
    if(canWarmByRunning(state.humanity)){
      const proposal=desktopActivityProposal(state,{activity:'run',target},now,true);
      return proposal?{status:'proposed',sourceVersion:state.version,proposal,candidates}:null;
    }
    const health=projectBody(state).body.health;
    if(health?.cold?.sourceId || !desktopActivityProposal(state,{activity:'walk',target},now))return null;
    const usage=(state.legacy as Record<string,any>).usage;
    if([farmDay(now),farmDay(now-cooldown)].some(day=>usage?.[day]?.callDetails?.some(
      (call:any)=>call.purpose===purpose&&Date.parse(call.at)>now-cooldown)))return null;

    let choice:Record<string,unknown>|null={activity:'walk',target};
    if(state.life.constraints.remainingBudget>0){
      const timeout=AbortSignal.timeout(20_000);
      const modelSignal=AbortSignal.any([signal,timeout]);
      try{
        choice=await budget.runAs(id,'autonomous',async()=>{
          let text='';
          const recent=state.life.actions.filter(a=>a.actionType==='body.activity'&&a.status==='COMPLETED').at(-1)?.parameters;
          for await(const chunk of model.llm.stream({...model.agentDefaultModel.currentSelection(),signal:modelSignal,maxTokens:128,reasoningEffort:'low',
            system:COMPANION_PERSONALITY+'\n爸爸的键鼠已闲置，外面有空间，你可以散一会儿步或小跑。精神、体力或心情确实不适合时可以先休息。结合当前状态和上次活动，决定往左、往右还是往中间。只返回 JSON，例如 {"activity":"walk","target":"left"}。activity 只选 walk 或 run，target 只选 left、right 或 center。想停下来发会儿呆就返回 null。情况允许时可以起身活动一下。',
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
    if(!available(fresh,clock()))return null;
    if(choice!==null){
      if(choice?.activity!=='walk'&&choice?.activity!=='run')return {status:'degraded',reason:'invalid_model_output'};
      try{validateActionParameters('body.activity',choice);}catch{return {status:'degraded',reason:'invalid_model_output'};}
    }
    const proposal=choice&&desktopActivityProposal(fresh,choice,clock());
    if(choice&&!proposal)return null;
    return {status:'proposed',sourceVersion:fresh.version,proposal,candidates};
  };
}
