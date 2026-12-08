import {operatorName,presenceContext} from '../kernel/operator-presence.js';
import type {LifeEvent} from '../kernel/types.js';
import type {CanonicalEnvelope} from '../storage/postgres.js';
import type {BodyObservationDraft,UnitOfWork} from '../storage/uow.js';
import type {DurableCognitiveBudget} from './cognitive-budget.js';
import {runReaction} from './reaction-response.js';
import {isUnconscious} from './body-health.js';

type Model={agentDefaultModel:{currentSelection():{provider:string;model:string}};llm:{stream(options:unknown):AsyncIterable<any>}};
export type PrepareImpactReply=(draft:BodyObservationDraft,event:LifeEvent)=>(()=>void)|undefined;

/** Reserve with the body observation. Only a successful commit starts speech. */
export function createImpactReplies(budget:DurableCognitiveBudget,model:Model,uow:UnitOfWork,signal:AbortSignal,
  persona:string,publish:(text:string,preview?:boolean)=>void) {
  const active=new Map<string,{source:string;controller:AbortController}>();
  const system=persona+'\n你刚受到一次真实的身体刺激。用自己的口吻直接说一句十五字以内的即时反应，只输出这句话。碰撞原因未知时不要怪罪任何人。';
  const prepare:PrepareImpactReply=(draft,event)=>{
    const {petId,eventId}=event;
    const {event:kind,detail}=event.payload as {event:string;detail:{count?:number;edge?:string;speed?:number}};
    const edges:Record<string,string>={left:'左侧墙壁',right:'右侧墙壁',floor:'地面',ceiling:'顶部'};
    const stimulus=kind==='knock'?`${operatorName(event)}刚刚连续敲了你 ${detail.count} 下。`:
      `你刚刚撞到${edges[detail.edge!]??'边界'}，碰撞速度 ${detail.speed} 像素/秒。${event.actorId==='dad'?`是${operatorName(event)}拖动或抛出后发生的。`:'起因未知。'}`;
    let ticket:object|undefined,reservationError:unknown;
    try{ticket=budget.reserveInteractive(draft);}
    catch(error){reservationError=error;}
    return ()=>{
      active.get(petId)?.controller.abort();
      const controller=new AbortController();
      active.set(petId,{source:eventId,controller});
      const current=AbortSignal.any([signal,controller.signal]);
      let completeSentence='';
      const generate=(turn:AbortSignal)=>{
        if(!ticket)return Promise.reject(reservationError);
        return budget.runInteractiveReserved(petId,ticket,async()=>{
          let text='',previewAt=-Infinity,preview='';
          for await(const part of model.llm.stream({...model.agentDefaultModel.currentSelection(),system:[system,presenceContext(draft)].filter(Boolean).join('\n'),
            messages:[{role:'user',content:stimulus}],reasoningEffort:'low',maxTokens:96,signal:turn})){
            if(part.type!=='text')continue;
            text+=part.text;
            if(turn.aborted)continue;
            const words=text.trim(),sentence=words.match(/^(.+?[。！？!?])/su)?.[1];
            if(/[\p{L}\p{N}]/u.test(words) && words!==preview && (sentence&&!completeSentence || performance.now()-previewAt>=100)){
              publish(words,true);preview=words;previewAt=performance.now();
              if(sentence)completeSentence=sentence;
            }
          }
          return text.trim();
        });
      };
      void runReaction(generate,'physical',current).then(async result=>{
        const spoken=result&&!result.fallback?result.text:completeSentence;
        if(result&&!current.aborted)publish(spoken||result.text);
        if(!spoken||signal.aborted)return;
        await uow.applyCurrent(petId,latest=>{
          if(Object.hasOwn(latest.life.invalidSources,eventId)||!latest.life.events.some(e=>e.eventId===eventId))return {};
          const at=new Date().toISOString();
          latest.life.events.push({eventId:eventId+':reply',petId,type:'conversation.assistant',source:'desktop',
            occurredAt:at,receivedAt:at,causationId:eventId,evidenceLevel:'inferred',payload:{text:spoken,sourceIds:[eventId]}});
          return {};
        });
      }).catch(()=>console.error('[impact] 互动回复未能保存')).finally(()=>{
        if(active.get(petId)?.controller===controller)active.delete(petId);
      });
    };
  };
  return {prepare,observe(state:CanonicalEnvelope){
    const turn=active.get(state.petId);
    if(turn && (isUnconscious(state.humanity)||Object.hasOwn(state.life.invalidSources,turn.source)))turn.controller.abort();
  }};
}
