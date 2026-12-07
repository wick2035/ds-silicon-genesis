import {randomUUID} from 'node:crypto';
import {operatorMode,type OperatorMode} from '../kernel/operator-presence.js';
import type {CanonicalEnvelope} from '../storage/postgres.js';
import type {UnitOfWork} from '../storage/uow.js';

type Reader = {loadEnvelope(id:string):Promise<CanonicalEnvelope|null>};

export function createOperatorPresence(store:Reader,uow:Pick<UnitOfWork,'applyCurrent'>) {
  return async (petId:string,mode?:OperatorMode,source:'helper'|'life-ui'='helper'):Promise<OperatorMode>=>{
    if(mode===undefined){
      const state=await store.loadEnvelope(petId);
      if(!state)throw Error('生命档案暂不可用');
      return operatorMode(state);
    }
    const state=await uow.applyCurrent(petId,draft=>{
      if(operatorMode(draft)===mode)return {};
      draft.legacy.operatorMode=mode;
      const stamp=new Date().toISOString();
      draft.life.events.push({eventId:'operator:'+randomUUID(),petId,type:'operator.presence',source,
        occurredAt:stamp,receivedAt:stamp,evidenceLevel:'observed',payload:{mode,text:mode==='gpt'?'爸爸不在，GPT 来了。':'爸爸回来了。'}});
      return {};
    });
    return operatorMode(state);
  };
}
