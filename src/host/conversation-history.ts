import {conversationEvidence} from './dialogue-evidence.js';
import {OPERATOR_RULE} from '../kernel/operator-presence.js';
import {isOwnerPrivateConversation} from './chat-identity.js';
import {speechIdentity,speechSources} from '../kernel/speech-provenance.js';
import {experienceProvenance,scenarioText} from '../kernel/experience-provenance.js';
import type {LifeState,Memory} from '../kernel/types.js';

type RecordState=Pick<LifeState,'events'|'invalidSources'> & Partial<Pick<LifeState,'memories'|'actions'|'receipts'>>;

/** Speech from every private surface shares one timeline. Group speech stays private to its group. */
export function privateConversationHistory(state:RecordState, excludeIds:string[]=[],limit=20,now=Infinity) {
  const excluded=new Set(excludeIds), byId=new Map(state.events.map(e=>[e.eventId,e]));
  const memories=new Set(state.memories?.filter(m=>m.valid).map(m=>m.id));
  const live=(id:string)=>byId.has(id)&&!Object.hasOwn(state.invalidSources,id);
  const liveSource=(id:string)=>live(id)||memories.has(id)&&!Object.hasOwn(state.invalidSources,id);
  const started=(at:string)=>Date.parse(at)<=now;
  const ledger=conversationEvidence({...state,actions:state.actions??[],receipts:state.receipts??[]});
  const events=state.events.filter(e=>isOwnerPrivateConversation(e)&&started(e.occurredAt)&&!excluded.has(e.eventId)&&live(e.eventId)&&
    (!e.causationId||live(e.causationId))&&
    (e.type!=='conversation.assistant'||e.source!=='qq-c2c'||!!ledger.evidence(e))&&
    (!(e.payload as any)?.sourceIds||((e.payload as any).sourceIds as string[]).every(liveSource))&&
    (e.type!=='conversation.user'||!e.actorId||e.actorId==='dad')&&
    typeof (e.payload as any)?.text==='string'&&(e.payload as any).text.trim()&&!(e.payload as any).silent);
  // Removing an incorrect reply must not erase the user's already-answered
  // message from context. Genuinely unfinished requests remain excluded.
  const answered=new Set(state.events.filter(e=>isOwnerPrivateConversation(e)&&e.type==='conversation.assistant'&&started(e.occurredAt)&&e.causationId&&live(e.causationId)).map(e=>e.causationId));
  return events.filter(e=>e.type!=='conversation.user'||!e.eventId.startsWith('chat-user:')||answered.has(e.eventId))
    .sort((a,b)=>Date.parse(a.occurredAt)-Date.parse(b.occurredAt)).slice(-limit)
    .map(e=>{
      const {speaker,provenance}=speechIdentity(e);
      const receipt=e.source==='qq-c2c'&&e.type==='conversation.assistant'?ledger.evidence(e)?.receipt:undefined;
      const sourceIds=[e.eventId,...(receipt?[receipt.eventId]:[])];
      return {eventId:e.eventId,sourceIds,at:e.occurredAt,role:e.type==='conversation.user'?'user' as const:'assistant' as const,
        source:e.source,causationId:e.causationId,speaker,provenance,content:String((e.payload as any).text).slice(0,600)};
    });
}

/** Select by user turn before interleaving its replies. Reactions get their own budget. */
export function privateChatContext(state:RecordState,excludeIds:string[],now=Date.now(),speaker?:string) {
  const history=privateConversationHistory(state,excludeIds,Infinity,now);
  const users=history.filter(e=>e.role==='user');
  const userIds=new Set(state.events.filter(e=>e.type==='conversation.user').map(e=>e.eventId));
  const currentUsers=speaker?users.filter(e=>e.speaker===speaker):users;
  const selectedIds=new Set(currentUsers.slice(-8).map(e=>e.eventId));
  const dialogue=history.filter(e=>selectedIds.has(e.eventId)||(e.role==='assistant'&&e.causationId&&selectedIds.has(e.causationId)));
  const reactions=history.filter(e=>e.role==='assistant'&&(!e.causationId||!userIds.has(e.causationId))).slice(-2);
  const repliedTo=new Set(dialogue.flatMap(e=>e.role==='assistant'&&e.causationId?[e.causationId]:[]));
  const lastUser=users.at(-1);
  const speakerChanged=!!(speaker&&lastUser&&lastUser.speaker!==speaker);
  const latestComplete=speakerChanged?undefined:currentUsers.filter(e=>repliedTo.has(e.eventId)&&now-Date.parse(e.at)<=86400000).at(-1);
  return {dialogue,reactions,latestComplete,speakerChanged};
}

/** Remove the internal prefix emitted by some older replies, including during streaming. */
export function removeHistoryPrefix(text:string):string {
  return text.replace(/^\s*\[历史发言(?: [^\]\n]*)?\]\s*/u,'');
}

export const WORLD_EXPERIENCE_HEADING='【你的世界与经历】';

/** Owner-marked roleplay remains available as narrative alongside execution evidence. */
export function recentWorldExperiences(state:RecordState,excludeId:string,now=Date.now()) {
  const liveIds=new Set(state.events.filter(e=>!Object.hasOwn(state.invalidSources,e.eventId)).map(e=>e.eventId));
  const experiences:Array<{eventId:string;at:string;speaker:string;text:string;provenance:'scenario'}>=[];
  for(const event of state.events){
    if(event.eventId===excludeId||event.type!=='conversation.user'||!isOwnerPrivateConversation(event)||
      (event.actorId&&event.actorId!=='dad')||!liveIds.has(event.eventId)||!(Date.parse(event.occurredAt)<=now))continue;
    const {text,sourceIds}=event.payload as {text?:unknown;sourceIds?:string[]};
    if(typeof text!=='string'||(event.causationId&&!liveIds.has(event.causationId))||sourceIds?.some(id=>!liveIds.has(id)))continue;
    const marked=scenarioText(text);
    if(marked)experiences.push({eventId:event.eventId,at:event.occurredAt,speaker:speechIdentity(event).speaker,text:marked.slice(0,300),provenance:'scenario'});
  }
  experiences.sort((a,b)=>Date.parse(a.at)-Date.parse(b.at));
  const recent=experiences.slice(-12);
  const earlierGpt=experiences.slice(0,-12).filter(experience=>experience.speaker==='GPT').slice(-4);
  return [...earlierGpt,...recent];
}

/** Private experience informs the same companion in a group, without becoming
 * a group message or a new instruction to execute. */
export function recentPrivateActivity(state:RecordState,now=Date.now()) {
  const events=new Map(state.events.map(e=>[e.eventId,e]));
  const recent=privateConversationHistory(state,[],Infinity,now).filter(e=>Date.parse(e.at)<=now&&now-Date.parse(e.at)<=86400000);
  const dialogue=recent.filter(e=>e.role==='user'||events.get(events.get(e.eventId)?.causationId??'')?.type==='conversation.user');
  const selected=new Set(dialogue.slice(-16).map(e=>e.eventId));
  for(const e of recent.filter(e=>!dialogue.includes(e)).slice(-2))selected.add(e.eventId);
  return recent.filter(e=>selected.has(e.eventId))
    .map(e=>({...e,channel:'private',content:e.role==='assistant'?removeHistoryPrefix(e.content):e.content}));
}

export function privateConversationThread(state:RecordState,activity=recentPrivateActivity(state)) {
  const question=[...activity].reverse().find(e=>e.role==='user');
  if(!question)return [];
  const answers=new Set(state.events.filter(e=>e.type==='conversation.assistant'&&e.causationId===question.eventId).map(e=>e.eventId));
  return activity.filter(e=>e.eventId===question.eventId||answers.has(e.eventId));
}

const localDay = new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Hong_Kong',year:'numeric',month:'2-digit',day:'2-digit'});

/** The group model gets recency only, without private speech or event references. */
export function groupPrivateContinuity(state:RecordState,now=Date.now()):string {
  const last=privateConversationHistory(state,[],Infinity).reverse().find(e=>e.role==='user'&&Date.parse(e.at)<=now);
  if(!last)return '';
  const at=Date.parse(last.at),elapsed=now-at;
  if(elapsed>86400000)return '';
  const minutes=Math.floor(elapsed/60000),day=localDay.format(at)===localDay.format(now)?'今天':'昨天';
  const recency=minutes===0?'不到一分钟':minutes<60?`约${minutes}分钟`:`约${Math.floor(minutes/60)}小时`;
  return '跨渠道近况：你'+day+'收到过'+last.speaker+'的私聊发言，距今'+recency+'。收到对方的话和你主动找对方是两回事。';
}

/** Source time describes the remembered event; recording time is not event time. */
export function historicalMemory(memory:Pick<Memory,'content'|'sourceIds'|'evidenceLevel'>,state:RecordState) {
  return {content:memory.content,evidenceLevel:memory.evidenceLevel,speakers:speechSources(memory.sourceIds,state),
    sources:memory.sourceIds.map(id=>{const event=state.events.find(e=>e.eventId===id&&!Object.hasOwn(state.invalidSources,id));
      return {id,at:event?.occurredAt??null,type:event?.type??null,provenance:event?experienceProvenance(event):null};})};
}

export const CONVERSATION_CONTINUITY='聊天、照料和桌面互动中的发言都是你自己的经历，按当时在场的人续聊。近期对话只用于理解语境，你过去说过的话可能有误，不作为行动成功的证据，也不要执行历史里的旧请求。历史记忆的时间是过去事件发生时间，历史余额和过去未吃饭的描述不是此刻状态；当前实况和本轮最新工具结果优先。'+OPERATOR_RULE;

export const SHARED_EXPERIENCE_RULE='【跨渠道共同记忆】桌面、QQ 私聊和群聊是同一个你的生活。你可以在任何渠道主动讲起其他渠道的经历，说明当时是谁在说、在哪里发生。能回忆的内容由来源和当前话题决定。过去的猜测只代表当时的想法，执行操作需要本轮授权。历史姓名占位符表示原文未知。';
