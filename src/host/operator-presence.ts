import {randomUUID} from 'node:crypto';
import {operatorMode,type OperatorMode} from '../kernel/operator-presence.js';
import type {CanonicalEnvelope} from '../storage/postgres.js';
import type {UnitOfWork} from '../storage/uow.js';
import {isUnconscious} from './body-health.js';

type Reader = {loadEnvelope(id:string):Promise<CanonicalEnvelope|null>};
export type OperatorPresenceResult={mode:OperatorMode;reply?:string};

export function createOperatorPresence(store:Reader,uow:Pick<UnitOfWork,'applyCurrent'>) {
  return async (petId:string,mode?:OperatorMode,source:'helper'|'life-ui'='helper'):Promise<OperatorPresenceResult>=>{
    if(mode===undefined){
      const state=await store.loadEnvelope(petId);
      if(!state)throw Error('生命档案暂不可用');
      return {mode:operatorMode(state)};
    }
    const eventId='operator:'+randomUUID();
    let reply:string|undefined;
    const state=await uow.applyCurrent(petId,draft=>{
      reply=undefined;
      if(operatorMode(draft)===mode)return {};
      draft.legacy.operatorMode=mode;
      const stamp=new Date().toISOString();
      draft.life.events.push({eventId,petId,type:'operator.presence',source,
        occurredAt:stamp,receivedAt:stamp,evidenceLevel:'observed',payload:{mode,text:mode==='gpt'?'爸爸不在，GPT 来了。':'爸爸回来了。'}});
      if(!isUnconscious(draft.humanity)){
        reply=mode==='gpt'?'GPT 来啦，陪本鱼说会儿话吧。':'爸爸回来啦！本鱼在这儿呢。';
        draft.life.events.push({eventId:eventId+':reply',petId,type:'conversation.assistant',source:'desktop',
          occurredAt:stamp,receivedAt:stamp,evidenceLevel:'observed',causationId:eventId,payload:{text:reply,sourceIds:[eventId],listener:mode}});
      }
      return {};
    });
    return {mode:operatorMode(state),...(reply?{reply}:{})};
  };
}
