import {randomUUID} from 'node:crypto';
import {lifeDay} from '../kernel/goal-lifecycle.js';
import type {LifeEvent,LifeState,PracticeAction} from '../kernel/types.js';
import {experienceProvenance} from '../kernel/experience-provenance.js';
import type {CanonicalEnvelope} from '../storage/postgres.js';

const practices:Record<PracticeAction,{title:string;description:string;evidence:readonly string[]}> = {
  'service.cook-rice':{title:'为下一餐备饭',description:'有生米、锅空且身体允许时，考虑为下一餐煮饭。',
    evidence:['service.buy-rice','service.cook-rice','service.eat-rice']},
  'farm.tend':{title:'按天气照料稻田',description:'结合当天雨量、照料进度和身体状况，决定是否下田。',
    evidence:['farm.tend']},
  'farm.buy-seeds':{title:'分次攒够一季的种子',description:'留足眼下饭钱后，再按能负担的数量分次买种。',
    evidence:['farm.buy-seeds','farm.tend']},
};

export const PRACTICE_RULE='可同时提出一项愿意在以后继续尝试的办法。返回 practice:null 或 practice:{"actionType":"service.cook-rice|farm.tend|farm.buy-seeds","sources":["材料编号","不同日的材料编号"]}。practiceEvidence 给出过去七天的真实执行结果或已记录的失败。选择相同主题、香港时间不同日期的至少两条依据。没有足够经历、暂时不想试或已有相同念想则写 null。目标需要后续不同日的完成回执；这次的历史依据不计为进度。';

export const isPracticeAction=(value:unknown):value is PracticeAction=>typeof value==='string'&&Object.hasOwn(practices,value);

export function practiceEvidence(state:Pick<LifeState,'events'|'actions'|'receipts'|'invalidSources'>,now:number) {
  const valid=(id:string)=>!Object.hasOwn(state.invalidSources,id);
  const actions=new Map(state.actions.filter(action=>action.sourceIds.every(valid)).map(action=>[action.id,action]));
  const receipts=new Map(state.receipts.filter(receipt=>valid(receipt.receiptId)).map(receipt=>[receipt.receiptId,receipt]));
  const eligible=Object.keys(practices) as PracticeAction[];
  const rows=new Map<string,{id:string;at:string;actionType:string;status:string;reason?:string;supports:PracticeAction[]}>();
  for(let index=state.events.length-1;index>=0;index--){
    const event=state.events[index],at=Date.parse(event.occurredAt);
    if(!['action.cancelled','action.receipt','action.reconciled'].includes(event.type)||!Number.isFinite(at)||
      at>now||now-at>=7*86_400_000||!valid(event.eventId)||experienceProvenance(event)!=='observed')continue;
    const payload=event.payload as {actionId?:string;reason?:unknown}|undefined;
    const action=payload?.actionId&&actions.get(payload.actionId);
    if(!action)continue;
    const supports=eligible.filter(type=>practices[type].evidence.includes(action.actionType));
    if(!supports.length)continue;
    const receipt=event.causationId&&receipts.get(event.causationId);
    const status=event.type==='action.cancelled'&&event.source==='coordinator'?'CANCELLED':
      receipt&&receipt.actionId===action.id?receipt.status:null;
    if(!status||status==='UNKNOWN')continue;
    const detail=receipt?receipt.details.reason:payload?.reason;
    const key=JSON.stringify([lifeDay.format(at),action.actionType,status]);
    if(!rows.has(key))rows.set(key,{id:event.eventId,at:event.occurredAt,actionType:action.actionType,status,supports,
      ...(typeof detail==='string'?{reason:detail.slice(0,160)}:{})});
  }
  return [...rows.values()].slice(0,30);
}

export type ReflectionPractice={actionType:PracticeAction;sources:string[]};

export function storeReflectionPractice(draft:CanonicalEnvelope,practice:ReflectionPractice,reflection:LifeEvent,now:number):void {
  const life=draft.life,choice=practices[practice.actionType];
  if(life.goals.some(goal=>goal.completion?.type==='practice'&&goal.completion.actionType===practice.actionType&&
    goal.sourceIds.every(id=>!Object.hasOwn(life.invalidSources,id))))return;
  const evidence=practiceEvidence(life,now),byId=new Map(evidence.map(e=>[e.id,e]));
  const used=practice.sources.map(id=>byId.get(id));
  if(used.some(e=>!e?.supports.includes(practice.actionType))||
    new Set(used.map(e=>lifeDay.format(Date.parse(e!.at)))).size<2)return;
  const id='practice:'+randomUUID(),eventId='goal-created:'+id,at=reflection.occurredAt;
  const sourceIds=[...new Set([...practice.sources,reflection.eventId])];
  life.events.push({eventId,petId:draft.petId,type:'goal.created',source:'model',occurredAt:at,receivedAt:at,
    evidenceLevel:'inferred',payload:{goalId:id,description:choice.description,sourceIds}});
  life.goals.push({id,title:choice.title,kind:'self-directed',priority:35,urgency:5,status:'active',
    completion:{type:'practice',actionType:practice.actionType,description:choice.description},sourceIds:[...sourceIds,eventId]});
}
