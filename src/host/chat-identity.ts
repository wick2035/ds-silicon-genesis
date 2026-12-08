import {speakerLabel} from '../kernel/speech-provenance.js';
import type {LifeEvent} from '../kernel/types.js';

/** The owner's two private entry points share one conversation. Group
 * conversations remain separate, including when the owner participates. */
export function isOwnerPrivateConversation(event:LifeEvent):boolean {
  return ['conversation.user','conversation.assistant'].includes(event.type) &&
    ['desktop','legacy','qq-c2c'].includes(event.source);
}

export function groupSpeaker(actorId:string|undefined,roleplayActor?:'gpt'):string {
  return speakerLabel(actorId,roleplayActor,'身份未确认的群友');
}
