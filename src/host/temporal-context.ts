import {operatorName} from '../kernel/operator-presence.js';
import type {CanonicalEnvelope} from '../storage/postgres.js';
import {companionTime} from './companion-personality.js';

const localTime=new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Hong_Kong',dateStyle:'short',timeStyle:'medium'});
const timelineActions=new Set(['body.sleep','body.wake','service.eat-rice','care.feed','care.water','body.activity','labor.step']);

/** Small, independently budgeted timeline of observed events and confirmed actions. */
export function temporalContext(envelope:Readonly<CanonicalEnvelope>, now=Date.now(), excludeIds:string[]=[]) {
  const life=envelope.life, invalid=life.invalidSources??{};
  const live=(id:string)=>!Object.hasOwn(invalid,id);
  const stamp=(at:string)=>({at,localTime:localTime.format(Date.parse(at)),ageSeconds:Math.floor((now-Date.parse(at))/1000)});
  const validTime=(at:string)=>Number.isFinite(Date.parse(at))&&Date.parse(at)<=now;
  const events=(life.events??[]).filter(e=>live(e.eventId)&&(!e.causationId||live(e.causationId))&&validTime(e.occurredAt));
  const evidence=new Set(events.filter(e=>e.type==='action.receipt').map(e=>e.causationId));
  const receipts=new Map<string,Map<string,(typeof life.receipts)[number]>>();
  for(const receipt of life.receipts??[]){
    if(receipt.status!=='COMPLETED'||!evidence.has(receipt.receiptId)||!live(receipt.receiptId)||!validTime(receipt.occurredAt))continue;
    let byId=receipts.get(receipt.actionId);
    if(!byId){byId=new Map();receipts.set(receipt.actionId,byId);}
    if(!byId.has(receipt.receiptId))byId.set(receipt.receiptId,receipt);
  }
  const actions=(life.actions??[]).flatMap(a=>{
    if(a.status!=='COMPLETED'||!timelineActions.has(a.actionType)||!a.receiptId||!(a.sourceIds??[]).every(live))return [];
    const r=receipts.get(a.id)?.get(a.receiptId);
    if(!r)return [];
    return [{type:a.actionType,...stamp(r.occurredAt),...(a.actionType==='body.sleep'?{mode:a.parameters?.mode==='nap'?'nap':'sleep'}:{})}];
  }).sort((a,b)=>Date.parse(a.at)-Date.parse(b.at));
  const transitions=actions.filter(a=>a.type==='body.sleep'||a.type==='body.wake');
  const wake=[...transitions].reverse().find(a=>a.type==='body.wake');
  const beforeWake=wake?transitions.filter(a=>Date.parse(a.at)<Date.parse(wake.at)).at(-1):undefined;
  const rest=beforeWake?.type==='body.sleep'?beforeWake:undefined;
  const recentEvents=events.filter(e=>['social.care','body.meal','interaction.worksite','interaction.operation','body.observed'].includes(e.type))
    .sort((a,b)=>Date.parse(a.occurredAt)-Date.parse(b.occurredAt)).slice(-8)
    .map(e=>({type:e.type,...stamp(e.occurredAt),actor:e.roleplayActor?operatorName(e):e.actorId??null,detail:JSON.stringify(e.payload)?.slice(0,300)??''}));
  return {clock:companionTime(envelope,now,excludeIds),
    lastConfirmedWake:wake??null,lastRestBeforeWake:rest??null,
    lastRestDurationSeconds:wake&&rest?Math.floor((Date.parse(wake.at)-Date.parse(rest.at))/1000):null,
    recentConfirmedActions:actions.slice(-6),recentEvents};
}

export const TEMPORAL_RULES='时间线的 localTime 是香港时间，ageSeconds 是距此刻的秒数；按发生时间和间隔理解对话及行为。问爸爸上次什么时候说话，用 clock.lastOwnerMessageLocalTime 给出香港日期和时分秒；问隔了多久，可直接用精确到秒的 clock.exactGapDescription。两者都已排除本轮消息。lastConfirmedWake 是最近确认醒来，lastRestDurationSeconds 仅是与前一次已确认入睡之间的间隔；不能推断期间一直睡着，也不能把更早的醒来当成现在的状态。近期事件按真实来源归因，喂饭、吃饭与饱腹是不同事实；过去发生过不等于刚发生或现在正在发生。记录缺失、失败或未确认时不猜。';
