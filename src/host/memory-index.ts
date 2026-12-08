import {createHash} from 'node:crypto';
import {abortable} from '../cognition/diagnostics.js';
import type {CanonicalEnvelope} from '../storage/postgres.js';
import type {PostgresKernelStore} from '../storage/postgres.js';
import type {WriterLease} from './writer-lease.js';
import {RecallDocumentIndex,recallTerms} from './memory-associations.js';

/** Rebuilt from an immutable committed envelope. A completed version is only
 * published when every batch still matches the authoritative version. */
export class MemoryIndex {
  private readonly documents=new RecallDocumentIndex();
  private previous?:{petId:string;fingerprint:string;documents:Map<string,string>;terms:Map<string,string>};
  private pending?:CanonicalEnvelope;
  private timer?:NodeJS.Timeout;
  private running=false;
  private pendingSince=0;
  constructor(private readonly lease:WriterLease,private readonly store:PostgresKernelStore){lease.signal.addEventListener('abort',()=>{if(this.timer)clearTimeout(this.timer);},{once:true});}
  schedule(envelope:CanonicalEnvelope,delay=5000){
    if(this.lease.signal.aborted)return;
    if(!this.pending)this.pendingSince=Date.now();
    this.pending=envelope;if(this.running)return;
    if(this.timer)clearTimeout(this.timer);
    const wait=Math.min(delay,Math.max(0,30000-(Date.now()-this.pendingSince)));
    this.lease.detach(()=>{this.timer=setTimeout(()=>{this.timer=undefined;void this.run();},wait);this.timer.unref();});
  }
  private async isCurrent({petId,version}:CanonicalEnvelope):Promise<boolean>{
    const result=await this.lease.query('SELECT 1 FROM silicon_genesis.life_state WHERE pet_id=$1 AND version=$2',[petId,version]);
    return result.rowCount===1;
  }
  private async run(){
    if(this.running||!this.pending||this.lease.signal.aborted)return;this.running=true;
    const envelope=this.pending;this.pending=undefined;let failed=false;
    try{
      const {petId,version}=envelope;
      const state=this.store.projectChatEnvelope?.(envelope)??this.store.projectEnvelope(envelope);
      const docs=this.documents.read(state).map(d=>({id:d.id,terms:d.terms,payload:{kind:d.kind,sourceIds:d.sourceIds,createdAt:d.createdAt}}));
      const documents=new Map(docs.map(doc=>[doc.id,createHash('sha256').update(JSON.stringify(doc)).digest('hex')]));
      const fingerprint=createHash('sha256').update(JSON.stringify([...documents])).digest('hex');
      await this.lease.run(petId,async()=>{
        if(!await this.isCurrent(envelope))return;
        const db=this.lease.connect?await this.lease.connect():this.lease;
        try{
          await db.query('BEGIN');
          const row=(await db.query('SELECT document_fingerprint FROM silicon_genesis.memory_index_status WHERE pet_id=$1 FOR UPDATE',[petId])).rows[0];
          if(row?.document_fingerprint===fingerprint){
            await db.query('UPDATE silicon_genesis.memory_index_status SET source_version=$2,updated_at=now() WHERE pet_id=$1',[petId,version]);
            await db.query('COMMIT');return;
          }
          const old=this.previous?.petId===petId&&this.previous.fingerprint===row?.document_fingerprint?this.previous:undefined;
          const changed=docs.filter(doc=>old?.documents.get(doc.id)!==documents.get(doc.id));
          if(!old)await db.query('DELETE FROM silicon_genesis.memory_index_document WHERE pet_id=$1',[petId]);
          else {
            const removed=[...old.documents.keys()].filter(id=>!documents.has(id));
            if(removed.length)await db.query('DELETE FROM silicon_genesis.memory_index_document WHERE pet_id=$1 AND document_id=ANY($2::text[])',[petId,removed]);
          }
          for(let i=0;i<changed.length;i+=200)await db.query(`INSERT INTO silicon_genesis.memory_index_document(pet_id,document_id,source_version,terms,payload)
            SELECT $1,row->>'id',$2,ARRAY(SELECT jsonb_array_elements_text(row->'terms')),row->'payload' FROM jsonb_array_elements($3::jsonb) row
            ON CONFLICT(pet_id,document_id) DO UPDATE SET source_version=EXCLUDED.source_version,terms=EXCLUDED.terms,payload=EXCLUDED.payload`,[petId,version,JSON.stringify(changed.slice(i,i+200))]);
          const counts=new Map<string,{term:string,df:number,tf:number}>();
          for(const doc of docs){
            const seen=new Set<string>();
            for(const t of doc.terms){const stat=counts.get(t)??{term:t,df:0,tf:0};stat.tf++;if(!seen.has(t))stat.df++;seen.add(t);counts.set(t,stat);}
          }
          const terms=new Map([...counts].map(([t,v])=>[t,v.df+'/'+v.tf]));
          if(!old)await db.query('DELETE FROM silicon_genesis.memory_index_term_stat WHERE pet_id=$1',[petId]);
          else {
            const removed=[...old.terms.keys()].filter(t=>!terms.has(t));
            if(removed.length)await db.query('DELETE FROM silicon_genesis.memory_index_term_stat WHERE pet_id=$1 AND term=ANY($2::text[])',[petId,removed]);
          }
          const updates=[...counts.values()].filter(v=>terms.get(v.term)!==old?.terms.get(v.term));
          for(let i=0;i<updates.length;i+=1000)await db.query(`INSERT INTO silicon_genesis.memory_index_term_stat(pet_id,term,source_version,document_frequency,total_frequency)
            SELECT $1,term,$2,df,tf FROM jsonb_to_recordset($3::jsonb) AS s(term text,df integer,tf bigint)
            ON CONFLICT(pet_id,term) DO UPDATE SET source_version=EXCLUDED.source_version,document_frequency=EXCLUDED.document_frequency,total_frequency=EXCLUDED.total_frequency`,[petId,version,JSON.stringify(updates.slice(i,i+1000))]);
          await db.query(`INSERT INTO silicon_genesis.memory_index_status(pet_id,source_version,indexed_version,document_count,document_fingerprint)
            VALUES($1,$2,$2,$3,$4) ON CONFLICT(pet_id) DO UPDATE SET source_version=$2,indexed_version=$2,document_count=$3,document_fingerprint=$4,updated_at=now()`,[petId,version,docs.length,fingerprint]);
          await db.query('COMMIT');this.previous={petId,fingerprint,documents,terms};
        }catch(error){await db.query('ROLLBACK');throw error;}
        finally{if('release' in db)db.release();}
      });
    }catch{failed=true;if(!this.pending&&!this.lease.signal.aborted){this.pending=envelope;this.pendingSince=Date.now();}/* Retry while chat uses the canonical snapshot. */}
    finally{this.running=false;if(this.pending)this.schedule(this.pending,failed?30000:1000);}
  }
  async candidates(stateVersion:number,petId:string,query:string,signal?:AbortSignal):Promise<Set<string>|null>{
    signal?.throwIfAborted();
    const terms=[...new Set(recallTerms(query))].slice(0,40);if(!terms.length)return null;
    try{const result=await abortable(this.lease.query(`SELECT d.document_id FROM silicon_genesis.memory_index_status s
      JOIN silicon_genesis.memory_index_document d ON d.pet_id=s.pet_id
      WHERE s.pet_id=$1 AND s.source_version=$2 AND d.terms && $3::text[]
      ORDER BY (SELECT count(*) FROM unnest($3::text[]) t WHERE t=ANY(d.terms)) DESC,d.document_id LIMIT 500`,[petId,stateVersion,terms]),signal);
      return result.rows.length?new Set(result.rows.map(r=>String(r.document_id))):null;
    }catch(error){if(signal?.aborted)throw signal.reason;return null;}
  }
}
