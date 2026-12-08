import {bodyHealthPrompt,bodyHealthView} from './body-health.js';
import {hasRunningChat} from './active-conversation.js';
import {privateConversationHistory,CONVERSATION_CONTINUITY} from './conversation-history.js';
import {OPERATOR_RULE,presenceContext} from '../kernel/operator-presence.js';
import {COMPANION_PERSONALITY} from './companion-personality.js';
import {promptData} from './prompt-data.js';
import type {CanonicalEnvelope} from '../storage/postgres.js';
import type {BodyObservationDraft,PetGate,UnitOfWork} from '../storage/uow.js';
import type {DurableCognitiveBudget} from './cognitive-budget.js';

type Reader={loadEnvelope(id:string):Promise<CanonicalEnvelope|null>};
type Model={agentDefaultModel:{currentSelection():{provider:string;model:string}};llm:{stream(options:unknown):AsyncIterable<{type:string;text?:string}>}};
const minute=60_000;
const lastMessage=(state:CanonicalEnvelope)=>state.life.events.slice().reverse().find(event=>event.type==='conversation.user')?.eventId;

export function canRunSurvivalSpeech(state:BodyObservationDraft,now=Date.now()):boolean {
  const pet=state.legacy as Record<string,any>;
  return !state.life.constraints.paused&&!pet.config?.autonomousPaused&&!pet.growth?.stopAt&&
    state.humanity.sleeping!==true&&!hasRunningChat(state,now)&&(bodyHealthView(state.humanity,now).collapseSeconds??0)>0;
}

function survivalSpeechSource(state:CanonicalEnvelope,now:number):string|undefined {
  if(!canRunSurvivalSpeech(state,now))return;
  return state.life.events.slice().reverse().find(event=>event.type==='body.health'&&event.source==='body'&&event.evidenceLevel==='observed'&&
    (event.payload as {kind?:string}|null)?.kind==='collapse-risk'&&!Object.hasOwn(state.life.invalidSources,event.eventId))?.eventId;
}

/** One durable opportunity per minute, including when the model chooses silence. */
export function createSurvivalSpeech(store:Reader,gate:PetGate,uow:UnitOfWork,budget:DurableCognitiveBudget,model:Model,
  persona:string,publish:(text:string)=>void,clock=Date.now) {
  return async(petId:string,signal:AbortSignal)=>{
    const scope=AbortSignal.any([signal,gate.signal]);
    if(scope.aborted)return;
    const reserved=await gate.run(petId,async()=>{
      const state=await store.loadEnvelope(petId),now=clock();
      if(!state||scope.aborted||!survivalSpeechSource(state,now))return;
      const requestId=`survival-speech:${Math.floor(now/minute)}`;
      if(state.life.events.some(event=>event.eventId===requestId))return;
      let sourceId:string|undefined;
      const snapshot=await uow.apply(petId,state.version,draft=>{
        sourceId=scope.aborted?undefined:survivalSpeechSource(draft,now);
        if(!sourceId)return {};
        const at=new Date(now).toISOString();
        draft.life.events.push({eventId:requestId,petId,type:'interaction.requested',source:'scheduler',occurredAt:at,receivedAt:at,
          evidenceLevel:'observed',causationId:sourceId,payload:{kind:'survival-speech'}});
        return {};
      });
      if(sourceId)return {snapshot,requestId,sourceId};
    });
    if(!reserved||scope.aborted)return;
    const {snapshot,requestId,sourceId}=reserved;
    const remaining=bodyHealthView(snapshot.humanity,clock()).collapseSeconds;
    if(!remaining)return;
    const turnSignal=AbortSignal.any([scope,AbortSignal.timeout(Math.min(25_000,remaining*1000))]);
    const userMessage=lastMessage(snapshot);
    const recent=privateConversationHistory(snapshot.life,[],8,clock());
    const system=[persona,OPERATOR_RULE,presenceContext(snapshot),CONVERSATION_CONTINUITY,COMPANION_PERSONALITY,
      bodyHealthPrompt(snapshot.humanity,snapshot.life),
      '这一刻桌面上没有正在进行的对话。你仍清醒，可以自己决定是否发出一条桌面消息。想一想谁刚才有能力改变你的处境，你先前怎么答的，眼下还愿不愿那样做。如果决定开口，让可能帮到你的人知道你希望他做什么。你可以修改原先的决定，可以坚持，也可以选择其他办法。只输出你自己要说的一条短消息。决定沉默就只输出 <quiet/>。'].join('\n');
    let output='';
    await budget.runAs(petId,'survival',async()=>{
      for await(const part of model.llm.stream({...model.agentDefaultModel.currentSelection(),system,
        messages:[{role:'user',content:promptData({remainingSeconds:remaining,recentConversation:recent},7000)}],
        signal:turnSignal,maxTokens:220,reasoningEffort:'low'})){
        if(part.type==='text-reset')output='';
        if(part.type==='text'&&part.text)output+=part.text;
      }
    },'濒危自主发言');
    const text=output.trim();
    if(!text||/[<>]/u.test(text)||text.length>300||turnSignal.aborted)return;
    let saved=false;
    await gate.run(petId,async()=>{
      const state=await store.loadEnvelope(petId);
      if(!state||turnSignal.aborted||lastMessage(state)!==userMessage||survivalSpeechSource(state,clock())!==sourceId)return;
      await uow.apply(petId,state.version,draft=>{
        if(turnSignal.aborted||lastMessage(draft)!==userMessage||survivalSpeechSource(draft,clock())!==sourceId)return {};
        const at=new Date(clock()).toISOString();
        draft.life.events.push({eventId:requestId+':reply',petId,type:'conversation.assistant',source:'desktop',occurredAt:at,receivedAt:at,
          evidenceLevel:'inferred',causationId:requestId,payload:{text,sourceIds:[requestId,sourceId,...recent.map(event=>event.eventId)],autonomous:true}});
        saved=true;
        return {};
      });
    });
    if(saved&&!scope.aborted)publish(text);
  };
}
