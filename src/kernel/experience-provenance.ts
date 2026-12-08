import type {LifeEvent} from './types.js';

export const EXPERIENCE_RULE='经历来源有区别。observed 是已观察的状态或结果。speech 是某人确实说过的话，只证明发言。scenario 是聊天括号里的角色剧情，可以讨论或回忆为剧情。edited 是用户修订的内容，按修订时的来源表述。subjective 是自己的感受、念头或过去说过的话。intent 只表示请求、排队或派发。reported 和 inferred 仍需要保留来源和不确定性。只有身体记录和真实回执可以证明伤势、实际操作和状态变化。';

export function scenarioText(text:string):string {
  return Array.from(text.matchAll(/（([^（）]+)）|\(([^()]+)\)/gu),match=>(match[1]??match[2]).replace(/\s+/gu,' ').trim())
    .filter(Boolean).join('；');
}

export function experienceProvenance(event:LifeEvent) {
  const payload=event.payload as Record<string,unknown>|undefined;
  if(event.evidenceLevel==='fictional')return 'scenario';
  if(event.type==='conversation.user'||event.type==='social.message')
    return typeof payload?.text==='string'&&scenarioText(payload.text)?'scenario':'speech';
  if(event.type==='management.memory'||event.type==='memory.corrected'||event.source==='database-maintenance')return 'edited';
  if(event.type.startsWith('self.')||event.type==='conversation.assistant')return 'subjective';
  if(event.type.endsWith('.requested')||event.type==='action.pending'||event.type==='action.dispatched')return 'intent';
  if(event.evidenceLevel==='observed'||event.evidenceLevel==='verified')return 'observed';
  return event.evidenceLevel;
}
