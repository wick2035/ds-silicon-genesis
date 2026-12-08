import {randomUUID} from 'node:crypto';
import type {LifeState,Goal,LifeAction} from './types.js';
const active=(s:Pick<LifeState,'invalidSources'>,id:string)=>!Object.hasOwn(s.invalidSources,id);
export const lifeDay = new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Hong_Kong',year:'numeric',month:'2-digit',day:'2-digit'});

export function goalConditions(s:LifeState, balance?:number):string {
 const {body,constraints,legacyContext}=s;
 const companion=legacyContext?.companion as {wallet?:{balance?:number}}|undefined;
 return JSON.stringify([body.sleeping,body.restrained,body.injured,body.stamina>=40,body.pain>=50,
  constraints.remainingBudget>0,constraints.permissions.slice().sort(),constraints.capabilities.filter(c=>c.enabled).map(c=>c.name).sort(),
  Math.floor((balance??companion?.wallet?.balance??0)/20)]);
}

export function goalsDueForReview(s:LifeState,now=Date.now(),balance?:number):Goal[] {
 const sources=new Map(s.events.map(e=>[e.eventId,e.occurredAt]));
 const due=s.goals.filter(g=>g.status==='deferred'&&!g.mergedInto&&g.sourceIds.length
  &&g.sourceIds.every(id=>active(s,id)&&sources.has(id))
  &&(!g.parentId||s.goals.some(parent=>parent.id===g.parentId&&parent.status==='active')));
 const conditions=goalConditions(s,balance);
 const firstSource=(g:Goal)=>g.sourceIds.map(id=>sources.get(id)!).sort()[0];
 const legacy=s.legacyGoalReviewDay===lifeDay.format(now)?undefined:due.filter(g=>!g.review)
  .sort((a,b)=>firstSource(a).localeCompare(firstSource(b))||a.id.localeCompare(b.id))[0];
 return [...(legacy?[legacy]:[]),...due.filter(g=>g.review&&(Date.parse(g.review.at)<=now||g.review.conditions!==conditions))].slice(0,5);
}

export function reviewGoal(s:LifeState,input:{goalId:string;decision:'resume'|'defer'|'abandon';reason:string;hours?:number},now:number,balance?:number):void {
 const goal=s.goals.find(g=>g.id===input.goalId);
 const due=goalsDueForReview(s,now,balance);
 if(!goal||!(goal.status==='active'||due.some(g=>g.id===goal.id))||!goal.sourceIds.every(id=>active(s,id)))throw Error('目标暂不可复核');
 if(goal.status==='deferred'&&!goal.review)s.legacyGoalReviewDay=lifeDay.format(now);
 goal.status={resume:'active',defer:'deferred',abandon:'abandoned'}[input.decision] as Goal['status'];
 goal.review={at:new Date(now+(input.hours??24)*3600000).toISOString(),reason:input.reason,conditions:goalConditions(s,balance)};
 for(const plan of s.cognitivePlans??[]){
  if(plan.goalId!==goal.id||!['active','paused'].includes(plan.status))continue;
  setGoalPlanStatus(plan,goal.status);
  plan.reviewReason=input.reason;
 }
 const at=new Date(now).toISOString();
 s.events.push({eventId:'goal-reviewed:'+randomUUID(),petId:s.petId,type:'goal.reviewed',source:'model',occurredAt:at,receivedAt:at,
  evidenceLevel:'inferred',payload:{goalId:goal.id,decision:input.decision,description:input.reason,sourceIds:[...goal.sourceIds]}});
}

export function setGoalPlanStatus(plan:NonNullable<LifeState['cognitivePlans']>[number], status:Goal['status']):void {
 if(status==='abandoned'){plan.status='abandoned';return;}
 if(status==='paused'||status==='deferred'){plan.status='paused';return;}
 if(status==='active'){
  plan.status=plan.steps.some(step=>step.status==='failed')?'failed':
    plan.steps.every(step=>step.status==='completed')?'completed':'active';
 }
}

export function invalidatePlans(s:LifeState):void {
 for(const plan of s.cognitivePlans??[]){
  if(!['active','paused'].includes(plan.status)||plan.sourceIds.every(id=>active(s,id)))continue;
  plan.status='failed';
  plan.reviewReason='计划的依据已变更，等待重新规划';
 }
}

export function goalIsRunnable(s:Pick<LifeState,'goals'|'invalidSources'>,id?:string):boolean {
 if(!id)return true;
 const visited=new Set<string>();
 while(id){
  if(visited.has(id))return false;
  visited.add(id);
  const goal:Goal|undefined=s.goals.find(g=>g.id===id);
  if(!goal||goal.status!=='active'||!goal.sourceIds.every(source=>active(s,source)))return false;
  id=goal.parentId;
 }
 return true;
}

export function growResearchInterest(s:LifeState,goalId:string):void {
 const goal=s.goals.find(g=>g.id===goalId);
 if(!goal?.research||!s.selfModel)return;
 const actions=new Set(s.actions.filter(a=>a.goalId===goalId&&a.autonomous&&a.actionType==='learning.observe'&&
   a.sourceIds.every(id=>active(s,id))).map(a=>a.id));
 const receipts=new Set(s.receipts.filter(r=>actions.has(r.actionId)&&r.status==='COMPLETED').map(r=>r.receiptId));
 const evidence=s.events.filter(e=>e.causationId&&receipts.has(e.causationId)&&active(s,e.eventId));
 if(new Set(evidence.map(e=>lifeDay.format(Date.parse(e.occurredAt)))).size<2)return;
 const id='interest-goal:'+goalId;
 if(s.selfModel.interests.some(i=>i.id.startsWith(id+':')&&i.valid))return;
 s.selfModel.interests.push({id:id+':'+evidence.at(-1)!.eventId,label:goal.title,value:'我曾在不同日子主动查找这个问题的资料。',
   sourceIds:[...new Set([...goal.sourceIds,...evidence.map(e=>e.eventId)])],valid:true});
}

function rememberMilestone(s:LifeState,goal:Goal,eventId:string):void {
 if(!s.selfModel)return;
 const id='milestone:'+goal.id;
 if(s.selfModel.autobiography.some(m=>m.id===id))return;
 s.selfModel.autobiography.push({id,label:goal.title,value:'我完成了这个目标。',sourceIds:[...new Set([...goal.sourceIds,eventId])],valid:true});
}

export function completeStages(s:LifeState,goal:Goal,eventId:string):void {
 let parent=s.goals.find(g=>g.id===goal.parentId);
 while(parent?.status==='active'&&parent.completion?.type==='stages'){
  const children=s.goals.filter(g=>g.parentId===parent!.id&&!g.mergedInto);
  if(children.length!==(parent.completion.count??2)||children.some(g=>g.status!=='completed'||!g.sourceIds.every(id=>active(s,id))))break;
  parent.status='completed';
  parent.sourceIds=[...new Set([...parent.sourceIds,eventId,...children.flatMap(g=>g.sourceIds)])];
  rememberMilestone(s,parent,eventId);
  parent=s.goals.find(g=>g.id===parent!.parentId);
 }
}
function practiceDays(s:Pick<LifeState,'actions'|'receipts'|'events'|'invalidSources'>,goal:Goal) {
 const sources=new Set(goal.sourceIds),completion=goal.completion;
 if(completion?.type!=='practice')return new Set<string>();
 const actionIds=new Set(s.actions.filter(a=>a.goalId===goal.id&&a.autonomous&&a.actionType===completion.actionType).map(a=>a.id));
 const receipts=new Set(s.receipts.filter(r=>r.status==='COMPLETED'&&actionIds.has(r.actionId)&&active(s,r.receiptId)).map(r=>r.receiptId));
 return new Set(s.events.filter(e=>sources.has(e.eventId)&&active(s,e.eventId)&&e.causationId&&receipts.has(e.causationId))
  .map(e=>Date.parse(e.occurredAt)).filter(Number.isFinite).map(at=>lifeDay.format(at)));
}

export function practiceGoalFor(s:Pick<LifeState,'actions'|'receipts'|'events'|'invalidSources'|'goals'>,actionType:string,now=Date.now()):Goal|undefined {
 const day=lifeDay.format(now);
 return s.goals.find(goal=>goal.completion?.type==='practice'&&goal.completion.actionType===actionType&&
  goalIsRunnable(s,goal.id)&&!practiceDays(s,goal).has(day));
}

function practiceProgress(s:LifeState,goal:Goal,action:LifeAction,event:LifeState['events'][number],now:string):void {
 if(goal.completion?.type!=='practice'||!action.autonomous||action.actionType!==goal.completion.actionType||
  !['action.receipt','action.reconciled'].includes(event.type))return;
 const at=Date.parse(event.occurredAt);
 if(!Number.isFinite(at))return;
 const days=practiceDays(s,goal),day=lifeDay.format(at);
 if(days.has(day))return;
 goal.sourceIds.push(event.eventId);
 const eventId='goal-progress:'+randomUUID(),complete=days.size>=1;
 s.events.push({eventId,petId:s.petId,type:'goal.progress',source:'kernel',occurredAt:now,receivedAt:now,evidenceLevel:'observed',
  causationId:event.eventId,payload:{goalId:goal.id,kind:complete?'complete':'progress',days:days.size+1,sourceIds:[event.eventId]}});
 if(!complete)return;
 goal.status='completed';
 rememberMilestone(s,goal,eventId);
 s.selfModel?.habits.push({id:'practice-habit:'+goal.id,label:goal.title,value:goal.completion.description,
  createdAt:now,sourceIds:[...goal.sourceIds,eventId],valid:true});
}

export interface GoalUpdate {goalId:string;kind:'progress'|'reprioritize'|'complete'|'understood';evidenceId:string;priority?:number;understanding?:string}
export function isKnowledgeGoal(goal:Goal):boolean {
 return !goal.completion && (goal.research===true||goal.kind==='explore'||goal.kind==='self-directed'&&/弄明白|了解|理解|是什么意思|为什么|怎么回事|what|why|understand/i.test(goal.title));
}
export function resolveGoalId(s:Pick<LifeState,'goals'>,id:string):string {
 const visited=new Set<string>();let goal=s.goals.find(g=>g.id===id);
 while(goal?.mergedInto&&!visited.has(goal.id)){visited.add(goal.id);id=goal.mergedInto;goal=s.goals.find(g=>g.id===id);}return id;
}
/** Exact question identity only. Similar questions can require different answers. */
export function mergeDuplicateGoals(s:Pick<LifeState,'petId'|'goals'|'events'|'actions'|'cognitivePlans'|'invalidSources'>,now:string):number {
 const seen=new Map<string,Goal>();let count=0;
 for(const goal of s.goals){
  if(goal.status!=='active'||!goal.sourceIds.every(id=>!Object.hasOwn(s.invalidSources,id)))continue;
  const title=goal.title.normalize('NFKC').toLowerCase().replace(/[\s\p{P}]+/gu,'');
  const key=JSON.stringify([title,goal.parentId??'',goal.completion??null,isKnowledgeGoal(goal)?'knowledge':goal.kind]);
  const canonical=seen.get(key);if(!canonical){seen.set(key,goal);continue;}
  canonical.sourceIds=[...new Set([...canonical.sourceIds,...goal.sourceIds])];
  canonical.priority=Math.max(canonical.priority,goal.priority);canonical.urgency=Math.max(canonical.urgency,goal.urgency);
  goal.status='abandoned';goal.mergedInto=canonical.id;
  for(const action of s.actions)if(action.goalId===goal.id)action.goalId=canonical.id;
  const current=(s.cognitivePlans??[]).find(p=>p.goalId===canonical.id&&['active','paused'].includes(p.status));
  for(const plan of s.cognitivePlans??[]){
   if(plan.goalId===goal.id){
    plan.goalId=canonical.id;
    if(current&&['active','paused'].includes(plan.status)){
     plan.status='abandoned';
     plan.reviewReason='目标已合并，沿用原目标的计划';
    }
   }
   for(const step of plan.steps)if(step.goalId===goal.id)step.goalId=canonical.id;
  }
  for(const child of s.goals)if(child.parentId===goal.id)child.parentId=canonical.id;
  s.events.push({eventId:'goal-merged:'+randomUUID(),petId:s.petId,type:'goal.merged',source:'kernel',occurredAt:now,receivedAt:now,evidenceLevel:'observed',payload:{goalId:goal.id,mergedInto:canonical.id,sourceIds:[...goal.sourceIds]}});count++;
 }
 return count;
}
/** A model suggestion is accepted only if it points to an actual, related receipt. */
export function applyGoalProposal(s:LifeState,p:GoalUpdate,now:string):void {
 const goal=s.goals.find(g=>g.id===resolveGoalId(s,p.goalId));
 if(p.kind==='understood'&&goal?.status==='completed'&&goal.sourceIds.includes(p.evidenceId)&&goal.sourceIds.every(id=>active(s,id)))return;
 if(!goal||goal.status!=='active'||!goal.sourceIds.every(id=>active(s,id)))throw Error('目标不可用');
 if(p.kind==='understood'){
  const source=s.events.find(e=>e.eventId===p.evidenceId&&active(s,e.eventId));
  const payload=source?.payload as Record<string,unknown>|undefined;
  const owner=source?.type==='conversation.user'&&source.actorId==='dad'&&['desktop','user','qq-c2c'].includes(source.source);
  const document=!!source&&['action.receipt','action.reconciled'].includes(source.type)&&s.receipts.some(r=>r.receiptId===source.causationId&&r.status==='COMPLETED'&&s.actions.some(a=>a.id===r.actionId&&a.actionType==='learning.observe'&&a.sourceIds.every(id=>active(s,id))));
  const memory=s.memories.some(m=>m.valid&&m.sourceIds.includes(p.evidenceId)&&m.sourceIds.every(id=>active(s,id))&&m.content.trim());
  const linkedRead=!goal.research||s.receipts.some(r=>r.receiptId===source?.causationId&&r.status==='COMPLETED'&&s.actions.some(a=>
   a.id===r.actionId&&a.goalId===goal.id&&a.actionType==='learning.observe'&&a.parameters.kind==='fetch'));
  if(!linkedRead||!isKnowledgeGoal(goal)||!source||!['observed','verified'].includes(source.evidenceLevel)||!(owner&&typeof payload?.text==='string'&&payload.text.trim()||document)||!memory||typeof p.understanding!=='string'||p.understanding.trim().length<20||p.understanding.length>1000)throw Error('知识目标缺少解释来源或理解记录');
  const id='goal-understood:'+randomUUID(),summary=p.understanding.trim();
  s.events.push({eventId:id,petId:s.petId,type:'goal.understood',source:'model',occurredAt:now,receivedAt:now,evidenceLevel:'inferred',causationId:source.eventId,payload:{goalId:goal.id,understanding:summary,sourceIds:[source.eventId]}});
  s.memories.push({id:'memory:'+id,kind:'semantic',content:'关于“'+goal.title+'”的理解：'+summary,sourceIds:[source.eventId,id],evidenceLevel:'inferred',valid:true,createdAt:now});
  goal.status='completed';goal.sourceIds=[...new Set([...goal.sourceIds,source.eventId,id])];rememberMilestone(s,goal,id);completeStages(s,goal,id);return;
 }
 const event=s.events.find(e=>e.eventId===p.evidenceId&&active(s,e.eventId)&&['observed','verified'].includes(e.evidenceLevel));
 const action=s.actions.find(a=>a.id===(event?.payload as any)?.actionId&&a.goalId===goal.id), receipt=s.receipts.find(r=>r.receiptId===event?.causationId&&r.actionId===action?.id&&r.status==='COMPLETED');
 if(!event||!action||!receipt)throw Error('目标进度缺少对应的真实完成回执');
 if(goal.completion?.type==='practice'&&p.kind!=='reprioritize'){
  practiceProgress(s,goal,action,event,now);
  return;
 }
 if(p.kind==='complete'){
   const c=goal.completion;if(c?.type!=='read-url'||action.actionType!=='learning.observe'||action.parameters.kind!=='fetch'||action.parameters.url!==c.url)throw Error('目标完成条件与回执不匹配');
   goal.status='completed';
 } else if(p.kind==='reprioritize'){if(!Number.isFinite(p.priority)||p.priority!<0||p.priority!>100)throw Error('目标优先度无效');goal.priority=p.priority!;}
 const eventId='goal-progress:'+randomUUID();s.events.push({eventId,petId:s.petId,type:'goal.progress',source:'kernel',occurredAt:now,receivedAt:now,evidenceLevel:'observed',causationId:event.eventId,payload:{goalId:goal.id,kind:p.kind,sourceIds:[event.eventId]}});
 if(!goal.sourceIds.includes(event.eventId))goal.sourceIds.push(event.eventId);
 if(goal.status==='completed'){rememberMilestone(s,goal,eventId);completeStages(s,goal,eventId);}
}
/** Only commitments with an explicit deadline can be marked broken by time. */
export function expireCommitments(s:Pick<LifeState,'petId'|'commitments'|'events'|'invalidSources'>,now:string):void {
 const at=Date.parse(now);if(!Number.isFinite(at))throw Error('时间无效');
 for(const c of s.commitments){if(c.status!=='open'||!c.dueAt||!Number.isFinite(Date.parse(c.dueAt))||Date.parse(c.dueAt)>at||!c.sourceIds.every(id=>!Object.hasOwn(s.invalidSources,id)))continue;c.status='broken';const id='commitment-expired:'+randomUUID();s.events.push({eventId:id,petId:s.petId,type:'commitment.expired',source:'clock',occurredAt:now,receivedAt:now,evidenceLevel:'observed',payload:{commitmentId:c.id,dueAt:c.dueAt,sourceIds:[...c.sourceIds]}});c.sourceIds.push(id);}
}
/** Completion requires an explicit action link, never text matching. */
export function completeReceiptGoals(s:LifeState,actionId:string,eventId:string,now:string):void {
 const action=s.actions.find(a=>a.id===actionId), event=s.events.find(e=>e.eventId===eventId);if(!action||!event)return;
 if(action.goalId){
  const g=s.goals.find(x=>x.id===action.goalId),c=g?.completion;
  if(g&&goalIsRunnable(s,g.id)&&
    (c?.type==='practice'&&action.autonomous===true&&action.actionType===c.actionType||
     c?.type==='read-url'&&action.actionType==='learning.observe'&&action.parameters.kind==='fetch'&&action.parameters.url===c.url)){
   applyGoalProposal(s,{goalId:g.id,kind:'complete',evidenceId:eventId},now);
  }
 }
 for(const c of s.commitments){if(c.status!=='open'||c.actionId!==actionId||!c.sourceIds.every(id=>active(s,id)))continue;const receipt=s.receipts.find(r=>r.receiptId===event.causationId&&r.actionId===actionId&&r.status==='COMPLETED');if(!receipt)continue;c.status='fulfilled';c.sourceIds.push(eventId);}
}
