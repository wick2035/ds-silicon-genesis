import {randomUUID} from 'node:crypto';
import {setSpiritRest} from '../kernel/spirit.js';
import type {CanonicalEnvelope} from '../storage/postgres.js';
import type {UnitOfWork} from '../storage/uow.js';
import {advanceBodyHealth,bodyHealthView,configureBodyEnvironment,enterBodyShelter,isUnconscious,leaveBodyShelter,
  rememberBodyRequest,rescueBody,shouldSeekShelter,workHealthBlock} from './body-health.js';

const operations = new Set(['body-environment','body-shelter','body-rescue']);
export const isBodyCareOperation = (value:unknown) => typeof value === 'string' && operations.has(value);

function activeUnsafeWork(draft:CanonicalEnvelope) {
  const legacy = draft.legacy as Record<string,any>;
  return (legacy.worksite?.inside === true && legacy.worksite.workState !== 'stopped') ||
    legacy.worksite?.requested === true || legacy.labor?.contracts?.some((job:any)=> ['working','queued','paused'].includes(job.status) && (job.workPermit || job.forced)) ||
    (legacy.world?.command?.source === 'labor' && ['queued','running'].includes(legacy.world.command.status));
}

function haltWork(draft:CanonicalEnvelope) {
  const legacy = draft.legacy as Record<string,any>, site = legacy.worksite;
  if (site) {
    site.workState = 'stopped';
    site.sessionId = randomUUID();
    site.stopReason = 'health';
    site.requested = false;
    site.suppressUntilDecision = true;
    delete site.learningRest;
    delete site.strategyDecisionId;
    delete site.speech;
  }
  for (const job of legacy.labor?.contracts ?? []) {
    if (!['working','queued','paused'].includes(job.status)) continue;
    job.forced = false;
    job.workPermit = false;
    job.batchRemaining = 0;
    job.carrying = false;
  }
  const command = legacy.world?.command;
  if (command?.source === 'labor' && ['queued','running'].includes(command.status)) {
    command.status = 'interrupted';
    command.interruptedReason = 'body-health';
  }
}

function returnToDesktop(draft:CanonicalEnvelope) {
  if (activeUnsafeWork(draft)) haltWork(draft);
  delete draft.legacy.farmVisit;
  const site = draft.legacy.worksite as Record<string,unknown>|undefined;
  if (site) {
    site.inside = false;
    site.forced = false;
    site.requested = false;
  }
}

export function createBodyCare(
  uow:UnitOfWork, interrupt:(id:string)=>void, clock=Date.now
) {
  const pending = new Set<string>();
  const blocked = new Map<string,string>();
  return {
    async write(id:string,input:Record<string,unknown>) {
      const {requestId, operation} = input;
      if (typeof requestId !== 'string' || !/^[A-Za-z0-9-]{16,80}$/u.test(requestId) || !isBodyCareOperation(operation))
        throw Error('身体照料请求无效');
      const signature = JSON.stringify([operation,input.temperature,input.humidity,input.expectedRevision,input.sheltered,input.episodeId]);
      let message = '身体照料已保存';
      let moved = false;
      const state = await uow.applyCurrent(id,draft=>{
        const now = clock();
        advanceBodyHealth(draft,now);
        if (!rememberBodyRequest(draft,requestId,signature)) return {};
        if (operation === 'body-environment') {
          configureBodyEnvironment(draft,now,input);
          message = '桌面环境已更新';
        } else if (operation === 'body-shelter') {
          if (input.sheltered === false) {
            leaveBodyShelter(draft,now);
            message = '大肥鱼已离开休养区';
          } else if (input.sheltered === true) {
            if (isUnconscious(draft.humanity)) throw Error('大肥鱼昏迷了，请先抢救');
            returnToDesktop(draft);
            enterBodyShelter(draft,now);
            moved = true;
            message = '大肥鱼已经安置在桌面休养区';
          } else throw Error('请选择安置或结束休养');
        } else {
          rescueBody(draft,now,input.episodeId);
          returnToDesktop(draft);
          draft.humanity.sleeping = false;
          draft.humanity.restingUntil = 0;
          setSpiritRest(draft.life,'awake',now);
          moved = true;
          message = '大肥鱼醒了，身体正在恢复';
        }
        return {};
      });
      if (moved) interrupt(id);
      return {message, health:bodyHealthView(state.humanity)};
    },
    observe(state:CanonicalEnvelope) {
      const {petId:id,humanity} = state;
      const reason = workHealthBlock(humanity);
      if (reason) {
        if (blocked.get(id) !== reason) interrupt(id);
        blocked.set(id,reason);
      } else blocked.delete(id);
      const shouldAct = shouldSeekShelter(state) || (reason && activeUnsafeWork(state));
      if (!shouldAct || pending.has(id)) return;
      pending.add(id);
      return uow.applyCurrent(id,draft=>{
        const now = clock();
        if (workHealthBlock(draft.humanity) && activeUnsafeWork(draft)) haltWork(draft);
        if (shouldSeekShelter(draft)) {
          returnToDesktop(draft);
          enterBodyShelter(draft,now);
        }
        return {};
      }).finally(()=>pending.delete(id));
    }
  };
}
