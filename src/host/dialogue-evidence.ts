import {speechIdentity} from '../kernel/speech-provenance.js';
import type {LifeAction,LifeEvent,LifeState,Memory,DialogueCorrection} from '../kernel/types.js';

type Archive=Pick<LifeState,'events'|'invalidSources'|'actions'|'receipts'|'memories'>;
const fields=(e?:LifeEvent)=>(e?.payload??{}) as Record<string,any>;
const words=(e?:LifeEvent)=>String(fields(e).text??'');
const person=(e?:LifeEvent)=>e?.roleplayActor==='gpt'?'gpt':e?.actorId;
const live=(s:Pick<Archive,'invalidSources'>,id:string)=>!Object.hasOwn(s.invalidSources,id);
export const admitted=/(?:我|本鱼)(?:刚才|之前|刚刚)?(?:冤枉|误会|怪错|认错|记错|说错|弄错)|(?:是我|是本鱼)(?:的错|错了)|错怪你|不该怪你/u;
export const denial=/(?:不是我(?:做|干|弄|碰|说|的)|我(?:可|真的|根本|连.{0,12}都)?没(?:有)?(?:碰|摸|打|拿|说|做|干|动|弄|答应)|我.{0,8}都没(?:碰|摸|拿|动)|说了没碰|你认错人|你记错了|哪只眼睛看见是我)/u;
const blame=/(?:都是你(?:的错|害的)|就是你(?:干|害|弄|碰|打|偷|骗)|你干的|是你(?:干的|害|弄|碰|打|偷|骗)|你把.{1,16}(?:弄伤|弄坏|打伤|烧|砍|偷)|赖你)/u;
export function accusesListener(output:string):boolean{
  return blame.test(output.replace(/[“「][^”」]*[”」]/gu,'').replace(/(?:不|没)(?:能)?(?:确定|断定|认定|说明|证明)?(?:就是|是)你/gu,''));
}
const revisit=/认(?:了|错)|记错|怪我|冤枉|误会|说了没|记得就好|记清楚|道歉|不是我|搞错/u;
export const identityQuestion=(text:string)=>/^(?:你(?:再)?|那你|你还|你先)?(?:知道|记得|认得|看看|看清楚|看清|说说|猜猜)?(?:现在|这会儿)?我是谁(?:呀|啊|吗|呢|了|哈哈|哈|[？?！!。，，\s])*$/u.test(text.trim().replace(/^(?:大肥鱼|肥鱼)[，,、：:\s]*/u,''));
const responsibilityQuestion=(text:string)=>/^(?:你是说|你觉得|难道|真是|是)?我(?:干|弄|做|碰|打)的(?:吗|么|了)?[？?！!。\s]*$/u.test(text.trim());
export const correctionFollowup=(text:string)=>denial.test(text)||revisit.test(text)||responsibilityQuestion(text);
function overlaps(a:string,b:string){
  const grams=(v:string)=>[...v.toLowerCase().matchAll(/(?=([\p{Script=Han}]{2}|[a-z0-9]{2,}))/gu)].map(m=>m[1]);
  const set=new Set(grams(a));return grams(b).some(t=>set.has(t)&&!['本鱼','不是','没有','是我','是你','刚才','爸爸','记错'].includes(t));
}

export function replyFocus(request:LifeEvent,byId:Map<string,LifeEvent>):LifeEvent|undefined {
  const p=fields(request);
  if(typeof p.focusEventId==='string')return byId.get(p.focusEventId);
  if(!p.groupBatch)return request.causationId&&request.source.startsWith('qq-')?byId.get(request.causationId):request;
  // Old batches already recorded the selected row. The authenticated source IDs supply identity.
  try{
    const rows=JSON.parse(p.text),selected=Array.isArray(rows)?rows.findIndex(row=>row?.replyTarget===true):-1;
    return selected>=0?byId.get(p.sourceIds?.[selected]):undefined;
  }catch{return undefined;}
}

export function groupReplyParts(action:LifeAction):Array<{sourceEventId:string;text:string}> {
  const parts=action.parameters.groupReplyParts;
  if(action.parameters.scene!=='group'||!Array.isArray(parts))return [];
  return parts.filter(part=>typeof part?.sourceEventId==='string'&&typeof part.text==='string'&&action.sourceIds.includes(part.sourceEventId));
}

export function conversationEvidence(s:Archive) {
  const byId=new Map(s.events.map(e=>[e.eventId,e]));
  const actions=new Map((s.actions??[]).filter(a=>a.actionType==='qq.send'&&a.status==='COMPLETED').flatMap(action=>{
    const parts=groupReplyParts(action);
    const replies=parts.length?parts:(action.sourceIds??[]).map(sourceEventId=>({sourceEventId,text:action.parameters.content}));
    return replies.map(part=>[part.sourceEventId+'\0'+part.text,{action,merged:parts.length>0}] as const);
  }));
  const receipts=new Map((s.receipts??[]).map(r=>[r.receiptId,r]));
  const deliveries=new Map(s.events.filter(e=>(e.type==='action.receipt'||e.type==='action.reconciled')&&e.causationId&&live(s,e.eventId)).map(e=>[e.causationId!,e]));
  function delivered(answer:LifeEvent,request:LifeEvent,focus:LifeEvent){
    if(answer.source==='desktop'||answer.source==='legacy')return answer;
    const match=actions.get(focus.eventId+'\0'+words(answer)),a=match?.action;
    const r=a?.receiptId?receipts.get(a.receiptId):undefined;
    if(!a||!r||r.actionId!==a.id||r.status!=='COMPLETED'||r.details?.kind!=='qq.send'||!r.details.messageId||!live(s,r.receiptId))return;
    const e=deliveries.get(r.receiptId);
    if(e&&(match?.merged||!a.parameters.replyTo||a.parameters.replyTo===fields(focus).messageId)&&fields(e).actionId===a.id&&a.parameters.scene===(request.source==='qq-group'?'group':'c2c'))return e;
  }
  function evidence(answer:LifeEvent){
    const request=byId.get(answer.causationId??''),focus=request&&replyFocus(request,byId);
    if(!request||!focus||!person(focus)||![answer,request,focus].every(e=>live(s,e.eventId)))return;
    const receipt=delivered(answer,request,focus);
    if(receipt)return {answer,request,focus,receipt};
  }
  return {byId,evidence,delivered};
}

export function appendDialogueCorrections(s:Archive,onlyAnswer?:string){
  const candidates=s.events.filter(e=>e.type==='conversation.assistant'&&admitted.test(words(e))&&(!onlyAnswer||e.eventId===onlyAnswer));
  if(!candidates.length)return 0;
  const ledger=conversationEvidence(s),existing=new Set(s.memories.map(m=>m.id));
  let count=0;
  for(const answer of candidates){
    const id='dialogue-correction:'+answer.eventId;
    if(existing.has(id)||!live(s,id))continue;
    const entry=ledger.evidence(answer);if(!entry)continue;
    const at=Date.parse(entry.receipt.receivedAt??entry.receipt.occurredAt),who=person(entry.focus)!;
    const related=(e:LifeEvent)=>live(s,e.eventId)&&Date.parse(e.receivedAt??e.occurredAt)<=at&&Date.parse(e.occurredAt)<=at&&at-Date.parse(e.occurredAt)<=20*60000;
    const room=fields(entry.focus).groupId;
    const nearby=s.events.filter(e=>related(e)&&fields(e).groupId===room);
    const denials=nearby.filter(e=>person(e)===who&&denial.test(words(e))&&
      (room?e.type==='social.message'&&e.source==='qq':e.type==='conversation.user'&&e.source!=='qq-group')&&Date.parse(e.occurredAt)<=Date.parse(answer.occurredAt));
    const recent=denials.at(-1);if(!recent)continue;
    const prior=nearby.filter(e=>e.type==='conversation.assistant'&&e.source===answer.source&&e.eventId!==answer.eventId&&
      Date.parse(e.occurredAt)<Date.parse(recent.occurredAt)&&blame.test(words(e))).reverse()
      .map(ledger.evidence).find(p=>p&&person(p.focus)===who&&Date.parse(p.receipt.occurredAt)<=at&&
        denials.some(d=>overlaps(words(d),words(p.answer))||fields(d).addressing?.replyToMessageId&&fields(d).addressing.replyToMessageId===s.receipts.find(r=>r.receiptId===p.receipt.causationId)?.details?.messageId));
    if(!prior)continue;
    const matched=denials.filter(d=>overlaps(words(d),words(prior.answer))||d.eventId===entry.focus.eventId||
      fields(d).addressing?.replyToMessageId&&fields(d).addressing.replyToMessageId===s.receipts.find(r=>r.receiptId===prior.receipt.causationId)?.details?.messageId).slice(-4);
    const correction:DialogueCorrection={personId:who,channel:answer.source,groupId:room,subject:words(prior.answer),denial:matched.map(words).join('；'),amendment:words(answer)};
    const sources=[...new Set([prior.focus.eventId,prior.request.eventId,prior.answer.eventId,prior.receipt.eventId,...matched.map(e=>e.eventId),entry.focus.eventId,entry.request.eventId,answer.eventId,entry.receipt.eventId])];
    s.memories.push({id,kind:'social',content:speechIdentity(entry.focus).speaker+'否认了这件事：'+correction.denial+'。大肥鱼原先说“'+correction.subject+'”，后来纠正为“'+correction.amendment+'”。',sourceIds:sources,evidenceLevel:'reported',createdAt:entry.receipt.occurredAt,valid:true,dialogueCorrection:correction});
    existing.add(id);count++;
  }
  return count;
}

export function relevantCorrections(s:Archive,current:LifeEvent|undefined,text:string,now=Date.now()):Memory[]{
  return s.memories.filter(m=>m.dialogueCorrection&&m.valid&&live(s,m.id)&&m.sourceIds.every(id=>live(s,id))&&Date.parse(m.createdAt)<=now)
    .filter(m=>overlaps(text,m.dialogueCorrection!.subject+m.dialogueCorrection!.denial)||
      (person(current)===m.dialogueCorrection!.personId&&correctionFollowup(text)&&((Math.abs(Date.parse(current?.occurredAt??'')-Date.parse(m.createdAt))<=30*60000&&fields(current).groupId===m.dialogueCorrection!.groupId)||
        /(?:上次|那次|当时).{0,12}(?:怪我|冤枉我|认错|记错)/u.test(text))))
    .sort((a,b)=>Date.parse(b.createdAt)-Date.parse(a.createdAt)).slice(0,3);
}

export const attributionConcern=(text:string)=>accusesListener(text)||
  /(?:你|爸爸|GPT|群友|他|她|谁).{0,10}(?:害|弄伤|弄坏|打伤|打了|打我|敲|砸|推|甩|撞|扣.{0,3}钱|偷|骗|冤枉|碰.{0,4}(?:我|本鱼)|摸.{0,4}(?:我|本鱼))|(?:怪|归咎于|是).{0,5}(?:你|爸爸|GPT|他|她)的错/u.test(text);

export function dialogueActions(state:Pick<Archive,'events'|'invalidSources'>,at:number){
  return state.events.filter(event=>event.evidenceLevel==='observed'&&live(state,event.eventId)&&
    Date.parse(event.occurredAt)<=at&&
    (event.source==='helper'&&['body.observed','interaction.farm'].includes(event.type)||
      event.source==='user'&&['interaction.operation','interaction.worksite','interaction.farm'].includes(event.type)))
    .slice(-16).map(event=>({id:'attribution:'+event.eventId,at:event.occurredAt,
      actorId:event.actorId??null,roleplayActor:event.roleplayActor??null,
      type:event.type,detail:event.payload,sourceIds:[event.eventId]}));
}
