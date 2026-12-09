import type {LifeAction} from '../kernel/types.js';
import type {CanonicalEnvelope} from '../storage/postgres.js';

export type AutonomousCallRef={day:string;id:string};
export type ActivityRef={kind:'action'|'moment'|'plan'|'work-state'|'work-trip';id:string};
type ActivityOutcome={status:'completed'|'pending'|'interrupted'|'failed'|'none'|'unknown';label?:string};
type CallDetail={id:string;status:string;activityRefs?:ActivityRef[]};

export function linkAutonomousActivity(draft:CanonicalEnvelope,calls:readonly AutonomousCallRef[],ref:ActivityRef):void {
  const usage=(draft.legacy as Record<string,any>).usage;
  for(const call of calls){
    const item=(usage?.[call.day]?.callDetails as CallDetail[]|undefined)?.find(detail=>detail.id===call.id);
    if(item?.activityRefs&&!item.activityRefs.some(existing=>existing.kind===ref.kind&&existing.id===ref.id))
      item.activityRefs.push(ref);
  }
}

const bodyLabels:Record<string,string>={walk:'散步',run:'小跑',daze:'发呆',play:'玩玩具车',cube:'玩魔方',
  juggle:'抛球',dance:'摇摆',hum:'哼歌',stretch:'伸懒腰',bubble:'吹泡泡',look:'观察'};
const actionLabels:Record<string,string>={'qq.send':'QQ群发言','self.express':'桌面发言','image.observe':'观察图片',
  'learning.observe':'联网学习','farm.tend':'照料稻田','farm.buy-seeds':'买种子','service.buy-rice':'买饭',
  'service.eat-rice':'吃饭','service.cook-rice':'煮饭','service.sweet':'吃甜食','care.water':'喝水',
  'body.sleep':'休息','work.enter':'进工地','work.begin':'开工','work.stop':'停工','work.leave':'离开工地'};

function actionOutcome(action:LifeAction):ActivityOutcome {
  const label=action.actionType==='body.activity'?bodyLabels[String(action.parameters.activity)]??'桌面活动':
    actionLabels[action.actionType]??'行动';
  const status:ActivityOutcome['status']=action.status==='COMPLETED'?'completed':action.status==='CANCELLED'?'interrupted':
    action.status==='FAILED'?'failed':action.status==='UNKNOWN'?'unknown':'pending';
  return {status,label};
}

export function autonomousUsageProjection(life?:CanonicalEnvelope['life'],currentWorkDecision?:string) {
  const actions=new Map(life?.actions?.map(action=>[action.id,action]));
  const events=new Map(life?.events?.map(event=>[event.eventId,event]));
  const plans=new Map(life?.cognitivePlans?.map(plan=>[plan.id,plan]));
  const trips=new Map(life?.observations?.filter(observation=>observation.id.startsWith('work-sample:'))
    .map(observation=>[observation.id.slice('work-sample:'.length),observation]));
  const resolve=(ref:ActivityRef):ActivityOutcome=>{
    if(ref.kind==='action'){
      const action=actions.get(ref.id);
      return action?actionOutcome(action):{status:'unknown'};
    }
    if(ref.kind==='plan'){
      const plan=plans.get(ref.id),first=plan?.steps[0];
      const action=first?.actionId&&actions.get(first.actionId);
      return action?actionOutcome(action):{status:plan?.status==='active'?'pending':'interrupted',label:'计划首步'};
    }
    if(ref.kind==='work-trip'){
      const observed=trips.get(ref.id);
      const evidenceId=observed?.sourceIds.find(id=>id!==ref.id);
      const evidence=evidenceId?events.get(evidenceId):undefined;
      const receipt=evidence?.payload as {status?:string;actionType?:string}|undefined;
      const confirmed=receipt?.status==='COMPLETED'&&receipt.actionType==='labor.step';
      const status=confirmed?'completed':evidence?.type==='labor.exhausted'?'interrupted':
        currentWorkDecision===ref.id?'pending':events.has(ref.id)?'interrupted':'unknown';
      return {status,label:'继续搬砖'};
    }
    const event=events.get(ref.id);
    const work=event?.payload as {choice?:string;recovered?:boolean}|undefined;
    const label=ref.kind==='moment'?'发表说说':work?.choice==='continue'?'恢复搬砖':
      work?.recovered?'继续休息':'停工休息';
    return {status:event?'completed':'unknown',label};
  };
  return (detail:CallDetail):ActivityOutcome|undefined=>{
    if(!Array.isArray(detail.activityRefs))return undefined;
    const outcomes=detail.activityRefs.map(resolve);
    return outcomes.find(item=>item.status==='completed')??outcomes.at(-1)??
      {status:detail.status==='started'?'pending':'none'};
  };
}
