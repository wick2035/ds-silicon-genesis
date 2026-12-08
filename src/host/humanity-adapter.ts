import {operatorFields,operatorMode} from '../kernel/operator-presence.js';
import {advanceSpirit,setSpiritRest} from '../kernel/spirit.js';
import { rebuildRelationships } from '../kernel/index.js';
import { advanceHumanity, describeHumanity, actHumanity, reactHumanity, adjustHumanity, humanityPrompt } from '../../vendor/dsh-pet/src/host/humanity.mjs';
import type { CanonicalEnvelope, HumanityView, PostgresKernelStore } from '../storage/postgres.js';
import type { BodyObservationDraft, PetGate, UnitOfWork } from '../storage/uow.js';
import type {PrepareImpactReply} from './impact-reply.js';
import {adjustBodyHealth,bodyInjuryPain,healthActionBlock,isUnconscious,recordBodyContact,validateBodyHealthPatch} from './body-health.js';

type Reader = Pick<PostgresKernelStore,'loadEnvelope'> & Partial<Pick<PostgresKernelStore,'loadHumanity'>>;
type HumanState = Record<string, any>;
type BodyEdit<D,T>=(human:HumanState,now:number,draft:D)=>{state:HumanState;result:T};
const clamp = (n: number) => Math.max(0, Math.min(100, n));
const identifier = (value: string) => typeof value === 'string' && /^[a-zA-Z0-9:-]{8,140}$/.test(value);
const humanRestChanged=(before:HumanState,after:HumanState)=>before.restingUntil!==after.restingUntil;
const equal = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

function sameAdjustmentPatch(a:Record<string,unknown>, b:Record<string,unknown>):boolean {
  return Object.keys(a).length===Object.keys(b).length && Object.entries(b).every(([key,value])=>Object.hasOwn(a,key)&&a[key]===value);
}

function bodyAdjustmentReason(input:unknown):string {
  if(input===undefined)return '';
  if(typeof input!=='string'||input.trim().length>300||/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/u.test(input))
    throw Error('调整原因须在 300 字以内，且不能含控制字符');
  return input.trim();
}

export function describeHumanitySnapshot(human:HumanState|undefined,now=Date.now()):HumanState {
  if(!human?.stats||!human?.emotions||!Number.isFinite(human.updatedAt))throw Error('生命身体状态不存在或无效');
  const pain=Math.max(human.stats.pain,bodyInjuryPain(human));
  return describeHumanity({...human,stats:{...human.stats,pain}},now);
}

/** All mutation and receipts are committed to one envelope before this API resolves.
 * Callers must await success before rendering, replying or performing any effect.
 * The host must inject this asynchronous interface into migrated routes; it is not
 * compatible with legacy synchronous stores. */
export class CanonicalHumanityAdapter {
  readonly #executorAuthority: object;
  readonly #observerAuthority: object;
  constructor(private readonly reader: Reader, private readonly uow: UnitOfWork, private readonly gate: PetGate,
    executorAuthority: object, observerAuthority: object, private readonly clock: () => number = Date.now,
    private readonly prepareImpact?:PrepareImpactReply) {
    if (!executorAuthority || !observerAuthority || executorAuthority === observerAuthority) throw new Error('缺少可信执行器或观察者凭据');
    this.#executorAuthority = executorAuthority; this.#observerAuthority = observerAuthority;
  }
  private now(): number { const t = this.clock(); if (!Number.isFinite(t)) throw new Error('时间无效'); return t; }
  private editBody<D extends BodyObservationDraft,T>(draft:D,edit:BodyEdit<D,T>):T {
    const now=this.now();
    if(this.gate.signal.aborted || !draft.humanity?.stats || !draft.humanity?.emotions)throw Error('生命身体状态不存在或无效');
    const edited=edit(structuredClone(draft.humanity),now,draft);
    if(!edited.state?.stats || !edited.state.emotions)throw Error('身体状态无效');
    const spirit=advanceSpirit(draft.life,now);
    if(edited.state.sleeping===true && spirit.mode==='awake')setSpiritRest(draft.life,'sleep',now);
    else if(edited.state.sleeping!==true && edited.state.restingUntil>now && (humanRestChanged(draft.humanity,edited.state)||spirit.mode==='awake'))setSpiritRest(draft.life,'nap',now);
    else if(edited.state.sleeping!==true && !(edited.state.restingUntil>now) && spirit.mode!=='awake')setSpiritRest(draft.life,'awake',now);
    draft.humanity=edited.state;
    return structuredClone(edited.result);
  }
  private async apply<T>(petId:string,edit:BodyEdit<CanonicalEnvelope,T>):Promise<T>{
    return this.gate.run(petId,async()=>{
      let result!:T;
      const change=(draft:CanonicalEnvelope)=>{result=this.editBody(draft,edit);return {};};
      if(this.uow.applyCurrent)await this.uow.applyCurrent(petId,change);
      else{
        const current=await this.reader.loadEnvelope(petId);
        if(!current||current.petId!==petId)throw Error('生命身体状态不存在或无效');
        await this.uow.apply(petId,current.version,change);
      }
      return result;
    });
  }
  private async observeBody<T>(petId:string,edit:BodyEdit<BodyObservationDraft,T>,committed?:()=>void):Promise<T>{
    if(!this.uow.applyBodyObservation){
      const result=await this.apply(petId,edit);
      committed?.();return result;
    }
    let result!:T;
    await this.uow.applyBodyObservation(petId,draft=>{result=this.editBody(draft,edit);},committed);
    return result;
  }
  async get(petId: string): Promise<HumanState> {
    return this.apply(petId, (human, now) => { const state = advanceHumanity(human, now); return {state, result:state}; });
  }
  async snapshot(petId: string,view:HumanityView='full'): Promise<HumanState> {
    const human=this.reader.loadHumanity ? await this.reader.loadHumanity(petId,view) : (await this.reader.loadEnvelope(petId))?.humanity;
    const state=describeHumanitySnapshot(human??undefined,this.now());
    if (view==='full') return state;
    const {stats,body,sleeping,resting,crying,cryingUntil,collision}=state;
    return {stats,body,sleeping,resting,crying,cryingUntil,collision};
  }
  async prompt(petId: string): Promise<string> { const state = await this.get(petId); return humanityPrompt(state, this.now()); }
  async act(petId: string, action: string, requestId: string): Promise<HumanState> {
    if (!identifier(requestId)) throw new Error('照料操作需要稳定请求标识');
    if (['feed', 'water', 'explore'].includes(action)) throw new Error('该行动必须经真实执行回执');
    return this.apply(petId, (human, now, draft) => {
      const prior = human.canonicalActions?.[requestId];
      if (prior) { if (prior.action !== action || prior.kind !== 'act') throw new Error('照料标识冲突'); return {state:human,result:{...prior.result,state:describeHumanity(human,now),duplicate:true}}; }
      const blocked=healthActionBlock(human,action==='wake'?'body.wake':'care.'+action);
      if(blocked)return {state:human,result:{ok:false,message:blocked}};
      const result = actHumanity(human, action, now,{manualCare:action==='pet'?'complete':''});
      if (!result.ok) return {state:human,result};
      const eventId = `care:${requestId}`, stamp = new Date(now).toISOString();
      if (draft.life.events.some(event => event.eventId === eventId)) throw new Error('照料事件冲突');
      draft.life.events.push({eventId,petId,type:'social.care',source:'user',actorId:'dad',...operatorFields(operatorMode(draft)),occurredAt:stamp,receivedAt:stamp,evidenceLevel:'observed',payload:{action}});
      rebuildRelationships(draft.life);
      const {state: _snapshot, ...recorded} = result;
      const state = result.state; state.canonicalActions = {...human.canonicalActions, [requestId]:{kind:'act',action,result:recorded}};
      return {state,result};
    });
  }
  async react(petId: string, event: string, detail: unknown, requestId: string, observerAuthority: object): Promise<HumanState> {
    if (observerAuthority !== this.#observerAuthority || !identifier(requestId)) throw new Error('观察事件缺少可信来源或标识');
    let startReply:(()=>void)|undefined;
    return this.observeBody(petId, (human, now, draft) => {
      const prior = human.canonicalActions?.[requestId];
      if (prior) { if (prior.kind !== 'react' || prior.event !== event || !equal(prior.detail, detail)) throw new Error('观察标识冲突'); return {state:human,result:human}; }
      if(isUnconscious(human))return {state:human,result:human};
      const state = reactHumanity(human, event, now, detail);
      const stamp=new Date(now).toISOString(), actor=['knock','impact'].includes(event) || ['user-throw','user-drag'].includes((detail as any)?.origin)?'dad':undefined;
      const collisionHurt=event==='collision' && state.collision?.at===now && human.collision?.at!==now;
      const payload:{event:string;detail:unknown;impactReply?:true;feeling?:string;relationshipImpact?:true}={event,detail,...(collisionHurt?{feeling:'撞疼了'}:{})};
      const observation={eventId:'body-observation:'+requestId,petId,type:'body.observed',source:'helper',...(actor?{actorId:actor,...operatorFields(operatorMode(draft))}:{}),occurredAt:stamp,receivedAt:stamp,evidenceLevel:'observed' as const,payload};
      draft.life.events.push(observation);
      const hit=state.cooldowns?.['event-'+event]>now && state.cooldowns?.['event-'+event]!==human.cooldowns?.['event-'+event];
      if(hit && (event==='knock'||event==='collision')){
        if(actor && (event==='knock'||collisionHurt))payload.relationshipImpact=true;
        const contact={...draft,humanity:state};
        recordBodyContact(contact,now,event,detail,observation.eventId);
      }
      if(this.prepareImpact && !isUnconscious(state) && (event==='knock'||event==='collision')){
        startReply=this.prepareImpact(draft,observation);
        if(startReply)observation.payload.impactReply=true;
      }
      state.canonicalActions = {...human.canonicalActions, [requestId]:{kind:'react',event,detail}};
      return {state,result:state};
    },()=>startReply?.());
  }
  /** A helper-authenticated completed parent-feeding animation, not a purchase
   * or an inventory withdrawal. No state change occurs on an interrupted play. */
  async observeParentFeed(petId:string,requestId:string,authority:object):Promise<HumanState> {
    if(authority!==this.#observerAuthority || !identifier(requestId))throw Error('投喂缺少可信观察');
    return this.apply(petId,(human,now,draft)=>{
      const prior=human.canonicalActions?.[requestId];
      if(prior){if(prior.kind!=='parent-feed')throw Error('投喂标识冲突');return {state:human,result:describeHumanity(human,now)};}
      const result=actHumanity(human,'feed',now,{manualCare:'complete'});if(!result.ok)throw Error(result.message||'当前不能喂饭');
      const stamp=new Date(now).toISOString();draft.life.events.push({eventId:'parent-feed:'+requestId,petId,type:'social.care',source:'helper',actorId:'dad',...operatorFields(operatorMode(draft)),occurredAt:stamp,receivedAt:stamp,evidenceLevel:'observed',payload:{action:'feed'}});rebuildRelationships(draft.life);
      const state=result.state;state.canonicalActions={...human.canonicalActions,[requestId]:{kind:'parent-feed'}};
      return {state,result:describeHumanity(state,now)};
    });
  }
  async serviceAct(petId: string, action: string, requestId: string, authority: object): Promise<HumanState> {
    if (authority !== this.#executorAuthority || !['feed','explore'].includes(action) || !identifier(requestId)) throw new Error('生活服务回执无效');
    return this.apply(petId, (human, now) => {
      const previous = human.serviceActions?.[requestId];
      if (previous) { if (previous.action !== action) throw new Error('服务回执标识冲突'); return {state:human,result:{...previous,duplicate:true}}; }
      const result = actHumanity(human, action, now);
      if (!result.ok) return {state:human,result:{ok:false,message:result.message,state:result.state}};
      const state = result.state; state.serviceActions = {...human.serviceActions,[requestId]:{ok:true,at:now,action}};
      return {state,result:{ok:true,state}};
    });
  }
  async exertLabor(petId: string, requestId: string, seconds: number, intensity: number, authority: object): Promise<HumanState> {
    if (authority !== this.#executorAuthority || !/^labor-effort:[a-zA-Z0-9:-]{8,140}$/.test(requestId) || !Number.isFinite(seconds) || seconds < 0 || seconds > 30 || !Number.isFinite(intensity) || intensity < 1 || intensity > 1.7) throw new Error('搬运消耗回执无效');
    return this.apply(petId, (human, now) => {
      const previous = human.serviceActions?.[requestId];
      if (previous) { if (previous.action !== 'labor-effort' || previous.seconds !== seconds || previous.intensity !== intensity) throw new Error('搬运回执标识冲突'); return {state:human,result:{...previous,duplicate:true}}; }
      const state = advanceHumanity(human, now), effort = seconds * intensity;
      state.stats.stamina = clamp(state.stats.stamina - effort * .08); state.stats.energy = clamp(state.stats.energy - effort * .045); state.stats.satiety = clamp(state.stats.satiety - effort * .015);
      const result = {ok:true,at:now,action:'labor-effort',seconds,intensity};
      state.serviceActions = {...human.serviceActions,[requestId]:result}; return {state,result};
    });
  }
  async adjust(petId:string, patch:unknown, requestId:string, expectedRevision:number,
    options:{health?:unknown; reason?:unknown}={}):Promise<HumanState> {
    if(!identifier(requestId))throw Error('调整需要稳定请求标识');
    const healthPatch=validateBodyHealthPatch(options.health);
    const hasHealth=Object.keys(healthPatch).length>0;
    const reason=bodyAdjustmentReason(options.reason);
    if(hasHealth&&!reason)throw Error('请填写身体部位或器官变化的原因');
    const stats=patch===undefined&&hasHealth?{}:patch;
    if(!stats||typeof stats!=='object'||Array.isArray(stats))throw Error('请提交有效的身体指标');
    const statPatch=stats as Record<string,number>;

    return this.apply(petId,(human,now,draft)=>{
      const prior=human.canonicalActions?.[requestId];
      if(prior){
        if(prior.kind!=='adjust'||!sameAdjustmentPatch(prior.patch??{},statPatch)||
          !sameAdjustmentPatch(prior.health??{},healthPatch)||(prior.reason??'')!==reason)throw Error('调整标识冲突');
        return {state:human,result:{ok:true,state:describeHumanity(human,now),duplicate:true}};
      }

      const eventId='body-adjust:'+requestId;
      const body=hasHealth?advanceHumanity(human,now):human;
      const healthEvents:CanonicalEnvelope['life']['events']=[];
      const changes=hasHealth?adjustBodyHealth({petId,humanity:body,life:{events:healthEvents}},now,healthPatch,reason,eventId):[];
      const injuryPain=changes.reduce((pain,{before,after})=>after<before?
        Math.max(pain,before-after,after===0?90:after<=20?70:0):pain,0);
      const appliedPatch={...statPatch};
      if(!Object.hasOwn(statPatch,'pain')&&injuryPain>body.stats.pain)appliedPatch.pain=injuryPain;

      const receipt={kind:'adjust',patch:statPatch,...(hasHealth?{health:healthPatch}:{}),...(reason?{reason}:{})};
      if(hasHealth&&!changes.length&&!Object.keys(statPatch).length){
        if(expectedRevision!==(human.adjustmentRevision||0))throw Error('另一处已经调整了状态，请读取当前值后再试');
        body.canonicalActions={...human.canonicalActions,[requestId]:receipt};
        draft.life.events.push(...healthEvents);
        return {state:body,result:{ok:true,changed:false,message:'没有需要保存的身体调整',state:describeHumanity(body,now)}};
      }
      const result=adjustHumanity(body,appliedPatch,requestId,expectedRevision,now,{knownCause:!!reason,healthChanges:changes.length>0});
      if(!result.ok)return {state:human,result:{...result,state:describeHumanity(human,now)}};
      result.state.canonicalActions={...human.canonicalActions,[requestId]:receipt};
      if(!result.changed&&reason){
        draft.life.events.push(...healthEvents);
        return {state:result.state,result:{...result,message:'没有需要保存的身体调整'}};
      }

      const stamp=new Date(now).toISOString();
      const readings=changes.map(({label,before,after})=>label+' '+Math.round(before*100)/100+' → '+after).join('、');
      const pain=result.state.stats.pain as number;
      const description=reason?reason+(readings?'。'+readings:'')+
        (pain>body.stats.pain?'。当时的痛苦度升到 '+Math.round(pain):''):undefined;
      draft.life.events.push({eventId,petId,type:'body.adjusted',source:'user',actorId:'dad',occurredAt:stamp,receivedAt:stamp,
        evidenceLevel:'observed',payload:{patch:appliedPatch,...(changes.length?{health:changes}:{}),...(description?{reason,description,pain}:{})}},
        ...healthEvents);
      if(description)draft.life.memories.push({id:'body-experience:'+requestId,kind:'autobiographical',content:description,
        sourceIds:[eventId],evidenceLevel:'observed',valid:true,createdAt:stamp});
      return {state:result.state,result:{...result,...(description?{message:'身体调整与经历已保存'}:{})}};
    });
  }
  async painThought(petId: string, collisionAt: number, interactionAt: number, thought: string, cryingUntil: number): Promise<HumanState | null> {
    if (typeof thought !== 'string' || thought.length > 2000) throw new Error('身体感受无效');
    return this.apply(petId, (human, now) => {
      const state = advanceHumanity(human, now);
      if (state.collision?.at !== collisionAt || state.lastInteraction !== interactionAt || state.cryingUntil !== cryingUntil) return {state:human,result:null};
      state.lastThought = thought; return {state,result:describeHumanity(state, now)};
    });
  }
  /** Only a trusted helper observation can establish or clear a grip. A ready
   * acknowledgement without an explicit released observation is insufficient. */
  async observeRestraint(petId: string, observation: {requestId:string; helperReady:boolean; restrained:boolean; observedAt:number}, authority: object): Promise<HumanState> {
    if (authority !== this.#observerAuthority || !identifier(observation.requestId) || typeof observation.helperReady !== 'boolean' || typeof observation.restrained !== 'boolean' || !Number.isFinite(observation.observedAt) || (!observation.helperReady && !observation.restrained)) throw new Error('缺少可信的身体抓取观测');
    return this.observeBody(petId, (human, now) => {
      if (observation.observedAt > now || observation.observedAt < (human.restraintObservedAt ?? 0)) throw new Error('抓取观测已过期');
      const previous = human.canonicalActions?.[observation.requestId];
      if (previous) { if (previous.kind !== 'restraint' || !equal(previous.observation,observation)) throw new Error('抓取观测标识冲突'); return {state:human,result:human}; }
      if (observation.observedAt > now || observation.observedAt < (human.restraintObservedAt ?? 0)) throw new Error('抓取观测已过期');
      const state = advanceHumanity(human, now); state.helperReady=observation.helperReady; state.restrained = observation.restrained; state.restraintObservedAt = observation.observedAt;
      state.canonicalActions = {...human.canonicalActions,[observation.requestId]:{kind:'restraint',observation}};
      return {state,result:state};
    });
  }
}
