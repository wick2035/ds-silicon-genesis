import {createHash} from 'node:crypto';
import type {LifeEvent} from '../kernel/types.js';
import type {CanonicalEnvelope} from '../storage/postgres.js';
import {groupSpeaker} from './chat-identity.js';
import {groupPeople} from './group-people.js';

type Payload={scene?:string;groupId?:string;messageId?:string;text?:string;addressing?:{
  mentionsPet?:boolean;mentionedActors?:string[];referencedActors?:string[];replyToMessageId?:string
}};
const payload=(event:LifeEvent)=>event.payload as Payload|undefined;
const nameKey=(name:string)=>name.normalize('NFKC').trim().toLowerCase();
const petNames=new Set(['大肥鱼','肥鱼']);
const label=(actor:string)=>actor==='pet'?'大肥鱼':groupSpeaker(actor);

export class GroupRoutingError extends Error {}

export function groupAddressing(state:CanonicalEnvelope,batch:LifeEvent[]) {
  const groupId=payload(batch[0])?.groupId;
  const live=(id:string)=>!Object.hasOwn(state.life.invalidSources,id);
  const room=(event:LifeEvent)=>event.type==='social.message'&&event.source==='qq'&&
    payload(event)?.scene==='group'&&payload(event)?.groupId===groupId&&live(event.eventId);
  const publicMessages=typeof groupId==='string'?state.life.events.filter(room):[];
  const byMessageId=new Map(publicMessages.map(event=>[payload(event)?.messageId,event]));
  const identity=(state.legacy as Record<string,any>).qq?.identity;
  const sameGroup=typeof identity?.groupOpenid==='string'&&typeof identity.appId==='string'&&
    createHash('sha256').update(identity.appId+':'+identity.groupOpenid).digest('hex')===groupId;
  const inboundIds=new Set(batch.map(event=>event.eventId));
  const namedPeople=groupId?groupPeople(state.life,groupId):[];
  const currentNames=new Map(namedPeople.map(person=>[person.actorId,person.remark?.name??person.names.at(-1)?.name]));
  const describe=(actor:string)=>{
    const name=currentNames.get(actor);
    return name?`${name}（${label(actor)}）`:label(actor);
  };
  const names=new Map<string,Set<string>>([['爸爸',new Set(['dad'])]]);
  for(const person of namedPeople)for(const evidence of [...person.names,...(person.remark?[person.remark]:[])]){
    const key=nameKey(evidence.name),people=names.get(key)??new Set<string>();
    people.add(person.actorId);names.set(key,people);
  }
  const sentByPet=(messageId:string)=>sameGroup&&state.life.receipts.some(receipt=>{
    if(receipt.status!=='COMPLETED'||!live(receipt.receiptId)||receipt.details?.kind!=='qq.send'||receipt.details.messageId!==messageId)return false;
    return state.life.actions.some(action=>action.id===receipt.actionId&&action.receiptId===receipt.receiptId&&
      action.actionType==='qq.send'&&action.status==='COMPLETED'&&action.parameters.scene==='group'&&action.parameters.destination===identity.groupOpenid);
  });
  type Audience='pet'|'others'|'unresolved-quote'|'unspecified';
  function classify(event:LifeEvent) {
    const p=payload(event),text=String(p?.text??''),address=p?.addressing;
    const quoteId=address?.replyToMessageId;
    const quoted=quoteId?byMessageId.get(quoteId):undefined;
    const quoteActor=quoted?.actorId??(quoteId&&sentByPet(quoteId)?'pet':undefined);
    const mentions=new Set((address?.mentionedActors??[]).filter(actor=>actor==='dad'||actor.startsWith('qq-member:')));
    if(address?.mentionsPet===true)mentions.add('pet');
    const recipients=new Set(mentions);
    if(quoteActor&&quoteActor!==event.actorId)recipients.add(quoteActor);
    const addressedTo:Audience=recipients.has('pet')?'pet':recipients.size?'others':quoteId&&!quoteActor?'unresolved-quote':'unspecified';
    const namesInText=/^@?([^@\s，,:：、。！？!?]{1,40})(?:[\s，,:：、]|$)/u.exec(text)?.[1];
    const unpunctuated=/^@?([^@\s，,:：、。！？!?]{1,40}?)(?=你)/u.exec(text)?.[1];
    const textName=nameKey(namesInText??'');
    const addressName=names.has(textName)||petNames.has(textName)?textName:nameKey(unpunctuated??'');
    const possibleRecipients=[...(names.get(addressName)??[]),...(petNames.has(addressName)?['pet']:[])];
    return {eventId:event.eventId,speaker:groupSpeaker(event.actorId,event.roleplayActor),actorId:event.actorId,text,addressedTo,
      ...(address?.referencedActors?.length?{referencedActors:address.referencedActors}:{}),
      ...(mentions.size?{platformMentions:[...mentions].map(describe)}:{}),
      ...(recipients.size?{recipients:[...recipients].map(describe)}:{}),
      ...(possibleRecipients.length?{textAddressHint:{name:addressName,possibleRecipients:possibleRecipients.map(describe)}}:{}),
      ...(quoted?{quotedText:String(payload(quoted)?.text??'').slice(0,160)}:{}),
      ...(quoteId?{quotedSpeaker:quoted&&groupSpeaker(quoted.actorId,quoted.roleplayActor)==='GPT'?'GPT':quoteActor?describe(quoteActor):'引用对象未确认'}:{})};
  }
  const firstTime=Date.parse(batch[0].occurredAt);
  const recent=publicMessages.filter(event=>!inboundIds.has(event.eventId)&&Date.parse(event.occurredAt)<=firstTime&&firstTime-Date.parse(event.occurredAt)<=600000)
    .sort((a,b)=>Date.parse(a.occurredAt)-Date.parse(b.occurredAt)).slice(-6);
  const previous=recent.map(classify),lines=batch.map(classify);
  const quotedSources=batch.flatMap(event=>{
    const id=payload(event)?.addressing?.replyToMessageId;
    const quoted=id?byMessageId.get(id):undefined;
    return quoted?[quoted.eventId]:[];
  });
  return {lines,context:previous.map(({eventId,...line})=>({...line,text:line.text.slice(0,160)})),
    contextSources:[...new Set(recent.map(event=>event.eventId).concat(quotedSources))]};
}
