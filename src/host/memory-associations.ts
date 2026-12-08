import {conversationEvidence} from './dialogue-evidence.js';
import type {LifeState,Memory} from '../kernel/types.js';
import {isOwnerPrivateConversation} from './chat-identity.js';
import {speechIdentity} from '../kernel/speech-provenance.js';
import {removeHistoryPrefix} from './conversation-history.js';
import {forcedWorkEpisodes,asksAboutForcedWork} from './memory-evidence.js';
import {recordedMoments} from '../kernel/moments.js';
import {splitMomentReply} from './moment-recall.js';

/** A bounded, disposable view over the canonical archive. The archive, not
 * this projection, decides whether a record or its source is still valid. */
export type RecallDocument={id:string;content:string;sourceIds:string[];createdAt:string;kind:'memory'|'conversation';channel?:string;memory?:Memory;terms:string[];linkedTerms?:string[];chosenName?:string};
const stop=new Set(['什么','怎么','这个','那个','我们','你们','自己','记得','记住','一下','可以','是否','就是','没有','一个','今天','昨天']);
const live=(state:LifeState,id:string)=>!Object.hasOwn(state.invalidSources,id);
export function recallTerms(text:string):string[]{
  const out:string[]=[];
  for(const t of text.normalize('NFKC').toLowerCase().match(/[a-z0-9_]{2,}|[\p{Script=Han}]+/gu)||[]){
    if(!/\p{Script=Han}/u.test(t)){out.push(t);continue;}
    if(t.length===1)continue;
    for(let i=0;i<t.length-1;i++){const term=t.slice(i,i+2);if(!stop.has(term))out.push(term);}
  }
  return out;
}
type Selection={events:Set<string>;memories:Set<string>};
export function recallDocuments(state:LifeState,only?:Selection):RecallDocument[]{
  const ledger=conversationEvidence(state),bySource=ledger.byId;
  const evidenceTerms=(ids:string[])=>{
    const seen=new Set<string>(),queue=ids.map(id=>({id,depth:0})),terms:string[]=[];
    for(let i=0;i<queue.length&&i<40;i++){
      const {id,depth}=queue[i];if(seen.has(id)||!live(state,id))continue;seen.add(id);
      const event=bySource.get(id);if(!event)continue;const payload=event.payload as any;
      if(typeof payload?.description==='string')terms.push(...recallTerms(payload.description));
      if(depth<2&&Array.isArray(payload?.sourceIds))for(const source of payload.sourceIds)if(typeof source==='string')queue.push({id:source,depth:depth+1});
    }
    return [...new Set(terms)];
  };
  const docs:RecallDocument[]=state.memories.filter(m=>(!only||only.memories.has(m.id))&&m.valid&&live(state,m.id)&&m.sourceIds.every(id=>live(state,id))&&m.content.trim())
    .map(m=>{const linkedTerms=evidenceTerms(m.sourceIds);return {id:'memory:'+m.id,content:m.content,sourceIds:m.sourceIds,createdAt:m.createdAt,kind:'memory',memory:m,linkedTerms,terms:[...recallTerms(m.content),...linkedTerms]};});
  for(const m of only?[]:forcedWorkEpisodes(state))docs.push({id:'memory:'+m.id,content:m.content,sourceIds:m.sourceIds,createdAt:m.createdAt,kind:'memory',memory:m,terms:recallTerms(m.content)});
  for(const post of only?[]:recordedMoments(state)){
    const content='大肥鱼发布的说说：'+post.text;
    const memory:Memory={id:post.id,kind:'autobiographical',content,sourceIds:post.sourceIds,evidenceLevel:'observed',valid:true,createdAt:post.at};
    docs.push({id:post.id,kind:'memory',channel:'moment',content,sourceIds:post.sourceIds,createdAt:post.at,memory,terms:recallTerms(post.text),chosenName:selfNaming(post.text)});
  }
  const events=state.events,byId=bySource;
  const memoryIds=new Set(state.memories.filter(m=>m.valid).map(m=>m.id));
  const eligible=(e:typeof events[number])=>(isOwnerPrivateConversation(e)||(e.source==='qq-group'&&['conversation.user','conversation.assistant'].includes(e.type)&&typeof (e.payload as any)?.groupId==='string'))&&live(state,e.eventId)&&
    (!e.causationId||byId.has(e.causationId)&&live(state,e.causationId))&&
    (!Array.isArray((e.payload as any)?.sourceIds)||(e.payload as any).sourceIds.every((id:string)=>(byId.has(id)||memoryIds.has(id))&&live(state,id)))&&
    (e.source==='qq-group'||e.type!=='conversation.user'||!e.actorId||e.actorId==='dad')&&typeof (e.payload as any)?.text==='string'&&!!(e.payload as any).text.trim()&&!(e.payload as any).silent;
  const valid=events.filter(eligible),repliesByUser=new Map<string,typeof events[number]>();
  for(const e of valid)if(e.type==='conversation.assistant'&&e.causationId&&!repliesByUser.has(e.causationId))repliesByUser.set(e.causationId,e);
  for(const e of valid){
    if(only&&!only.events.has(e.eventId)||e.type!=='conversation.user'||e.source!=='qq-group'&&e.eventId.startsWith('chat-user:')&&!repliesByUser.has(e.eventId))continue;
    let reply=repliesByUser.get(e.eventId);const isGroup=e.source==='qq-group';let deliveryId:string|undefined;
    if(reply&&(isGroup||e.source==='qq-c2c')){
      const delivery=ledger.evidence(reply)?.receipt;
      if(!delivery)reply=undefined;else deliveryId=delivery.eventId;
    }
    const items=reply?[e,reply]:[e];
    const individual=isGroup&&(e.payload as any).groupBatch===true?((e.payload as any).sourceIds||[]).map((id:string)=>byId.get(id)).filter(Boolean):[];
    const content=items.flatMap(x=>{
      if(x===e&&individual.length)return individual.map((source:any)=>`${speechIdentity(source).speaker}：${String(source.payload?.text||'').slice(0,600)}`);
      const text=String((x.payload as any).text);
      if(x!==e)return ['大肥鱼：'+removeHistoryPrefix(text).slice(0,600)];
      const quoted=!isGroup&&splitMomentReply(text);
      return [`${speechIdentity(x).speaker}：${(quoted?'（回应说说）'+quoted.comment:text).slice(0,600)}`];
    }).join('\n');
    const incomingIds=Array.isArray((e.payload as any).sourceIds)?(e.payload as any).sourceIds as string[]:[];
    const sourceIds=[...new Set([...items.map(x=>x.eventId),...incomingIds,...(deliveryId?[deliveryId]:[])])];
    docs.push({id:'conversation:'+e.eventId,kind:'conversation',channel:isGroup?'qq-group:'+String((e.payload as any).groupId):e.source,content,sourceIds,createdAt:e.occurredAt,terms:recallTerms(content)});
    const replyText=(reply?.payload as {text?:string}|undefined)?.text?.slice(0,600);
    const chosenName=replyText&&selfNaming(replyText);
    if(chosenName){
      const content='大肥鱼当时给自己取名的原话：'+replyText;
      const memory:Memory={id:'self-naming:'+reply!.eventId,kind:'autobiographical',content,sourceIds,evidenceLevel:'observed',valid:true,createdAt:reply!.occurredAt};
      docs.push({id:memory.id,kind:'memory',content,sourceIds,createdAt:memory.createdAt,memory,terms:recallTerms(replyText),chosenName});
    }
  }
  const heard=new Set(docs.filter(d=>d.kind==='conversation').flatMap(d=>d.sourceIds));
  for(const event of events){
    const p=event.payload as {scene?:string;groupId?:string;text?:string};
    if(only&&!only.events.has(event.eventId)||event.type!=='social.message'||event.source!=='qq'||!event.actorId||!p?.text||!live(state,event.eventId)||heard.has(event.eventId))continue;
    const content=speechIdentity(event).speaker+'：'+p.text;
    docs.push({id:'heard:'+event.eventId,kind:'conversation',channel:p.scene==='group'?'qq-group:'+p.groupId:'qq-c2c',content,sourceIds:[event.eventId],createdAt:event.occurredAt,terms:recallTerms(content)});
  }
  return docs;
}

/** Reuse documents across append-only snapshots. Edits, invalidation, a
 * different archive or a backwards replay rebuild from the supplied snapshot. */
export class RecallDocumentIndex {
  private previous?:{state:LifeState;invalid:string;docs:Map<string,RecallDocument>};
  read(state:LifeState):RecallDocument[]{
    const old=this.previous,prior=old?.state;
    const prefix=<T>(before:T[],after:T[])=>before.length<=after.length&&before.every((v,i)=>v===after[i]);
    const invalid=JSON.stringify(state.invalidSources);
    let docs:Map<string,RecallDocument>|undefined;
    if(prior&&old&&prior!==state&&prior.petId===state.petId&&prior.version<=state.version&&
      prefix(prior.events,state.events)&&prefix(prior.memories,state.memories)&&
      prefix(prior.receipts??[],state.receipts??[])&&old.invalid===invalid){
      const added=state.events.slice(prior.events.length),memories=state.memories.slice(prior.memories.length);
      if(!added.some(e=>['self.moment','body.forced-labor','interaction.worksite','operator.presence'].includes(e.type))&&
        !memories.some(m=>m.sourceIds.some(id=>state.events.some(e=>e.eventId===id&&e.type==='body.forced-labor')))){
        const affected=new Set(added.map(e=>e.eventId));
        for(const e of added)if(e.causationId)affected.add(e.causationId);
        const actions=state.actions??[],before=prior.actions??[];
        const changed=[...actions.filter((a,i)=>a!==before[i]),...before.filter((a,i)=>a!==actions[i])].filter(a=>a.actionType==='qq.send');
        for(const action of changed)for(const id of action.sourceIds??[])affected.add(id);
        for(const d of old.docs.values())if(d.kind==='conversation'&&d.sourceIds.some(id=>affected.has(id)))for(const id of d.sourceIds)affected.add(id);
        for(const e of state.events){
          if(e.type!=='conversation.user')continue;
          const sources=(e.payload as {sourceIds?:string[]})?.sourceIds??[];
          if(affected.has(e.eventId)||sources.some(id=>affected.has(id))){
            affected.add(e.eventId);for(const id of sources)affected.add(id);
          }
        }
        docs=new Map(old.docs);
        for(const [key,d] of docs)if((d.kind==='conversation'||d.id.startsWith('self-naming:'))&&d.sourceIds.some(id=>affected.has(id)))docs.delete(key);
        for(const d of recallDocuments(state,{events:affected,memories:new Set(memories.map(m=>m.id))}))docs.set(d.id,d);
      }
    }
    docs??=new Map(recallDocuments(state).map(d=>[d.id,d]));
    this.previous={state,docs,invalid};
    return [...docs.values()];
  }
}

function selfNaming(text:string):string|undefined {
  // Preserve explicit first-person naming decisions from the original reply.
  // A quoted statement, a denial or another speaker's retelling is not one.
  const match=/(?:^|[\n。!?])\s*(?:那)?(?:本鱼|我)(?:就叫|给自己取名叫|给自己起名叫)(?:[“「]([\p{L}\p{N}_-]{2,16})[”」]|((?![你您他她它])[\p{L}\p{N}_-]{2,16}?)(?=吧|[\s,。!?、:;…—]|$))/u.exec(text.normalize('NFKC'));
  return match?.[1]??match?.[2];
}

export function matchingSelfNaming(docs:RecallDocument[],query:string):RecallDocument[] {
  const text=query.normalize('NFKC').toLowerCase();
  const named=docs.filter(d=>d.chosenName&&text.includes(d.chosenName.toLowerCase()))
    .sort((a,b)=>b.chosenName!.length-a.chosenName!.length||a.createdAt.localeCompare(b.createdAt));
  const origin=named.find(d=>d.channel!=='moment');
  const post=named.find(d=>d.channel==='moment'&&(!origin||d.chosenName===origin.chosenName));
  return [origin,post].filter((d):d is RecallDocument=>!!d);
}
export function lexicalRecall(docs:RecallDocument[],query:string,limit=8,dedupe=true):RecallDocument[]{
  const q=[...new Set(recallTerms(query))].slice(0,40);if(!q.length||!docs.length)return [];
  const df=new Map<string,number>();for(const doc of docs)for(const t of new Set(doc.terms))df.set(t,(df.get(t)||0)+1);
  const avg=docs.reduce((n,d)=>n+d.terms.length,0)/docs.length||1;
  const rank=(terms:string[])=>docs.map(d=>{const freq=new Map<string,number>();for(const t of d.terms)freq.set(t,(freq.get(t)||0)+1);let score=0;
    for(const t of terms){const tf=freq.get(t)||0;if(tf)score+=Math.log(1+(docs.length-(df.get(t)||0)+.5)/((df.get(t)||0)+.5))*tf*2.2/(tf+1.2*(.25+.75*d.terms.length/avg));}
    return {d,score};}).filter(x=>x.score>0).sort((a,b)=>b.score-a.score||b.d.createdAt.localeCompare(a.d.createdAt));
  const initial=rank(q);if(!initial.length)return [];
  // Expand only from strong initial evidence. Shared terms are associations,
  // not factual relationships; the original query remains the dominant signal.
  const expansion=new Map<string,number>();for(const {d,score} of initial.slice(0,3))for(const t of new Set(d.terms))if(!q.includes(t)&&t.length>1){const n=df.get(t)||0;if(n>1&&n<Math.max(4,docs.length*.25))expansion.set(t,(expansion.get(t)||0)+score/(1+n));}
  const terms=[...expansion].sort((a,b)=>b[1]-a[1]).slice(0,8).map(x=>x[0]);
  const combined=new Map(initial.map(x=>[x.d.id,{d:x.d,score:x.score}]));
  if(terms.length)for(const x of rank(terms).slice(0,20)){const prior=combined.get(x.d.id);if(prior)prior.score+=x.score*.15;else combined.set(x.d.id,{d:x.d,score:x.score*.15});}
  const selected:RecallDocument[]=[];
  for(const x of [...combined.values()].sort((a,b)=>b.score-a.score||b.d.createdAt.localeCompare(a.d.createdAt))){
    if(dedupe&&selected.some(d=>d.sourceIds.some(id=>x.d.sourceIds.includes(id))))continue;
    selected.push(x.d);if(selected.length===limit)break;
  }
  return selected;
}
export function recalledMemory(d:RecallDocument):Memory{
  return d.memory??{id:d.id,kind:'episodic',content:'过去的聊天原文：\n'+d.content,sourceIds:d.sourceIds,evidenceLevel:'observed',valid:true,createdAt:d.createdAt};
}
export function memoryGraph(state:LifeState,query:string){
  const all=recallDocuments(state),docs=query.trim()?lexicalRecall(all,query,30,false):all.sort((a,b)=>b.createdAt.localeCompare(a.createdAt)).slice(0,30);
  if(asksAboutForcedWork(query)){const latest=all.filter(d=>d.memory?.id.startsWith('worksite-episode:')).sort((a,b)=>b.createdAt.localeCompare(a.createdAt))[0];if(latest){const i=docs.findIndex(d=>d.id===latest.id);if(i>=0)docs.splice(i,1);docs.unshift(latest);docs.splice(30);}}
  const edges:Array<{source:string;target:string;kind:string;reason:string}>=[];
  for(let i=0;i<docs.length;i++)for(let j=i+1;j<docs.length;j++){
    const a=docs[i],b=docs[j],shared=a.sourceIds.filter(id=>b.sourceIds.includes(id));
    if(shared.length)edges.push({source:a.id,target:b.id,kind:'source',reason:'共同来源'});
    else if(a.kind==='conversation'&&b.kind==='conversation'&&a.channel===b.channel&&Math.abs(Date.parse(a.createdAt)-Date.parse(b.createdAt))<=30*60*1000)edges.push({source:a.id,target:b.id,kind:'continuity',reason:'同渠道相近时间的对话'});
    else {const terms=[...new Set(a.terms)].filter(t=>b.terms.includes(t)&&!stop.has(t));if(terms.length>=2)edges.push({source:a.id,target:b.id,kind:'terms',reason:'共同词项：'+terms.slice(0,3).join('、')});}
  }
  const sources=new Map(state.events.map(e=>[e.eventId,e]));
  return {nodes:docs.map(d=>({id:d.id,content:d.content,kind:d.kind,at:d.createdAt,channel:d.channel,sourceIds:d.sourceIds,sources:d.sourceIds.map(id=>{const e=sources.get(id);return {id,at:e?.occurredAt,channel:e?.source,speaker:e?speechIdentity(e).speaker:undefined};})})),edges:edges.slice(0,100)};
}
