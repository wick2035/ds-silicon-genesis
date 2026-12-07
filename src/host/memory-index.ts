import {createHash} from 'node:crypto';
import {abortable} from '../cognition/diagnostics.js';
import type {CanonicalEnvelope} from '../storage/postgres.js';
import type {PostgresKernelStore} from '../storage/postgres.js';
import type {WriterLease} from './writer-lease.js';
import {recallDocuments,recallTerms} from './memory-associations.js';

/** Rebuilt from an immutable committed envelope. A completed version is only
 * published when every batch still matches the authoritative version. */
export class MemoryIndex {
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
      const docs=recallDocuments(this.store.projectEnvelope(envelope)).map(d=>({id:d.id,terms:d.terms,
        payload:{kind:d.kind,sourceIds:d.sourceIds,createdAt:d.createdAt}}));
      const fingerprint=createHash('sha256').update(JSON.stringify(docs)).digest('hex');
      const rebuild=await this.lease.run(petId,async()=>{
        if(!await this.isCurrent(envelope))return false;
        const status=await this.lease.query(`SELECT source_version,document_fingerprint FROM silicon_genesis.memory_index_status WHERE pet_id=$1`,[petId]);
        if(status.rows[0]?.document_fingerprint===fingerprint){
          if(Number(status.rows[0].source_version)!==version)await this.lease.query(
            'UPDATE silicon_genesis.memory_index_status SET source_version=$2,updated_at=now() WHERE pet_id=$1',[petId,version]);
          return false;
        }
        await this.lease.query('DELETE FROM silicon_genesis.memory_index_status WHERE pet_id=$1',[petId]);
        return true;
      });
      if(!rebuild)return;
      for(let start=0;start<docs.length;start+=50){
        if(this.pending||this.lease.signal.aborted)return;
        const batch=docs.slice(start,start+50);
        const ok=await this.lease.run(petId,async()=>{
          if(!await this.isCurrent(envelope))return false;
          await this.lease.query(`INSERT INTO silicon_genesis.memory_index_document(pet_id,document_id,source_version,terms,payload)
            SELECT $1, row->>'id',$2,ARRAY(SELECT jsonb_array_elements_text(row->'terms')),row->'payload' FROM jsonb_array_elements($3::jsonb) row
            ON CONFLICT(pet_id,document_id) DO UPDATE SET source_version=EXCLUDED.source_version,terms=EXCLUDED.terms,payload=EXCLUDED.payload`,[petId,version,JSON.stringify(batch)]);return true;
        });if(!ok)return;
      }
      const stats=new Map<string,{term:string;document_frequency:number;total_frequency:number}>();
      for(const doc of docs){
        const seen=new Set<string>();
        for(const term of doc.terms){
          let stat=stats.get(term);
          if(!stat){stat={term,document_frequency:0,total_frequency:0};stats.set(term,stat);}
          stat.total_frequency++;
          if(!seen.has(term)){stat.document_frequency++;seen.add(term);}
        }
      }
      const frequencies=[...stats.values()];
      await this.lease.run(petId,async()=>{
        if(!await this.isCurrent(envelope))return;
        await this.lease.query('DELETE FROM silicon_genesis.memory_index_document WHERE pet_id=$1 AND source_version<>$2',[petId,version]);
        await this.lease.query('DELETE FROM silicon_genesis.memory_index_term_stat WHERE pet_id=$1',[petId]);
        for(let start=0;start<frequencies.length;start+=1000){
          await this.lease.query(`INSERT INTO silicon_genesis.memory_index_term_stat(pet_id,term,source_version,document_frequency,total_frequency)
            SELECT $1,term,$2,document_frequency,total_frequency FROM jsonb_to_recordset($3::jsonb)
            AS stat(term text,document_frequency integer,total_frequency bigint)`,[petId,version,JSON.stringify(frequencies.slice(start,start+1000))]);
        }
        await this.lease.query(`INSERT INTO silicon_genesis.memory_index_status(pet_id,source_version,indexed_version,document_count,document_fingerprint)
          VALUES($1,$2,$2,$3,$4)`,[petId,version,docs.length,fingerprint]);
      });
    }catch{failed=true;if(!this.pending&&!this.lease.signal.aborted){this.pending=envelope;this.pendingSince=Date.now();}/* Retry while chat uses the canonical snapshot. */}
    finally{this.running=false;if(this.pending)this.schedule(this.pending,failed?30000:1000);}
  }
  async candidates(stateVersion:number,petId:string,query:string,signal?:AbortSignal):Promise<Set<string>|null>{
    signal?.throwIfAborted();
    const terms=[...new Set(recallTerms(query))].slice(0,40);if(!terms.length)return null;
    try{const result=await abortable(this.lease.query(`SELECT d.document_id FROM silicon_genesis.memory_index_status s
      JOIN silicon_genesis.memory_index_document d ON d.pet_id=s.pet_id AND d.source_version=COALESCE(s.indexed_version,s.source_version)
      WHERE s.pet_id=$1 AND s.source_version=$2 AND d.terms && $3::text[]
      ORDER BY (SELECT count(*) FROM unnest($3::text[]) t WHERE t=ANY(d.terms)) DESC,d.document_id LIMIT 500`,[petId,stateVersion,terms]),signal);
      return result.rows.length?new Set(result.rows.map(r=>String(r.document_id))):null;
    }catch(error){if(signal?.aborted)throw signal.reason;return null;}
  }
}
