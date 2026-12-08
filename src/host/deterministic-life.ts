import {farmVisit} from './farm.js';
import {hasActiveConversation,hasRunningChat} from './active-conversation.js';
import {recordWorkOutcome} from './work-experience.js';
import {hasForcedWork,canChooseLabor,hasLaborResources} from './forced-labor.js';
import {advanceSpirit} from '../kernel/spirit.js';
import {expireCommitments} from '../kernel/goal-lifecycle.js';
import {blocksNewLabor,uncertainLabor} from './labor-pending.js';
import {projectBody} from './body-projection.js';
import {needsSelfWater,selfActionState} from './self-action-state.js';
import {validateProposal} from '../kernel/index.js';
import type {LifeAction} from '../kernel/types.js';
import type {CanonicalHumanityAdapter} from './humanity-adapter.js';
import type {CanonicalEnvelope} from '../storage/postgres.js';
import type {PetGate,UnitOfWork,OutboxDispatcher} from '../storage/uow.js';
import type {ActionCoordinator} from './action-coordinator.js';
import {randomUUID} from 'node:crypto';
import {isUnconscious,workHealthBlock} from './body-health.js';

const REST_RETRY_MS=120000;

/** Biological time, recovery and authorized work advance without model polling.
 * New purchases, meals and cooking belong to comprehensive cognition. */
export function createDeterministicLife(humanity:CanonicalHumanityAdapter,reader:{loadEnvelope(id:string):Promise<CanonicalEnvelope|null>},service:(id:string,input:Record<string,unknown>,origin?:'user'|'autonomous')=>Promise<unknown>,
  gate:PetGate,uow:UnitOfWork,actions:ActionCoordinator,dispatcher:OutboxDispatcher,refreshBudget:(petId:string)=>Promise<void>,tokenHeld:(petId:string)=>boolean=()=>false, reviewingWork:(state:CanonicalEnvelope)=>boolean=()=>false) {
  const pickingUp=new Set<string>();
  // A release can start pickup immediately, independently of the minute wakeup.
  async function pickup(petId:string,signal:AbortSignal):Promise<boolean> {
    if(signal.aborted||pickingUp.has(petId))return false;
    pickingUp.add(petId);
    try{return await gate.run(petId,async()=>{
      const current=await reader.loadEnvelope(petId);
      if(!current || signal.aborted || current.life.constraints.paused || tokenHeld(petId))return false;
      const freshHuman=current.humanity as Record<string,any>;
      if(freshHuman.restrained || freshHuman.helperReady!==true || freshHuman.sleeping || workHealthBlock(freshHuman))return false;
      const legacy=current.legacy as Record<string,any>;
      if(farmVisit(current) || legacy.worksite?.inside || !current.life.constraints.capabilities.some(c=>c.name==='token.pickup' && c.enabled))return false;
      const existing=current.life.actions.find(a=>a.actionType==='token.pickup' && ['PENDING','DISPATCHED'].includes(a.status));
      if(existing)return existing.status==='PENDING' && (await dispatcher.dispatch(existing.id)).status==='completed';
      const coin=legacy.tokens?.coins?.find((c:any)=>c.status==='floor' && c.surface==='desktop');
      // A lost animation receipt never credits the wallet. A coin still marked
      // floor can receive a new pickup, settled once by its ID in the ledger.
      if(!coin)return false;
      const id='token-pickup:'+randomUUID(),at=new Date().toISOString();
      await uow.apply(petId,current.version,draft=>{
        draft.life.actions.push({id,petId,actionType:'token.pickup',parameters:{coinId:coin.id},priority:40,interruptPolicy:'safe-point',requiredCapabilities:['token.pickup'],expectedStateVersion:draft.version,sourceIds:[],status:'PROPOSED',createdAt:at,updatedAt:at});
        return actions.queueDraft(draft,id);
      });
      if(signal.aborted)return false;
      return (await dispatcher.dispatch(id)).status==='completed';
    });}finally{pickingUp.delete(petId);}
  }
  async function run(petId:string,signal:AbortSignal,{allowAutonomous}:{allowAutonomous:boolean}) {
    if(signal.aborted)return;
    await refreshBudget(petId);
    if(signal.aborted)return;
    await gate.run(petId,async()=>{const state=await reader.loadEnvelope(petId);if(!state||signal.aborted)return;
      const now=new Date().toISOString(),at=Date.parse(now);
      if(!state.life.commitments.some(c=>c.status==='open'&&!!c.dueAt&&Number.isFinite(Date.parse(c.dueAt))&&Date.parse(c.dueAt)<=at&&c.sourceIds.every(id=>!Object.hasOwn(state.life.invalidSources,id))))return;
      await uow.apply(petId,state.version,draft=>{expireCommitments({...draft.life,petId},now);return {};});
    });
    if(signal.aborted)return;
    const human=await humanity.get(petId);
    if(signal.aborted||isUnconscious(human)||await runWorksite(petId,signal,allowAutonomous))return;
    if(signal.aborted || !allowAutonomous || human.restrained || human.helperReady!==true)return;
    const resting=await reader.loadEnvelope(petId);
    if(!resting||resting.life.constraints.paused||farmVisit(resting))return;
    const pet=resting.legacy as Record<string,any>;
    const now=Date.now(), spirit=advanceSpirit(resting.life,now);
    const conversation=hasActiveConversation(resting,now);
    const working=pet.labor?.contracts?.some((c:any)=>c.status==='working'&&c.workPermit);
    const shouldWake=human.sleeping&&(spirit.mode==='sleep'&&spirit.value>=100||spirit.mode==='nap'&&now-spirit.sleepStartedAt!>=1200000);
    const shouldSleep=!human.sleeping&&!(human.restingUntil>now)&&!(human.cryingUntil>now)&&spirit.value<=2&&!pet.worksite?.inside&&!working;
    if((shouldWake||shouldSleep)&&!conversation){
      const restPending=resting.life.actions.some(a=>['body.sleep','body.wake'].includes(a.actionType)&&['PENDING','DISPATCHED'].includes(a.status));
      if(!restPending){
        // Reuse an idempotency key within the retry window, even across host restarts.
        const attempt=Math.floor(now/REST_RETRY_MS);
        await service(petId,shouldWake?{key:`auto-wake:${spirit.sleepStartedAt}:${attempt}`,command:'/醒来'}:{key:`auto-sleep:${attempt}`,command:'/休息'},'autonomous');
      }
      return;
    }
    if(human.sleeping)return;
    if(!pet.worksite?.inside && pet.tokens?.coins?.some((c:any)=>c.status==='floor' && c.surface==='desktop')){
      if(await pickup(petId,signal))return;
    }
    if(conversation&&!pet.worksite?.inside&&!resting.life.actions.some(a=>a.actionType==='labor.step'&&a.status==='PENDING'))return;
    if(Number.isFinite(human.restingUntil) && human.restingUntil>now&&!working)return;
    const state=await reader.loadEnvelope(petId);
    if(signal.aborted || !state || state.life.constraints.paused)return;
    const legacy=state.legacy as Record<string,any>;
    const inWorksite=legacy.worksite?.inside===true;
    if(inWorksite){await runWorksite(petId,signal,allowAutonomous);return;}
    await gate.run(petId,async()=>{
      const current=await reader.loadEnvelope(petId);if(!current||signal.aborted||current.life.constraints.paused||farmVisit(current))return;
      const pet=current.legacy as Record<string,any>;
      if(pet.worksite?.inside)return;
      const pending=current.life.actions.find(a=>a.actionType==='labor.step'&&a.status==='PENDING');
      if(pending){await dispatcher.dispatch(pending.id);return;}
      const drink=proposeDrink(current);
      if(drink){
        await uow.apply(petId,current.version,draft=>{
          draft.life.actions.push(drink);
          return actions.queueDraft(draft,drink.id);
        });
        if(!signal.aborted)await dispatcher.dispatch(drink.id);
        return;
      }
      if(!canChooseLabor(current))return;
      if(blocksNewLabor(current) || current.life.actions.some(a=>a.actionType==='service.eat-rice' && ['PENDING','DISPATCHED'].includes(a.status)))return;
      const contract=activeContract(pet);
      if(!contract || contract.status!=='working' || !contract.workPermit)return;
      if(contract.workDecisionEvent && Object.hasOwn(current.life.invalidSources,contract.workDecisionEvent))return;
      if(!pet.worksite?.requested && !pet.worksite?.suppressUntilDecision)await uow.apply(petId,current.version,draft=>{const site=(draft.legacy as Record<string,any>).worksite||={inside:false,forced:false};if(!site.inside)site.requested=true;return {};});
    });
  }

  function proposeDrink(state:CanonicalEnvelope):LifeAction|undefined {
    const now=Date.now();
    if(!needsSelfWater(state.humanity,now)||hasRunningChat(state,now))return;
    const {capabilities}=state.life.constraints;
    if(state.life.actions.some(a=>['PENDING','DISPATCHED'].includes(a.status)&&
      (a.actionType.startsWith('care.')||capabilities.some(c=>c.name===a.actionType&&c.physical))))return;
    const at=new Date(now).toISOString();
    const action:LifeAction={id:'auto-water:'+randomUUID(),petId:state.petId,actionType:'care.water',parameters:{},
      priority:60,interruptPolicy:'safe-point',requiredCapabilities:['care.water'],expectedStateVersion:state.version,
      sourceIds:[],autonomous:true,status:'PROPOSED',createdAt:at,updatedAt:at};
    const life={...state.life,...projectBody(state),petId:state.petId,version:state.version};
    try{validateProposal(selfActionState(life,action),action);}catch{return;}
    return action;
  }

  function activeContract(pet:Record<string,any>) {
    return pet.labor?.contracts?.find((c:any)=>['working','paused','queued'].includes(c.status)&&Number.isFinite(c.done)&&c.done<c.trips);
  }

  async function runWorksite(petId:string,signal:AbortSignal,allowAutonomous:boolean):Promise<boolean> {
    return gate.run(petId,async()=>{
      const current=await reader.loadEnvelope(petId),pet=current?.legacy as Record<string,any>|undefined;
      if(!current||!pet?.worksite?.inside)return false;
      if(signal.aborted||farmVisit(current)||workHealthBlock(current.humanity))return true;
      const forced=hasForcedWork(current);
      if(!forced&&allowAutonomous&&reviewingWork(current))return true;
      if(!forced && pet.worksite.workState!=='stopped' && !hasLaborResources(current)){
        await uow.apply(petId,current.version,draft=>{
          const site=(draft.legacy as Record<string,any>).worksite;
          const at=new Date().toISOString(),eventId='labor-exhausted:'+randomUUID();
          draft.life.events.push({eventId,petId,type:'labor.exhausted',source:'body',occurredAt:at,receivedAt:at,evidenceLevel:'observed',
            payload:{description:'身体资源耗尽，普通搬砖停止'}});
          recordWorkOutcome(draft,site.strategyDecisionId,eventId,false,at);
          delete site.strategyDecisionId;
          site.workState='stopped';site.stopReason='exhausted';site.sessionId=randomUUID();
          return {};
        });
        return true;
      }
      const human=current.humanity as Record<string,any>;
      if(human.helperReady!==true || !forced&&(!allowAutonomous||human.restrained||human.sleeping||current.life.constraints.paused||pet.worksite.workState==='stopped'))return true;
      if(!forced&&hasRunningChat(current))return true;
      let id=current.life.actions.find(a=>a.actionType==='labor.step'&&a.status==='PENDING')?.id;
      if(!id){
        if(blocksNewLabor(current,forced)||current.life.actions.some(a=>a.actionType==='service.eat-rice'&&['PENDING','DISPATCHED'].includes(a.status)))return true;
        const contract=activeContract(pet);
        if(!contract||contract.status==='paused'||contract.workDecisionEvent&&Object.hasOwn(current.life.invalidSources,contract.workDecisionEvent))return true;
        if(forced ? !contract.forced : !canChooseLabor(current))return true;
        if(!forced&&human.restingUntil>Date.now()&&!contract.workPermit)return true;
        const command=pet.world?.command,now=Date.now();
        const live=command&&['queued','running'].includes(command.status);
        const retry=forced?uncertainLabor(current):[];
        const retryCurrent=retry.length>0&&command?.source==='labor'&&command.labor?.id===contract.id;
        const replaceLive=live&&(retryCurrent||Number.isFinite(command.expires)&&command.expires<=now);
        if(live&&!replaceLive&&(command.source!=='labor'||command.labor?.id!==contract.id||command.status!=='queued'))return true;
        const commandId=live&&!replaceLive?command.id:randomUUID(),index=live&&!replaceLive?command.index:0;
        const actionId=`labor-step:${commandId}:${index}`;
        const previous=current.life.actions.find(a=>a.id===actionId);
        if(previous&&previous.status!=='PROPOSED')return true;

        await uow.apply(petId,current.version,draft=>{
          const p=draft.legacy as Record<string,any>,c=activeContract(p),world=p.world||={};
          if(retry.length){
            (p.worksite.acknowledgedUncertainActions||=[]).push(...retry);
            c.carrying=false;
          }
          if(!c.workPermit||c.status==='queued'){
            c.status='working';c.workPermit=true;c.batchRemaining=c.trips-c.done;
          }
          if(replaceLive){
            (world.commandHistory||=[]).push({...world.command,status:'interrupted',interruptedReason:retryCurrent?'retry-unconfirmed':'expired'});
            world.commandHistory=world.commandHistory.slice(-50);
          }
          if(!live||replaceLive){
            const target=c.carrying?'right':'left';
            world.command={id:commandId,epoch:commandId,source:'labor',forcedLabor:!!c.forced,surface:'web',issued:now,expires:now+90000,status:'queued',index,
              steps:[{action:'walk',target},{action:c.carrying?'putdown':'lift',target}],labor:{id:c.id,trip:c.done,leg:c.carrying?'deliver':'load',x:c.carrying?.78:.22}};
          }
          if(!previous){
            const at=new Date(now).toISOString();
            draft.life.actions.push({id:actionId,petId,actionType:'labor.step',parameters:{contractId:c.id,commandId},priority:55,
              interruptPolicy:'safe-point',requiredCapabilities:['labor.step'],expectedStateVersion:draft.version,sourceIds:c.workDecisionEvent?[c.workDecisionEvent]:[],status:'PROPOSED',createdAt:at,updatedAt:at});
          }
          return actions.queueDraft(draft,actionId);
        });
        id=actionId;
      }
      if(!signal.aborted){
        const result=await dispatcher.dispatch(id);
        const next=()=>{if(!signal.aborted)void runWorksite(petId,signal,allowAutonomous).catch(()=>{});};
        if(!signal.aborted && result.status==='completed')setImmediate(next).unref();
        else if(!signal.aborted && forced)setTimeout(next,1000).unref();
      }
      return true;
    });
  }
  return {pickup,run,runWorksite};
}
