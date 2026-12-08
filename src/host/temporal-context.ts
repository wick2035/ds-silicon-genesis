import {operatorName} from '../kernel/operator-presence.js';
import type {CanonicalEnvelope} from '../storage/postgres.js';
import {companionTime} from './companion-personality.js';

const localTime=new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Hong_Kong',dateStyle:'short',timeStyle:'medium'});
const mealActions=new Set(['service.eat-rice','care.feed']);
const timelineActions=new Set(['body.sleep','body.wake','care.water','body.activity','labor.step',...mealActions]);
const withinTime=(at:string,now:number)=>Number.isFinite(Date.parse(at))&&Date.parse(at)<=now;
const stamp=(at:string,now:number)=>({at,localTime:localTime.format(Date.parse(at)),ageSeconds:Math.floor((now-Date.parse(at))/1000)});

function recordedTimeline(life:CanonicalEnvelope['life'],now:number,types:Set<string>) {
  const live=(id:string)=>!Object.hasOwn(life.invalidSources??{},id);
  const events=(life.events??[]).filter(e=>live(e.eventId)&&(!e.causationId||live(e.causationId))&&withinTime(e.occurredAt,now));
  const evidence=new Map(events.filter(e=>e.type==='action.receipt').map(e=>[e.causationId,e.eventId]));
  const receipts=new Map((life.receipts??[]).filter(r=>evidence.has(r.receiptId)&&withinTime(r.occurredAt,now))
    .map(r=>[r.receiptId,r]));
  const records=(life.actions??[]).flatMap(action=>{
    if(!types.has(action.actionType)||!action.receiptId||!(action.sourceIds??[]).every(live))return [];
    const receipt=receipts.get(action.receiptId);
    const sourceId=evidence.get(action.receiptId);
    return receipt&&sourceId&&receipt.actionId===action.id&&receipt.status===action.status?[{action,receipt,sourceId}]:[];
  }).sort((a,b)=>Date.parse(a.receipt.occurredAt)-Date.parse(b.receipt.occurredAt));
  return {events,records};
}

export function mealHistory(envelope:CanonicalEnvelope,now=Date.now()) {
  const minutes=30;
  const {records}=recordedTimeline(envelope.life,now,mealActions);
  const recent=records.filter(({receipt})=>now-Date.parse(receipt.occurredAt)<=minutes*60000);
  const completed=recent.filter(({receipt})=>receipt.status==='COMPLETED');
  const cancelled=recent.filter(({receipt})=>receipt.status==='CANCELLED');
  const completedAt=completed.at(-1)?.receipt.occurredAt, cancelledAt=cancelled.at(-1)?.receipt.occurredAt;
  const satiety=(envelope.humanity as {stats?:{satiety?:unknown}}).stats?.satiety;
  return {sourceIds:[...completed,...cancelled].map(record=>record.sourceId),
    facts:{minutes,completed:completed.length,latestCompleted:completedAt?stamp(completedAt,now):null,
      cancelled:cancelled.length,latestCancelled:cancelledAt?stamp(cancelledAt,now):null,
      confirmedRiceBowls:completed.filter(({action,receipt})=>action.actionType==='service.eat-rice'&&
        typeof action.parameters?.itemId==='string'&&receipt.details?.itemId===action.parameters.itemId).length,
      satiety:typeof satiety==='number'&&Number.isFinite(satiety)?satiety:null}};
}

/** Small, independently budgeted timeline of observed events and confirmed actions. */
export function temporalContext(envelope:Readonly<CanonicalEnvelope>, now=Date.now(), excludeIds:string[]=[]) {
  const {events,records}=recordedTimeline(envelope.life,now,timelineActions);
  const actions=records.filter(({receipt})=>receipt.status==='COMPLETED').map(({action,receipt})=>({
    type:action.actionType,...stamp(receipt.occurredAt,now),
    ...(action.actionType==='body.sleep'?{mode:action.parameters?.mode==='nap'?'nap':'sleep'}:{})
  }));
  const transitions=actions.filter(a=>a.type==='body.sleep'||a.type==='body.wake');
  const wake=[...transitions].reverse().find(a=>a.type==='body.wake');
  const beforeWake=wake?transitions.filter(a=>Date.parse(a.at)<Date.parse(wake.at)).at(-1):undefined;
  const rest=beforeWake?.type==='body.sleep'?beforeWake:undefined;
  const recentEvents=events.filter(e=>['social.care','body.meal','interaction.worksite','interaction.operation','body.observed'].includes(e.type))
    .sort((a,b)=>Date.parse(a.occurredAt)-Date.parse(b.occurredAt)).slice(-8)
    .map(e=>({type:e.type,...stamp(e.occurredAt,now),actor:e.roleplayActor?operatorName(e):e.actorId??null,detail:JSON.stringify(e.payload)?.slice(0,300)??''}));
  return {clock:companionTime(envelope,now,excludeIds),
    lastConfirmedWake:wake??null,lastRestBeforeWake:rest??null,
    lastRestDurationSeconds:wake&&rest?Math.floor((Date.parse(wake.at)-Date.parse(rest.at))/1000):null,
    recentConfirmedActions:actions.slice(-6),recentEvents};
}

export const TEMPORAL_RULES='时间线的 localTime 是香港时间，ageSeconds 是距此刻的秒数；按发生时间和间隔理解对话及行为。问爸爸上次什么时候说话，用 clock.lastOwnerMessageLocalTime 给出香港日期和时分秒；问隔了多久，可直接用精确到秒的 clock.exactGapDescription。两者都已排除本轮消息。lastConfirmedWake 是最近确认醒来，lastRestDurationSeconds 仅是与前一次已确认入睡之间的间隔；不能推断期间一直睡着，也不能把更早的醒来当成现在的状态。近期事件按真实来源归因，喂饭、吃饭与饱腹是不同事实；过去发生过不等于刚发生或现在正在发生。记录缺失、失败或未确认时不猜。';
