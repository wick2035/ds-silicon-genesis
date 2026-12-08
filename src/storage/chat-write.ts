import {applyArchiveDelta,archiveDelta,archiveValueAt} from './archive-delta.js';
import type {CanonicalEnvelope,Queryable} from './postgres.js';

// Keep hot updates small. Fold the overlay into the snapshot only when it reaches this size.
const maxOverlayBytes=256*1024;

/** Keep the immutable snapshot in memory. PostgreSQL verifies its identity on each read. */
export class ChatArchiveReader {
  private cached?:{base:CanonicalEnvelope;generation:string|null;rowKey:string;patch:any};

  private async readStored(db:Queryable,petId:string,lock=false){
    const cached=this.cached?.base.petId===petId?this.cached:undefined;
    const {rows}=await db.query(`SELECT version::text,base_generation,xmin::text||ctid::text AS row_key,
      CASE WHEN xmin::text||ctid::text=$4 AND base_generation IS NOT DISTINCT FROM $3::uuid THEN NULL ELSE chat_patch END AS chat_patch,
      CASE WHEN version=$2::bigint AND base_generation IS NOT DISTINCT FROM $3::uuid
        THEN NULL ELSE payload END AS base
      FROM silicon_genesis.life_state_base WHERE pet_id=$1${lock?' FOR UPDATE':''}`,
      [petId,cached?.base.version??-1,cached?.generation??null,cached?.rowKey??null]);
    if (!rows.length) return null;
    const row=rows[0],base:CanonicalEnvelope=row.base??cached?.base;
    if (!base||base.petId!==petId||base.version!==Number(row.version)) throw Error('生命状态信封不一致');
    const sameRow=cached&&cached.rowKey===row.row_key&&cached.generation===row.base_generation;
    const patch=sameRow?cached.patch:row.chat_patch;
    this.cached={base,generation:row.base_generation,rowKey:row.row_key,patch};
    return this.cached;
  }

  async read(db:Queryable,petId:string,lock=false):Promise<CanonicalEnvelope|null>{
    const stored=await this.readStored(db,petId,lock);
    if (!stored) return null;
    const {base,patch}=stored;
    if (!patch) return base;
    if (patch.delta) return {...applyArchiveDelta(base,patch.delta) as CanonicalEnvelope,version:patch.version};
    return this.mergeLegacyOverlay(base,patch);
  }

  async project<T>(db:Queryable,petId:string,select:(at:(...path:string[])=>any,version:number)=>T):Promise<T|null>{
    const stored=await this.readStored(db,petId);
    if(!stored)return null;
    const {base,patch}=stored;
    const source=patch&&!patch.delta?this.mergeLegacyOverlay(base,patch):base;
    return structuredClone(select((...path)=>archiveValueAt(source,path,patch?.delta),patch?.version??base.version));
  }

  private mergeLegacyOverlay(base:CanonicalEnvelope,patch:any):CanonicalEnvelope{
    // Existing installations can still have a chat overlay written before this format.
    const legacy={...base.legacy,...patch.legacy};
    if (Object.keys(patch.turns).length) legacy.chatTurns={...base.legacy.chatTurns as object,...patch.turns};
    return {...base,version:patch.version,legacy,
      life:{...base.life,...patch.life,events:base.life.events.concat(patch.events)}};
  }

  async write(db:Queryable,expectedVersion:number,next:CanonicalEnvelope,interactive=false):Promise<boolean>{
    const stored=await this.readStored(db,next.petId);
    if (!stored||(stored.patch?.version??stored.base.version)!==expectedVersion) return false;
    const {base,generation}=stored;
    const delta=archiveDelta(base,{...next,version:base.version})??{fields:{}};
    const overlay=JSON.stringify({version:next.version,delta});
    const compact=!interactive&&Buffer.byteLength(overlay)>maxOverlayBytes;
    const result=await db.query(`UPDATE silicon_genesis.life_state_base
      SET ${compact?'version=$2,payload=$3::jsonb,chat_patch=NULL':'chat_patch=$3::jsonb'},updated_at=now()
      WHERE pet_id=$1 AND $2::bigint=$4::bigint+1 AND COALESCE((chat_patch->>'version')::bigint,version)=$4
        AND base_generation IS NOT DISTINCT FROM $5::uuid`,
      [next.petId,next.version,compact?JSON.stringify(next):overlay,expectedVersion,generation]);
    return result.rowCount===1;
  }
}

/** The caller owns the writer lease and the canonical transaction. */
export async function writeChatEnvelope(db:Queryable,previous:CanonicalEnvelope,next:CanonicalEnvelope,
  archive=new ChatArchiveReader()):Promise<void>{
  if (!await archive.write(db,previous.version,next)) throw Error('存档版本已变化');
}
