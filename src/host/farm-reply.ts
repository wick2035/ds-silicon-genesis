import type {CanonicalEnvelope} from '../storage/postgres.js';
import {farmDay,farmFacts,farmVisit,type FarmOperation} from './farm.js';

export const farmTopic = /稻田|田里|水稻|稻苗|秧苗|种子|播种|下种|种地|种米|插秧|浇水|施肥|施.{0,3}肥|收割|农活|进田|田边/u;
const farmFollowup = /水够|还要浇|还差.{0,8}次|(?:有没有|刚才|怎么|又|还|已经)种|种(?:好|完|上|下|了|没)|种没|浇了|施了.{0,4}肥/u;
export const farmDiscussion = (question:string,reply='') =>
  farmTopic.test(question+' '+reply) || farmFollowup.test(question+' '+reply);
const workText:Record<FarmOperation,string> = {plant:'已播种',water:'已浇水',fertilize:'已施肥',harvest:'已收割'};

export function farmReplyEvidence(envelope:CanonicalEnvelope, userEventId:string, now=Date.now()) {
  const {actions,events,invalidSources,receipts}=envelope.life;
  const valid=(id:string)=>!Object.hasOwn(invalidSources,id);
  const field=farmFacts(envelope,now);
  const crop=(envelope.legacy.farm as {crop?:{id:string;daySources?:string[]}}|undefined)?.crop;
  const visits=events.filter(event=>event.type==='interaction.farm'&&event.evidenceLevel==='observed'&&
    ['helper','host'].includes(event.source)&&valid(event.eventId)&&Date.parse(event.occurredAt)<=now)
    .slice(-6).map(event=>({id:'farm:visit:'+event.eventId,at:event.occurredAt,detail:event.payload,sourceIds:[event.eventId]}));
  const current=field && field.date===farmDay(now) && valid(field.weatherEventId)
    ? {id:'farm:field',facts:{...field,inside:!!farmVisit(envelope)},sourceIds:[field.weatherEventId,...(crop?.daySources??[]).filter(valid)]}
    : null;
  const entries=(actions??[]).filter(action=>['farm.tend','farm.buy-seeds'].includes(action.actionType) &&
    action.status==='COMPLETED' && action.receiptId && valid(action.receiptId) && action.sourceIds.every(valid));
  const outcomes=[...new Set([...entries.slice(-8),...entries.filter(action=>action.id===crop?.id||action.sourceIds.includes(userEventId))])].flatMap(action=>{
    const receipt=receipts.find(r=>r.receiptId===action.receiptId&&r.actionId===action.id&&r.status==='COMPLETED');
    const receiptEvent=receipt&&events.find(e=>['action.receipt','action.reconciled'].includes(e.type)&&e.causationId===receipt.receiptId&&valid(e.eventId));
    if(!receiptEvent)return [];
    const event=events.find(e=>e.eventId==='farm-tended:'+action.id&&e.type==='farm.tended'&&e.source==='executor'&&valid(e.eventId));
    const detail=event?.payload as {operation?:FarmOperation;seasonId?:string;bowls?:number;sourceIds?:string[]}|undefined;
    const purchase=events.find(e=>e.eventId==='finance:'+action.id&&e.type==='wallet.spend'&&valid(e.eventId));
    const money=purchase?.payload as {kind?:string;count?:number;amount?:number}|undefined;
    const paid=money?.kind==='farm-seeds'&&typeof money.count==='number'&&typeof money.amount==='number'&&purchase
      ? {count:money.count,amount:money.amount,sourceId:purchase.eventId}:null;
    const operation=detail?.operation;
    if(action.actionType==='farm.tend'&&(!event||!operation||!Object.hasOwn(workText,operation)||
      action.parameters.operation!==operation||!detail.sourceIds?.includes(receiptEvent.eventId)))return [];
    if(action.actionType==='farm.buy-seeds'&&!paid)return [];
    return [{id:'farm:outcome:'+action.id,at:receipt.occurredAt,operation:operation??'buy-seeds' as const,
      seasonId:detail?.seasonId,bowls:detail?.bowls,paid:paid&&{count:paid.count,amount:paid.amount},
      sameTurn:action.sourceIds.includes(userEventId),sourceIds:[receiptEvent.eventId,...(event?[event.eventId]:[]),...(paid?[paid.sourceId]:[])]}];
  });
  return {current,outcomes,visits};
}

/** Recover a committed action if the answer fails after execution. */
export function completedFarmStatus(envelope:CanonicalEnvelope,userEventId:string) {
  if(Object.hasOwn(envelope.life.invalidSources,userEventId))return;
  const completed=farmReplyEvidence(envelope,userEventId).outcomes.filter(item=>item.sameTurn);
  if(!completed.length)return;
  const actions=completed.map(({operation})=>operation==='buy-seeds'?'已购买种子':workText[operation]);
  return {text:'稻田执行状态：'+actions.join('、')+'。',sourceIds:[...new Set([userEventId,...completed.flatMap(item=>item.sourceIds)])]};
}
