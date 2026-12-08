import {chatDraft} from '../storage/uow.js';
import {admitted,appendDialogueCorrections,groupReplyParts} from './dialogue-evidence.js';
import {explorationAbility} from './exploration-budget.js';
import {isAutonomousWork,validateAutonomousWork} from './autonomous-work.js';
import {validateSeedOrder,farmActionTarget,farmFacts,farmVisit,type FarmAction} from './farm.js';
import {checkFarmBody,checkFarmReceipt} from './farm-scene.js';
import {validateStartCooking} from './rice-cooker.js';
import {hasForcedWork} from './forced-labor.js';
import {hasActiveConversation,hasRunningChat} from './active-conversation.js';
import {settleGroupOpener} from './qq-group-proactive-policy.js';
import {validateRicePurchase} from './rice-purchase.js';
import {findRiceBowl,validateRiceMeal} from './rice-inventory.js';
import {forcedLaborState} from './forced-labor.js';
import {sweetPrice} from './spirit-activity.js';
import {needsSelfWater,selfActionState} from './self-action-state.js';
import {checkSpirit,spendSpirit} from '../kernel/spirit.js';
import {completeReceiptGoals,growResearchInterest} from '../kernel/goal-lifecycle.js';
import {rebuildOutcomeDevelopment} from '../kernel/outcome-development.js';
import {PET_COOLDOWN_MESSAGE,PET_EXPIRED_MESSAGE,PET_REQUEST_MAX_AGE_MS,petIsOnCooldown,validateManualService} from './manual-service-validation.js';
import { validateQQReply } from './qq-canonical.js';
import {projectActionBody} from './body-projection.js';
import {actionFeedback} from './operation-feedback.js';
import { validateProposal } from '../kernel/index.js';
import { projectOutcome } from './outcome-projector.js';
import {advanceBodyHealth,healthActionBlock,isUnconscious,syncBodyExposure} from './body-health.js';
import type { ActionReceipt, LifeAction, LifeEvent, LifeState } from '../kernel/types.js';
import type { BodyProjection, CanonicalEnvelope } from '../storage/postgres.js';
import type { ActionLifecycle, ExecutionReceipt, OutboxIntent } from '../storage/uow.js';

const canonical = (value: unknown): unknown => Array.isArray(value) ? value.map(canonical) :
  value && typeof value === 'object' ? Object.fromEntries(Object.entries(value as Record<string, unknown>)
    .sort(([a], [b]) => a.localeCompare(b)).map(([key, item]) => [key, canonical(item)])) : value;
const same = (a: unknown, b: unknown) => JSON.stringify(canonical(a)) === JSON.stringify(canonical(b));
function assert(value: unknown, message: string): asserts value { if (!value) throw new Error(message); }

function updateQQ(draft: CanonicalEnvelope, intent: OutboxIntent, status: ActionReceipt['status'], evidence: Record<string,unknown>): void {
  if (intent.type !== 'qq.send') return;
  const qq = (draft.legacy as Record<string,any>).qq;
  const entries = Object.values(qq?.outbound ?? {}) as Array<Record<string,any>>;
  const match = entries.filter(entry => entry.actionId === intent.id);
  assert(match.length === 1 && ['pending','sending','unknown'].includes(match[0].state), 'QQ 发送状态不一致');
  if (status === 'COMPLETED') assert(evidence.actionId === intent.id && evidence.kind === 'qq.send' && typeof evidence.messageId === 'string' && !!evidence.messageId, 'QQ 缺少发送回执');
  match[0].state = status === 'COMPLETED' ? 'sent' : status === 'UNKNOWN' ? 'unknown' : status.toLowerCase();
  if (status === 'COMPLETED') match[0].messageId = evidence.messageId;
  settleGroupOpener(draft,match[0],status,new Date().toISOString());
}
function recordSpokenCorrection(draft:CanonicalEnvelope,action:LifeAction):void {
  if(action.actionType!=='qq.send'||action.status!=='COMPLETED'||!admitted.test(String(action.parameters.content)))return;
  const parts=groupReplyParts(action);
  const candidates=parts.length?parts.filter(part=>admitted.test(part.text)).map(part=>({text:part.text,sourceIds:[part.sourceEventId]})):
    [{text:action.parameters.content,sourceIds:action.sourceIds}];
  for(let i=draft.life.events.length-1;i>=0&&candidates.length;i--){
    const event=draft.life.events[i],payload=event.payload as {text?:string;sourceIds?:string[]};
    if(event.type!=='conversation.assistant')continue;
    const index=candidates.findIndex(part=>part.text===payload.text&&payload.sourceIds?.some(id=>part.sourceIds.includes(id)));
    if(index<0)continue;
    appendDialogueCorrections(draft.life,event.eventId);
    candidates.splice(index,1);
  }
}
function settleExploration(draft: CanonicalEnvelope, intent: OutboxIntent, status: ActionReceipt['status']): void {
  if (!['learning.observe','image.observe'].includes(intent.type) || status === 'UNKNOWN') return;
  const legacy = draft.legacy as Record<string, any>, charge = legacy.explorationCharges?.[intent.id];
  assert(charge && charge.status === 'reserved' && typeof charge.amount === 'number' && Number.isFinite(charge.amount) && charge.amount >= 0, '探索费用预留无效');
  if (status === 'COMPLETED') { charge.status = 'settled'; return; }
  assert(legacy.wallet && typeof legacy.wallet.balance === 'number' && Number.isFinite(legacy.wallet.balance) && legacy.wallet.balance + charge.amount <= 1000000000, '探索费用无法安全退还');
  legacy.wallet.balance = Math.round((legacy.wallet.balance + charge.amount) * 100) / 100;
  charge.status = 'refunded';
}
function advancePlan(draft: CanonicalEnvelope, actionId: string, status: ActionReceipt['status'], eventId:string, reason?:unknown): void {
  const matches = (draft.life.cognitivePlans ?? []).flatMap(plan => plan.steps.filter(step => step.actionId === actionId).map(step => ({plan,step})));
  assert(matches.length <= 1, '行动对应多个计划步骤');
  if (!matches.length) return;
  const {plan,step} = matches[0];
  assert(step.status === 'in_progress'||step.status==='awaiting_receipt', '计划步骤不在执行中');
  step.receiptEventId=eventId;
  if(status==='UNKNOWN'){step.status='awaiting_receipt';return;}
  if (status === 'COMPLETED') {
    step.status = 'completed';
    if (plan.status==='active'&&plan.steps.every(item => item.status === 'completed')) plan.status = 'completed';
  } else {
    step.status = 'failed';
    if(plan.status==='active'){
      plan.status='failed';
      plan.reviewReason=typeof reason==='string'&&reason.trim()?reason.slice(0,300):'这一步未完成，等待重新规划';
    }
  }
}
function learnOutcome(draft:CanonicalEnvelope, action:LifeAction, status:ActionReceipt['status'], eventId:string):void {
  if(status==='UNKNOWN')return;
  const sourceIds=[...new Set([eventId,...action.sourceIds])];
  for(const strategy of [action.actionType,...action.requiredCapabilities.map(name=>'capability:'+name)]) {
    const id='outcome:'+action.id+':'+strategy;
    if(!draft.life.observations.some(x=>x.id===id)) draft.life.observations.push({id,strategy,context:'execution',success:status==='COMPLETED',sourceIds,valid:true});
  }
}
/** Payload contract: { actionId, petId, actionType, parameters }.  The
 * dispatcher alone owns this lifecycle and receives receipts from registered
 * executors; neither a model nor an HTTP handler may call complete. */
function requestedOperator(draft:CanonicalEnvelope,action:LifeAction): Pick<LifeEvent,'roleplayActor'> {
  const request=draft.life.events.find(e=>e.actorId==='dad'&&action.sourceIds.includes(e.eventId)&&
    (e.type==='service.requested'||action.actionType==='labor.step'&&e.type==='interaction.worksite'&&(e.payload as any)?.action==='force-work'));
  return request?.roleplayActor==='gpt'?{roleplayActor:'gpt'}:{};
}

export class CanonicalActionLifecycle implements ActionLifecycle {
  constructor(private readonly projectBody: BodyProjection, private readonly clock: () => Date = () => new Date()) {}

  makeDraft(previous:CanonicalEnvelope,intent:OutboxIntent):CanonicalEnvelope {
    if(intent.type!=='qq.send')return structuredClone(previous);
    const draft=chatDraft(previous);
    draft.life.actions=draft.life.actions.map(a=>a.id===intent.id?structuredClone(a):a);
    return draft;
  }

  private now(): string {
    const value = this.clock();
    assert(value instanceof Date && Number.isFinite(value.valueOf()), '行动时间无效');
    return value.toISOString();
  }

  private action(draft: CanonicalEnvelope, intent: OutboxIntent): LifeAction {
    assert(draft && draft.petId && draft.life && Array.isArray(draft.life.actions) &&
      Array.isArray(draft.life.events) && Array.isArray(draft.life.receipts), '生命状态信封无效');
    assert(intent && typeof intent.id === 'string' && intent.id && typeof intent.type === 'string' && intent.type &&
      intent.payload && typeof intent.payload === 'object' && !Array.isArray(intent.payload), '行动意图无效');
    const matches = draft.life.actions.filter(a => a.id === intent.id);
    assert(matches.length === 1, '行动不存在或存在重复');
    const action = matches[0], p = intent.payload;
    assert(action.petId === draft.petId && p.petId === draft.petId && p.actionId === action.id &&
      p.actionType === action.actionType && intent.type === action.actionType &&
      p.parameters !== null && typeof p.parameters === 'object' && !Array.isArray(p.parameters) &&
      same(p.parameters, action.parameters), '行动意图与权威状态不一致');
    return action;
  }

  prepare(draft: CanonicalEnvelope, intent: OutboxIntent): {allowed: boolean; reason?: string} {
    const action = this.action(draft, intent);
    assert(action.status === 'PENDING', '行动不处于待执行状态');
    if(draft.humanity.health)advanceBodyHealth(draft,this.clock().valueOf());
    const projection = projectActionBody(draft,this.projectBody(draft),action.actionType);
    const state: LifeState = {...draft.life, petId:draft.petId, version:draft.version, ...projection};
    try {
      const blocked=healthActionBlock(draft.humanity,action.actionType,draft.life.constraints.capabilities.some(c=>c.name===action.actionType&&c.physical));
      if(blocked)throw Error(blocked);
      if(isAutonomousWork(action.actionType))validateAutonomousWork(draft,action.actionType,this.clock().valueOf());
      // A proposal was accepted earlier. Revalidate it against the locked latest
      // state, not against its historical proposal version.
      if(action.actionType==='body.sleep'&&hasActiveConversation(draft)&&!(draft.legacy as any).manualServiceRequests?.[action.id]&&!action.sourceIds.some(id=>id.startsWith('chat-user:')||id.startsWith('needs:')))throw Error('还有正在进行的决定，先完成这轮');
      if(action.actionType==='service.sweet')sweetPrice(draft);
      if(action.actionType==='service.buy-rice')validateRicePurchase(draft);
      if(action.actionType==='service.cook-rice')validateStartCooking(draft,action.parameters.bowls);
      if(action.actionType==='service.eat-rice')validateRiceMeal(draft,action.parameters.itemId);
      if(action.actionType!=='labor.step')checkSpirit(draft.life,action.actionType,this.clock().valueOf());
      const plan=draft.life.cognitivePlans?.find(p=>p.steps.some(step=>step.actionId===action.id));
      if(plan&&plan.status!=='active')throw Error('行动所属计划已暂停或需要复核');
      if(action.actionType==='learning.observe'||action.actionType==='image.observe')explorationAbility(draft.legacy,action);
      const proposal={...action, expectedStateVersion:draft.version};
      if((draft.legacy as Record<string,any>).worksite?.inside && (action.actionType.startsWith('care.') || ['service.eat-rice','body.sleep','body.wake','token.pickup','body.activity'].includes(action.actionType)))throw Error('她在网页工地里，请先接她回桌面');
      if(farmVisit(draft) && (action.actionType.startsWith('care.') || ['service.eat-rice','body.sleep','body.wake','token.pickup','body.activity'].includes(action.actionType)))throw Error('她在稻田里，请先接她回桌面');
      if(action.actionType==='farm.buy-seeds')validateSeedOrder(draft,action.parameters,action.id);
      if(action.actionType==='farm.tend'){
        const now=this.clock().valueOf();checkFarmBody(draft,now,true);
        farmActionTarget(draft,action.parameters as FarmAction,now);
        if(!action.sourceIds.includes(farmFacts(draft,now)!.weatherEventId))throw Error('请根据稻田当前天气重新决定');
      }
      if(action.actionType==='body.activity' && ((draft.legacy as Record<string,any>).space?.mode!=='outside' || (draft.legacy as Record<string,any>).labor?.contracts?.some((c:any)=>c.status==='working')))throw Error('当前桌面空间或工作状态不允许走动');
      if(action.actionType==='labor.step'){
        const pet=draft.legacy as Record<string,any>,command=pet.world?.command,contract=pet.labor?.contracts?.find((c:any)=>c.id===action.parameters.contractId);
        if(pet.worksite?.workState==='stopped'&&!hasForcedWork(draft))throw Error('她已停工');
        if(!pet.worksite?.inside || command?.surface!=='web')throw Error('她不在网页工地里');
        if(command.id!==action.parameters.commandId || command.labor?.id!==contract?.id || command.status!=='queued' || !Number.isFinite(command.expires) || command.expires<=this.clock().valueOf() || contract?.status!=='working' || !contract.workPermit || contract.done>=contract.trips)throw Error('搬砖任务或步骤已变化');
      }
      if(action.actionType.startsWith('care.') && action.actionType!=='care.water' && !(draft.legacy as Record<string,any>).manualServiceRequests?.[action.id])throw Error('照料须由用户手动发起');
      if(action.actionType==='care.pet'){
        const now=this.clock().valueOf(),requestedAt=Date.parse(action.createdAt);
        if(!Number.isFinite(requestedAt)||now-requestedAt>=PET_REQUEST_MAX_AGE_MS)throw Error(PET_EXPIRED_MESSAGE);
        if(petIsOnCooldown(draft.humanity,now))throw Error(PET_COOLDOWN_MESSAGE);
      }
      if(action.actionType==='care.water' && !(draft.legacy as Record<string,any>).manualServiceRequests?.[action.id]){
        const now=this.clock().valueOf();
        const cooldown=draft.humanity.cooldowns as {water?:number}|undefined;
        if((cooldown?.water??0)>now)throw Error('刚喝过水，请稍等一会儿');
        if(action.id.startsWith('auto-water:')&&(!needsSelfWater(draft.humanity,now)||hasRunningChat(draft,now)))throw Error('当前无需或不便主动喝水');
      }

      if(action.actionType==='qq.send')validateQQReply(draft,state,proposal);
      else if((draft.legacy as Record<string,any>).manualServiceRequests?.[action.id])validateManualService(draft,state,proposal);
      else validateProposal(forcedLaborState(draft,selfActionState(state,proposal),proposal),proposal);
    } catch (error) {
      return {allowed:false, reason:error instanceof Error ? error.message : '当前状态不允许执行'};
    }
    const now = this.now();
    const eventId = `action-dispatched:${action.id}`;
    assert(!draft.life.events.some(e => e.eventId === eventId), '行动派发事件冲突');
    spendSpirit(draft.life,action.actionType,Date.parse(now),action.actionType==='labor.step');
    action.status = 'DISPATCHED'; action.updatedAt = now;
    if (intent.type === 'qq.send') {
      const qq = (draft.legacy as Record<string,any>).qq;
      const entries = Object.values(qq?.outbound ?? {}) as Array<Record<string,any>>;
      const match = entries.filter(entry => entry.actionId === action.id);
      assert(match.length === 1 && match[0].state === 'pending', 'QQ 发送意图无效'); match[0].state = 'sending';
    }
    draft.life.events.push({eventId, petId:draft.petId, type:'action.dispatched', source:'outbox',
      occurredAt:now, receivedAt:now, payload:{actionId:action.id, actionType:action.actionType}, evidenceLevel:'observed'});
    return {allowed:true};
  }

  validateReceipt(draft:CanonicalEnvelope,intent:OutboxIntent,receipt:ExecutionReceipt):ExecutionReceipt {
    if(intent.type==='token.pickup'&&receipt.status==='completed'){
      const {coinId}=intent.payload.parameters as {coinId:string};
      const coin=(draft.legacy as Record<string,any>).tokens?.coins?.find((c:any)=>c.id===coinId);
      if(!coin||coin.status!=='floor')return {status:'cancelled',evidence:{...receipt.evidence,reason:'这片饭钱已被收走'}};
      const {x,y}=receipt.evidence;
      if(typeof x==='number'&&typeof y==='number'&&Math.hypot(x-coin.x,y-coin.y)>.045)
        return {status:'cancelled',evidence:{...receipt.evidence,reason:'碎片位置已变化，可以重新拾取'}};
    }
    if(intent.type==='farm.buy-seeds'&&receipt.status==='completed'){
      try{validateSeedOrder(draft,intent.payload.parameters as Record<string,unknown>,intent.id);}
      catch(error){return {status:'cancelled',evidence:{reason:(error as Error).message}};}
    }
    if(intent.type==='farm.tend')return checkFarmReceipt(draft,intent,receipt,this.clock().valueOf());
    if(intent.type==='labor.step'&&receipt.status==='completed'&&receipt.evidence.actionFraction!==undefined){
      const pet=draft.legacy as Record<string,any>,command=pet.world?.command;
      const contract=pet.labor?.contracts?.find((c:any)=>c.id===command?.labor?.id);
      // The contract can change after the helper responds and before the
      // dispatcher's transaction locks the envelope. Preserve effort only.
      if(!command||command.id!==receipt.evidence.commandId||command.index!==receipt.evidence.index||!['queued','running'].includes(command.status)||contract?.status!=='working'||contract.done!==command.labor?.trip||contract.done>=contract.trips){
        return {status:'cancelled',evidence:{...receipt.evidence,reason:'搬砖状态在回执入库前变化'}};
      }
    }
    return receipt;
  }

  complete(draft: CanonicalEnvelope, intent: OutboxIntent, receipt: ExecutionReceipt): void {
    const action = this.action(draft, intent);
    assert(receipt && ['completed','failed','cancelled','unknown'].includes(receipt.status) &&
      receipt.evidence && typeof receipt.evidence === 'object' && !Array.isArray(receipt.evidence), '执行回执无效');
    const outcome = receipt.status.toUpperCase() as ActionReceipt['status'];
    const receiptId = `action-receipt:${action.id}`;
    const old = draft.life.receipts.filter(r => r.receiptId === receiptId || r.actionId === action.id);
    if (old.length) {
      assert(old.length === 1 && old[0].receiptId === receiptId && old[0].petId === draft.petId &&
        old[0].actionId === action.id && old[0].status === outcome && same(old[0].details, receipt.evidence) &&
        action.receiptId === receiptId && action.status === outcome, '行动回执冲突，须对账');
      return;
    }
    assert(action.status === 'DISPATCHED' || (action.status === 'PENDING' && outcome === 'CANCELLED'), '行动不等待回执');
    const now = this.now(), eventId = `action-result:${action.id}`;
    assert(!draft.life.events.some(e => e.eventId === eventId), '行动结果事件冲突');
    const result: ActionReceipt = {receiptId, petId:draft.petId, actionId:action.id, status:outcome,
      occurredAt:now, source:'outbox', evidenceLevel:'observed', details:structuredClone(receipt.evidence)};
    const event: LifeEvent = {eventId, petId:draft.petId, type:'action.receipt', source:'outbox',...requestedOperator(draft,action),
      occurredAt:now, receivedAt:now, causationId:receiptId,
      payload:{actionId:action.id, status:outcome,...(action.actionType==='body.activity'?{activity:action.parameters.activity,...(action.parameters.target?{target:action.parameters.target}:{}),...(receipt.evidence.reason?{interruption:receipt.evidence.reason}:{})}:{})}, evidenceLevel:outcome === 'UNKNOWN' ? 'inferred' : 'observed'};
    if(draft.humanity.health)advanceBodyHealth(draft,Date.parse(now));
    if(!(intent.type==='self.express' && isUnconscious(draft.humanity)))
      projectOutcome(draft, intent, receipt, now, eventId,requestedOperator(draft,action));
    syncBodyExposure(draft,Date.parse(now));
    const feedback=actionFeedback(draft,action,outcome);
    Object.assign(event.payload as object,{actionType:action.actionType,...(feedback?{feedback}:{})});
    updateQQ(draft, intent, outcome, receipt.evidence);
    settleExploration(draft, intent, outcome);
    advancePlan(draft, action.id, outcome,eventId,receipt.evidence.reason);
    draft.life.receipts.push(result); draft.life.events.push(event);
    learnOutcome(draft,action,outcome,eventId);
    if(action.actionType==='labor.step'||action.actionType==='learning.observe')rebuildOutcomeDevelopment(draft.life as LifeState);
    if(outcome==='COMPLETED')completeReceiptGoals({...draft.life,petId:draft.petId,version:draft.version} as LifeState,action.id,eventId,now);
    action.status = outcome; action.receiptId = receiptId; action.updatedAt = now;
    recordSpokenCorrection(draft,action);
    if(outcome==='COMPLETED'&&action.goalId&&action.actionType==='learning.observe')growResearchInterest(draft.life as LifeState,action.goalId);
  }

  /**
   * Internal reconciliation only: the caller must obtain executor-specific,
   * trusted evidence and invoke this inside the same locked transaction that
   * updates the outbox from unknown to its confirmed outcome. This method does
   * not itself authenticate a caller or perform that outbox update.
   */
  reconcile(draft: CanonicalEnvelope, intent: OutboxIntent, confirmed: ActionReceipt): void {
    const action = this.action(draft, intent);
    const unknownId = `action-receipt:${action.id}`;
    const unknown = draft.life.receipts.filter(r => r.receiptId === unknownId);
    assert(unknown.length === 1 && unknown[0].actionId === action.id &&
      unknown[0].petId === draft.petId && unknown[0].status === 'UNKNOWN', '缺少待对账的未知回执');
    assert(confirmed && typeof confirmed.receiptId === 'string' && confirmed.receiptId.trim() &&
      confirmed.receiptId !== unknownId && confirmed.actionId === action.id && confirmed.petId === draft.petId &&
      ['COMPLETED','FAILED','CANCELLED'].includes(confirmed.status) &&
      ['observed','verified'].includes(confirmed.evidenceLevel) &&
      typeof confirmed.source === 'string' && confirmed.source.trim() &&
      typeof confirmed.occurredAt === 'string' && Number.isFinite(Date.parse(confirmed.occurredAt)) &&
      confirmed.details && typeof confirmed.details === 'object' && !Array.isArray(confirmed.details), '对账回执无效');
    const existing = draft.life.receipts.filter(r => r.receiptId === confirmed.receiptId);
    if (existing.length) {
      assert(existing.length === 1 && same(existing[0], confirmed) && action.receiptId === confirmed.receiptId &&
        action.status === confirmed.status, '对账回执冲突');
      return;
    }
    assert(action.status === 'UNKNOWN' && action.receiptId === unknownId &&
      !draft.life.receipts.some(r => r.actionId === action.id && r.receiptId !== unknownId), '行动已对账或状态冲突');
    const eventId = `action-reconciled:${action.id}`;
    assert(!draft.life.events.some(e => e.eventId === eventId), '对账事件冲突');
    const receivedAt = this.now();
    if(confirmed.details.resolution==='discarded'){
      assert(intent.type==='service.eat-rice'&&confirmed.status==='CANCELLED'&&confirmed.source==='user-meal-discard','作废结清来源无效');
      const services=(draft.legacy as any).services,authorization=services?.mealDiscards?.[action.id],item=findRiceBowl(draft,action.parameters.itemId);
      assert(item&&['available','reserved'].includes(item.status)&&authorization?.itemId===item.id&&authorization.requestId===confirmed.details.requestId,'旧碗作废授权已变化');
      item.status='discarded';Object.assign(item,{discardedAt:confirmed.occurredAt,discardedBy:confirmed.details.requestId});
      if(services.eating?.itemId===item.id)services.eating=null;
    }
    projectOutcome(draft, intent, {status:confirmed.status.toLowerCase() as ExecutionReceipt['status'],evidence:confirmed.details}, confirmed.occurredAt, eventId,requestedOperator(draft,action));
    updateQQ(draft, intent, confirmed.status, confirmed.details);
    settleExploration(draft, intent, confirmed.status);
    advancePlan(draft, action.id, confirmed.status,eventId,confirmed.details.reason);
    draft.life.receipts.push(structuredClone(confirmed));
    const feedback=actionFeedback(draft,action,confirmed.status);
    draft.life.events.push({eventId, petId:draft.petId, type:'action.reconciled', source:confirmed.source,...requestedOperator(draft,action),
      occurredAt:confirmed.occurredAt, receivedAt, causationId:confirmed.receiptId,
      payload:{actionId:action.id, actionType:action.actionType, status:confirmed.status, previousReceiptId:unknownId,...(feedback?{feedback}:{})},
      evidenceLevel:confirmed.evidenceLevel});
    if(confirmed.details.resolution!=='discarded')learnOutcome(draft,action,confirmed.status,eventId);
    if(action.actionType==='labor.step'||action.actionType==='learning.observe')rebuildOutcomeDevelopment(draft.life as LifeState);
    if(confirmed.status==='COMPLETED')completeReceiptGoals({...draft.life,petId:draft.petId,version:draft.version} as LifeState,action.id,eventId,receivedAt);
    action.status = confirmed.status; action.receiptId = confirmed.receiptId; action.updatedAt = receivedAt;
    recordSpokenCorrection(draft,action);
    if(confirmed.status==='COMPLETED'&&action.goalId&&action.actionType==='learning.observe')growResearchInterest(draft.life as LifeState,action.goalId);
  }

}
