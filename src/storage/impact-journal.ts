import type {Queryable} from './postgres.js';
import type {BodyObservationDraft} from './uow.js';

export function observationPatch(draft:BodyObservationDraft){
  return {humanity:draft.humanity,legacy:{usage:draft.legacy.usage},
    life:{spirit:draft.life.spirit,constraints:draft.life.constraints},events:draft.life.events};
}

/** Caller owns the writing lease and transaction. Readers keep using the
 * normal envelope. The version fence also protects recovery from stale data. */
export async function writeObservation(db:Queryable,petId:string,version:number,patch:ReturnType<typeof observationPatch>){
  await db.query("SELECT set_config(name,'lz4',true) FROM pg_settings WHERE name='default_toast_compression' AND 'lz4'=ANY(enumvals)");
  const result=await db.query(`UPDATE silicon_genesis.life_state SET version=$2, updated_at=now(),
    payload=payload || jsonb_build_object('version',$2::bigint,'humanity',$3::jsonb->'humanity',
      'legacy',(payload->'legacy') || ($3::jsonb->'legacy'),
      'life',(payload->'life') || ($3::jsonb->'life') ||
        jsonb_build_object('events',(payload#>'{life,events}') || ($3::jsonb->'events')))
    WHERE pet_id=$1 AND version=$4`,[petId,version+1,JSON.stringify(patch),version]);
  if(result.rowCount!==1)throw Error('身体观察存档版本冲突，已保留待合并记录');
}

export async function recoverBodyObservations(db:Queryable){
  const {rows}=await db.query('SELECT pet_id,base_version,patch FROM silicon_genesis.pending_body_observation FOR UPDATE');
  for(const row of rows){
    await writeObservation(db,row.pet_id,Number(row.base_version),row.patch);
    await db.query('DELETE FROM silicon_genesis.pending_body_observation WHERE pet_id=$1',[row.pet_id]);
  }
}
