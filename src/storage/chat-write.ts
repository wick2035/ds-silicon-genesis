import {isDeepStrictEqual} from 'node:util';
import type {CanonicalEnvelope,Queryable} from './postgres.js';

/** A process-local base is reused only after PostgreSQL confirms the same row
 * version. A locked mutation clones this private snapshot before changing it. */
export class ChatArchiveReader {
  private base?:CanonicalEnvelope;
  remember(committed:CanonicalEnvelope){this.base=structuredClone(committed);}
  async read(db:Queryable,petId:string,lock=false):Promise<CanonicalEnvelope|null>{
    const cached=this.base?.petId===petId?this.base:undefined;
    const result=await db.query(`SELECT version::text,chat_patch,
      CASE WHEN version=$2::bigint THEN NULL ELSE payload END AS base
      FROM silicon_genesis.life_state_base WHERE pet_id=$1${lock?' FOR UPDATE':''}`,
      [petId,cached?.version??-1]);
    if(!result.rows.length)return null;
    const row=result.rows[0],base:CanonicalEnvelope=row.base??cached;
    if(!base||base.petId!==petId||base.version!==Number(row.version))throw Error('生命状态信封不一致');
    this.base=base;
    const patch=row.chat_patch;
    if(!patch)return base;
    const legacy={...base.legacy,...patch.legacy};
    if(Object.keys(patch.turns).length)legacy.chatTurns={...base.legacy.chatTurns as object,...patch.turns};
    return {...base,version:patch.version,legacy,
      life:{...base.life,...patch.life,events:base.life.events.concat(patch.events)}};
  }
}

function changedFields(before:object,after:object,skip:string[]=[]){
  return Object.fromEntries(Object.entries(after).filter(([key,value])=>
    !skip.includes(key)&&!isDeepStrictEqual(value,Reflect.get(before,key))));
}

function removedField(before:object,after:object){
  return Object.keys(before).some(key=>Reflect.get(after,key)===undefined);
}

/** The caller holds the canonical row lock. A normal desktop turn only
 * changes a few fields and appends events. Other edits use the full writer. */
export async function writeChatEnvelope(db:Queryable,previous:CanonicalEnvelope,next:CanonicalEnvelope){
  const oldEvents=previous.life.events,newEvents=next.life.events;
  const append=oldEvents.length<=newEvents.length&&oldEvents.every((event,i)=>isDeepStrictEqual(event,newEvents[i]));
  const ordinary=append&&!removedField(previous,next)&&!removedField(previous.life,next.life)&&
    !removedField(previous.legacy,next.legacy)&&!Object.keys(changedFields(previous,next,['version','life','legacy'])).length;
  const oldTurns=previous.legacy.chatTurns??{},newTurns=next.legacy.chatTurns??{};
  if(ordinary&&previous.legacy.chatTurns!==null&&next.legacy.chatTurns!==null&&
    typeof oldTurns==='object'&&!Array.isArray(oldTurns)&&typeof newTurns==='object'&&!Array.isArray(newTurns)&&!removedField(oldTurns,newTurns)&&
    (previous.legacy.chatTurns!==undefined||next.legacy.chatTurns===undefined||Object.keys(newTurns).length>0)){
    const legacy=changedFields(previous.legacy,next.legacy,['chatTurns']),life=changedFields(previous.life,next.life,['events']);
    const turns=changedFields(oldTurns,newTurns);
    const result=await db.query(`UPDATE silicon_genesis.life_state_base SET updated_at=now(),chat_patch=jsonb_build_object(
      'version',$2::bigint,'legacy',COALESCE(chat_patch->'legacy','{}'::jsonb) || $3::jsonb,
      'life',COALESCE(chat_patch->'life','{}'::jsonb) || $4::jsonb,
      'events',COALESCE(chat_patch->'events','[]'::jsonb) || $5::jsonb,
      'turns',COALESCE(chat_patch->'turns','{}'::jsonb) || $7::jsonb)
      WHERE pet_id=$1 AND COALESCE((chat_patch->>'version')::bigint,version)=$6`,
      [next.petId,next.version,JSON.stringify(legacy),JSON.stringify(life),JSON.stringify(newEvents.slice(oldEvents.length)),previous.version,JSON.stringify(turns)]);
    if(result.rowCount!==1)throw Error('聊天存档版本已变化');
    return;
  }
  await db.query('UPDATE silicon_genesis.life_state SET version=$2,payload=$3::jsonb,updated_at=now() WHERE pet_id=$1',
    [next.petId,next.version,JSON.stringify(next)]);
}
