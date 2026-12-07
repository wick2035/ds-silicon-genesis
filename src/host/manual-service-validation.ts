import {validateProposal} from '../kernel/index.js';
import type {ActionProposal,LifeState} from '../kernel/types.js';
import type {CanonicalEnvelope} from '../storage/postgres.js';

export const PET_REQUEST_MAX_AGE_MS = 15_000;
export const PET_COOLDOWN_MESSAGE = '刚摸过头，请稍等一会儿';
export const PET_EXPIRED_MESSAGE = '摸摸请求已过期，请重新操作';

export function petIsOnCooldown(humanity:CanonicalEnvelope['humanity'], now:number):boolean {
  const cooldowns=humanity.cooldowns as {pet?:number}|undefined;
  return (cooldowns?.pet??0)>now;
}

/** The marker and event are created only by the authenticated host service. */
export function validateManualService(draft:CanonicalEnvelope,state:LifeState,proposal:ActionProposal):void {
  const marker=(draft.legacy as Record<string,any>).manualServiceRequests?.[proposal.id];
  const event=draft.life.events.find(e=>e.eventId===marker?.sourceId);
  const roots=(event?.payload as {sourceIds?:string[]}|undefined)?.sourceIds;
  const expected=[marker?.sourceId];
  if(proposal.actionType==='learning.observe' && proposal.parameters.legacyCommand==='/好奇'){
    if(!Array.isArray(roots)||roots.length!==1||typeof roots[0]!=='string')throw Error('好奇探索缺少经历来源');
    expected.push(roots[0]);
  }
  if(!['service.sweet','service.buy-rice','care.feed','care.water','care.pet','care.play','care.soothe','care.accompany','service.eat-rice','body.sleep','body.wake','learning.observe','image.observe'].includes(proposal.actionType) || marker?.kind!==proposal.actionType || proposal.sourceIds.length!==expected.length || !expected.every((id,i)=>proposal.sourceIds[i]===id) || !event || event.source!=='user' || event.actorId!=='dad' || (event.payload as any)?.kind!==proposal.actionType || event.type!=='service.requested' || (event.payload as any)?.actionId!==proposal.id) throw Error('手动服务来源无效');
  // Existing installations already grant physical parent care via care.feed.
  // Derive older installations' care capabilities for this validated request only.
  const parentCare=state.constraints.capabilities.find(c=>c.name==='care.feed'&&c.enabled);
  const capabilities=['care.water','care.pet','care.play','care.soothe','care.accompany'].includes(proposal.actionType) && parentCare && !state.constraints.capabilities.some(c=>c.name===proposal.actionType) ? [...state.constraints.capabilities,{...parentCare,name:proposal.actionType}] : state.constraints.capabilities;
  const manualCare=proposal.actionType.startsWith('care.');
  validateProposal({...state,constraints:{...state.constraints,paused:false,
    capabilities:manualCare?capabilities.map(c=>c.name===proposal.actionType?{...c,physical:false}:c):capabilities}},proposal);
}
