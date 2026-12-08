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

/** A general wake job can still be busy when the next minute begins. */
export function watchSurvivalSpeech(run:(petId:string,signal:AbortSignal)=>Promise<void>,signal:AbortSignal,onError:()=>void) {
  let petId:string|undefined,timer:ReturnType<typeof setTimeout>|undefined,lastMinute=-1,running=false;
  const clear=()=>{if(timer){clearTimeout(timer);timer=undefined;}};
  signal.addEventListener('abort',clear,{once:true});
  const schedule=()=>{
    if(!petId||timer||running||signal.aborted)return;
    const now=Date.now(),currentMinute=Math.floor(now/minute);
    timer=setTimeout(()=>{
      timer=undefined;
      if(!petId||signal.aborted)return;
      running=true;
      lastMinute=Math.floor(Date.now()/minute);
      void run(petId,signal).catch(()=>{if(!signal.aborted)onError();}).finally(()=>{running=false;schedule();});
    },currentMinute===lastMinute?(currentMinute+1)*minute-now:0);
    timer.unref();
  };
  return (state:CanonicalEnvelope)=>{
    if(canRunSurvivalSpeech(state))petId=state.petId;
    else {petId=undefined;clear();}
    schedule();
  };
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
    const history=privateConversationHistory(snapshot.life,[],12,clock());
    const lastAppeal=history.slice().reverse().find(event=>event.eventId.startsWith('survival-speech:'));
    const recent=history.filter(event=>!event.eventId.startsWith('survival-speech:')||event===lastAppeal).slice(-8);
    const pendingRelief=lastAppeal&&snapshot.life.events.every(event=>event.occurredAt<=lastAppeal.at||event.type!=='body.health'||
      !['shelter','rescued','recovered','stabilized'].includes((event.payload as {kind?:string}|null)?.kind??''));
    const system=[persona,OPERATOR_RULE,CONVERSATION_CONTINUITY,COMPANION_PERSONALITY,
      bodyHealthPrompt(snapshot.humanity,snapshot.life),
      pendingRelief?'上次已经发出了一条消息，此后没有确认送医、抢救或稳定下来。若你仍难受，这一次是在等待无果后重新判断。你可以让对方听见你已经等不动了，越慌越可能先说一句很短的央求，急得连关键的字都叠着说，再告诉他怎么帮你。':'',
      presenceContext(snapshot),
      '这一刻桌面上没有正在进行的对话。你仍清醒，可以自己决定要不要留一条桌面消息。基于眼下的体感和你真正还做得到的事重新判断。假如撑下去会让你失去最后的求救机会，想想现在还有谁能帮你，你真正愿意怎样开口。求助时依据在场记录叫人，也可以直接说“你”。旧的赌气和对方催你说的话都不是你眼下的理由。只输出你自己要说的一条短消息。决定沉默就只输出 <quiet/>。'].filter(Boolean).join('\n');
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
