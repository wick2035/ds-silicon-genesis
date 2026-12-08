import {writeChatEnvelope,type ChatArchiveReader} from './chat-write.js';
import {observationPatch,writeObservation} from './impact-journal.js';
import {advanceSpirit} from '../kernel/spirit.js';
import {attributeOwnerInputs,operatorMode} from '../kernel/operator-presence.js';
import type { CanonicalEnvelope, Queryable } from './postgres.js';
import type { ActionReceipt } from '../kernel/types.js';

export interface Client extends Queryable { release(): void }
export type BodyObservationDraft=Omit<CanonicalEnvelope,'life'> & {life:Pick<CanonicalEnvelope['life'],'events'|'spirit'|'constraints'>};
type EnvelopeWriter=(db:Queryable,previous:CanonicalEnvelope,next:CanonicalEnvelope,archive?:ChatArchiveReader)=>Promise<void>;
type BodyChange={change:(draft:BodyObservationDraft)=>void;committed?:()=>void;resolve:()=>void;reject:(reason:unknown)=>void};
export interface Pool { connect(): Promise<Client> }
export interface OutboxIntent { id: string; type: string; payload: Record<string, unknown> }
export interface ExecutionReceipt { status: 'completed'|'failed'|'cancelled'|'unknown'; evidence: Record<string, unknown> }
export interface BodyClock {
  advance(draft:BodyObservationDraft, at:number):void;
  sync(draft:CanonicalEnvelope, at:number):void;
}

/** Chat appends canonical history. A changed past event is replaced by value
 * (for example marking a deferred sleep message). Only running chat turns can
 * be completed; completed turns and attachment bytes are immutable here. */
export function chatDraft(previous:CanonicalEnvelope):CanonicalEnvelope {
  const {events,memories,actions,receipts,observations,...life}=previous.life;
  const {chatTurns,attachments,...legacy}=previous.legacy;
  const {canonicalActions,serviceActions,...humanity}=previous.humanity;
  const copy=structuredClone({life,legacy,humanity});
  const turns=chatTurns as Record<string,{status:string}>|undefined;
  return {...previous,life:{...copy.life,events:events.slice(),memories:memories.slice(),
    actions:actions.slice(),receipts:receipts.slice(),observations:observations.slice()},
    legacy:{...copy.legacy,...(turns?{chatTurns:Object.fromEntries(Object.entries(turns).map(([id,turn])=>[id,turn.status==='running'?structuredClone(turn):turn]))}:{}),
      ...(attachments!==undefined?{attachments}:{})},
    humanity:{...copy.humanity,...(canonicalActions!==undefined?{canonicalActions}:{}),...(serviceActions!==undefined?{serviceActions}:{})}};
}

/** Domain functions supplied here must be pure: real effects belong to dispatch. */
export class UnitOfWork {
  private readonly bodyBatches=new Map<string,BodyChange[]>();
  private readonly listeners=new Map<(draft:CanonicalEnvelope)=>void,boolean>();
  private bodyClock?:BodyClock;
  constructor(private readonly pool: Pool, private readonly gate: PetGate,private readonly archive?:ChatArchiveReader) {}
  onCommit(listener:(draft:CanonicalEnvelope)=>void,readOnly=false):()=>void {this.listeners.set(listener,readOnly);return ()=>this.listeners.delete(listener);}
  trackBodyClock(clock:BodyClock):void {this.bodyClock=clock;}

  async apply(petId: string, expectedVersion: number,
    change: (draft: CanonicalEnvelope) => { intents?: OutboxIntent[] }): Promise<CanonicalEnvelope> {
    return this.gate.run(petId, () => this.applyOwned(petId, expectedVersion, change));
  }

  /** Mutate the latest locked state when no caller supplied a snapshot. */
  async applyCurrent(petId:string,change:(draft:CanonicalEnvelope)=>{intents?:OutboxIntent[]},writeChanges?:EnvelopeWriter):Promise<CanonicalEnvelope>{
    return this.gate.run(petId,()=>this.applyOwned(petId,undefined,change,writeChanges));
  }

  async applyChat(petId:string,change:(draft:CanonicalEnvelope)=>{intents?:OutboxIntent[]}):Promise<void>{
    await this.gate.run(petId,()=>this.applyOwned(petId,undefined,change,undefined,true));
  }

  /** Commit the small body projection first. Full archive hydration for observers
   * can then overlap the reply's network request while the gate preserves order. */
  applyBodyObservation(petId:string,change:BodyChange['change'],committed?:()=>void):Promise<void>{
    return new Promise((resolve,reject)=>{
      const item={change,committed,resolve,reject},waiting=this.bodyBatches.get(petId);
      if(waiting){waiting.push(item);return;}
      const batch=[item];
      this.bodyBatches.set(petId,batch);
      void this.commitBodyBatch(petId,batch).then(()=>batch.forEach(t=>t.resolve()),error=>batch.forEach(t=>t.reject(error))).finally(()=>{
        if(this.bodyBatches.get(petId)===batch)this.bodyBatches.delete(petId);
      });
    });
  }

  private async commitBodyBatch(petId:string,batch:BodyChange[]):Promise<void>{
    await this.gate.run(petId,async()=>{
      const client=await this.pool.connect();
      try {
        await client.query('BEGIN');
        try {
          const current=this.archive?await this.archive.read(client,petId,true):undefined;
          const row=this.archive?(current&&{
            petId:current.petId,version:current.version,embedded_version:current.version,humanity:current.humanity,
            legacy:{usage:current.legacy.usage??null,config:current.legacy.config??null,operatorMode:current.legacy.operatorMode},
            life:{spirit:current.life.spirit??null,constraints:current.life.constraints,events:[]}
          }):(await client.query(`SELECT s.version::text, p."petId", p.humanity,
            jsonb_build_object('usage',p.legacy->'usage','config',p.legacy->'config','operatorMode',p.legacy->'operatorMode') AS legacy,
            jsonb_build_object('spirit',p.life->'spirit','constraints',p.life->'constraints','events','[]'::jsonb) AS life,
            p.version AS embedded_version
            FROM silicon_genesis.life_state s, LATERAL jsonb_to_record(s.payload)
              AS p("petId" text,version bigint,humanity jsonb,legacy jsonb,life jsonb)
            WHERE s.pet_id=$1 FOR UPDATE OF s`,[petId])).rows[0];
          const version=Number(row?.version);
          if(row?.petId!==petId||!Number.isSafeInteger(version)||Number(row.embedded_version)!==version)throw Error('生命状态信封不一致');
          // Clicks and grip/release messages can arrive while the row is being
          // read. Apply them in their observed order using one archive update.
          this.bodyBatches.delete(petId);
          let draft:BodyObservationDraft=structuredClone({petId,version,legacy:row.legacy,humanity:row.humanity,life:row.life});
          const accepted:BodyChange[]=[];
          for(const item of batch){
            const next=batch.length===1?draft:structuredClone(draft);
            try{this.bodyClock?.advance(next,Date.now());item.change(next);draft=next;accepted.push(item);}
            catch(error){item.reject(error);}
          }
          if(!accepted.length){await client.query('ROLLBACK');return;}
          const patch=observationPatch(draft);
          const journaled=draft.life.events.some(e=>e.type==='body.observed' && (e.payload as any)?.impactReply===true);
          if(journaled){
            await client.query('INSERT INTO silicon_genesis.pending_body_observation(pet_id,base_version,patch) VALUES($1,$2,$3::jsonb)',
              [petId,version,JSON.stringify(patch)]);
            await client.query('COMMIT');
            // Both input and charge are durable. Start the cloud request while
            // the same exclusive writer updates the canonical state.
            try{
              for(const item of accepted)item.committed?.();
              await client.query('BEGIN');
              await writeObservation(client,petId,version,patch,this.archive);
              await client.query('DELETE FROM silicon_genesis.pending_body_observation WHERE pet_id=$1',[petId]);
              await client.query('COMMIT');
            }catch(error){
              this.gate.stopWriting?.(new Error('身体观察等待恢复，已停止写入'));
              throw error;
            }
          }else{
            await writeObservation(client,petId,version,patch,this.archive);
            await client.query('COMMIT');
          }
        }catch(error){await client.query('ROLLBACK');throw error;}
        if(this.listeners.size){
          const committed=this.archive?await this.archive.read(client,petId):
            (await client.query('SELECT payload FROM silicon_genesis.life_state WHERE pet_id=$1',[petId])).rows[0]?.payload;
          if(committed)for(const [listener,readOnly] of this.listeners)try{listener(readOnly?committed:structuredClone(committed));}catch{/* committed */}
        }
      }finally{client.release();}
    });
  }

  private async applyOwned(petId: string, expectedVersion: number|undefined,
    change: (draft: CanonicalEnvelope) => { intents?: OutboxIntent[] }, writeChanges?:EnvelopeWriter,chat=false): Promise<CanonicalEnvelope> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      let previous:CanonicalEnvelope|null;
      if(this.archive)previous=await this.archive.read(client,petId,true);
      else{
        const {rows}=await client.query('SELECT version::text,payload FROM silicon_genesis.life_state WHERE pet_id=$1 FOR UPDATE',[petId]);
        previous=rows[0]?.payload;
        if(previous&&previous.version!==Number(rows[0].version))throw Error('生命状态信封不一致');
      }
      if(!previous||expectedVersion!==undefined&&expectedVersion!==previous.version)throw new Error('生命状态已变化');
      expectedVersion=previous.version;
      const draft=chat?chatDraft(previous):structuredClone(previous);
      if(draft.petId!==petId||!Number.isSafeInteger(expectedVersion))throw new Error('生命状态信封不一致');
      advanceSpirit(draft.life);
      const at=Date.now();
      this.bodyClock?.advance(draft,at);
      const {intents = []} = change(draft);
      this.bodyClock?.sync(draft,at);
      attributeOwnerInputs(draft.life.events.slice(previous.life.events.length),operatorMode(previous));
      if (draft.petId !== petId || draft.version !== expectedVersion) throw new Error('领域操作不得修改身份或版本');
      if (Object.hasOwn(draft.life, 'body') || Object.hasOwn(draft.life, 'emotions')) throw new Error('身体状态只能由身体域保存');
      draft.version++;
      if(this.archive){
        if(chat){if(!await this.archive.write(client,previous.version,draft,true))throw Error('存档版本已变化');}
        else await (writeChanges??writeChatEnvelope)(client,previous,draft,this.archive);
      }else{
        await client.query('UPDATE silicon_genesis.life_state SET version=$2,payload=$3::jsonb,updated_at=now() WHERE pet_id=$1', [petId,draft.version,JSON.stringify(draft)]);
      }
      for (const intent of intents) {
        if (!intent.id || !intent.type || !intent.payload || typeof intent.payload !== 'object') throw new Error('行动意图无效');
        // A conflicting ID aborts the entire transaction, never silently drops an effect.
        await client.query(`INSERT INTO silicon_genesis.outbox(action_id,pet_id,action_type,payload,state)
          VALUES($1,$2,$3,$4::jsonb,'pending')`, [intent.id,petId,intent.type,JSON.stringify(intent.payload)]);
      }
      await client.query('COMMIT');
      for(const [listener,readOnly] of this.listeners)try{listener(readOnly&&chat?draft:structuredClone(draft));}catch{/* visual observers cannot undo a committed transaction */}
      return draft;
    } catch (error) { await client.query('ROLLBACK'); throw error; }
    finally { client.release(); }
  }
}

/** The host must use the same per-pet gate for every mutation and hold an
 * exclusive process/database ownership lease before starting any dispatcher. */
export interface PetGate { readonly signal: AbortSignal; stopWriting?(reason:Error):void; run<T>(petId: string, operation: () => Promise<T>): Promise<T>; waitOutside?<T>(operation:()=>Promise<T>):Promise<T> }
export interface ActionLifecycle {
  makeDraft?(previous:CanonicalEnvelope,intent:OutboxIntent):CanonicalEnvelope;
  /** Pure validation against the latest canonical state; may mark dispatched. */
  prepare(draft: CanonicalEnvelope, intent: OutboxIntent): {allowed: boolean; reason?: string};
  /** Pure projection of a trusted executor receipt into the same envelope. */
  complete(draft: CanonicalEnvelope, intent: OutboxIntent, receipt: ExecutionReceipt): void;
  validateReceipt?(draft:CanonicalEnvelope,intent:OutboxIntent,receipt:ExecutionReceipt):ExecutionReceipt;
  reconcile(draft: CanonicalEnvelope, intent: OutboxIntent, receipt: ActionReceipt): void;
}

/** A dispatched operation is never automatically replayed after a crash. */
export class OutboxDispatcher {
  hasExecutor(actionType:string):boolean { return this.executors.has(actionType); }
  async cancelUnavailable(petId:string,actionId:string):Promise<void> {
    await this.gate.run(petId,async()=>{const client=await this.pool.connect();try{
      await client.query('BEGIN');const previous=await this.readForDispatch(client,petId,this.archive);
      const rows=await client.query('SELECT action_id,action_type,payload,state FROM silicon_genesis.outbox WHERE action_id=$1 AND pet_id=$2 FOR UPDATE',[actionId,petId]);const row=rows.rows[0];
      if(!row||row.state!=='pending'||this.executors.has(row.action_type))throw Error('待执行状态已变化');
      const draft=structuredClone(previous);
      const intent={id:row.action_id,type:row.action_type,payload:row.payload},receipt:ExecutionReceipt={status:'cancelled',evidence:{reason:'行动执行器不可用'}};
      this.lifecycle.complete(draft,intent,receipt);draft.version++;
      await this.writeDispatch(client,previous,draft,this.archive);
      await client.query("UPDATE silicon_genesis.outbox SET state='cancelled',receipt=$2::jsonb,updated_at=now() WHERE action_id=$1",[actionId,JSON.stringify(receipt)]);await client.query('COMMIT');this.notify(draft);
    }catch(error){await client.query('ROLLBACK');throw error;}finally{client.release();}});
  }
  private readonly active = new Map<string,{controller:AbortController;policy:string;done:Promise<void>;priority:boolean}>();
  private readonly priorityWaiting = new Map<string,Set<Promise<void>>>();
  private readonly listeners=new Map<(draft:CanonicalEnvelope)=>void,boolean>();
  onCommit(listener:(draft:CanonicalEnvelope)=>void,readOnly=false):()=>void {this.listeners.set(listener,readOnly);return ()=>this.listeners.delete(listener);}
  private notify(draft:CanonicalEnvelope):void {for(const [listener,readOnly] of this.listeners)try{listener(readOnly?draft:structuredClone(draft));}catch{/* feedback cannot undo a committed transaction */}}
  constructor(private readonly pool: Pool,
    private readonly executors: ReadonlyMap<string, (petId: string, intent: OutboxIntent, signal: AbortSignal) => Promise<ExecutionReceipt>>,
    private readonly gate: PetGate, private readonly lifecycle: ActionLifecycle,
    private readonly reconcilers: ReadonlyMap<string, (petId: string, intent: OutboxIntent, signal: AbortSignal) => Promise<ActionReceipt | null>>,
    private readonly archive?:ChatArchiveReader) {}

  /** Called after an authenticated pause/revocation request has been checked,
   * before it waits on the per-pet gate. Only interruptible work is aborted;
   * safe-point and noninterruptible work complete or time out normally. */
  interrupt(petId:string):void {
    const running=this.active.get(petId);
    if(running?.policy==='interruptible')running.controller.abort(new Error('用户暂停或撤销了权限'));
  }

  /** Only registered trusted adapters may query external receipts; callers
   * cannot supply a claimed result. Null leaves the action UNKNOWN. */
  async reconcile(actionId: string): Promise<boolean> {
    const read = await this.pool.connect();
    let row: any;
    try { row = (await read.query('SELECT action_id,pet_id,action_type,payload,state FROM silicon_genesis.outbox WHERE action_id=$1', [actionId])).rows[0]; }
    finally { read.release(); }
    if (!row || row.state !== 'unknown') throw new Error('行动不处于待对账状态');
    const petId = String(row.pet_id);
    return this.gate.run(petId, async () => {
      const resolver = this.reconcilers.get(row.action_type);
      if (!resolver) throw new Error('没有可信的行动对账器');
      const intent = {id:row.action_id,type:row.action_type,payload:row.payload};
      const receipt = await resolver(petId,intent,this.gate.signal);
      if (this.gate.signal.aborted) throw new Error('写入租约已失去');
      if (!receipt) return false;
      const client = await this.pool.connect();
      try {
        await client.query('BEGIN');
        const previous=await this.readForDispatch(client,petId,this.archive);
        const current = await client.query('SELECT state FROM silicon_genesis.outbox WHERE action_id=$1 AND pet_id=$2 FOR UPDATE', [actionId,petId]);
        if (current.rows[0]?.state !== 'unknown') throw new Error('行动状态已变化');
        const draft=structuredClone(previous);
        this.lifecycle.reconcile(draft,intent,receipt);
        draft.version++;
        await this.writeDispatch(client,previous,draft,this.archive);
        await client.query('UPDATE silicon_genesis.outbox SET state=$2,receipt=$3::jsonb,updated_at=now() WHERE action_id=$1', [actionId,receipt.status.toLowerCase(),JSON.stringify(receipt)]);
        await client.query('COMMIT');
        this.notify(draft);
        return true;
      } catch (error) { await client.query('ROLLBACK'); throw error; }
      finally { client.release(); }
    });
  }

  /** Call only after obtaining the exclusive application lease and proving no
   * previous dispatcher is alive. UNKNOWN requires executor-specific inquiry. */
  async recoverInterrupted(): Promise<number> {
    const read = await this.pool.connect();
    let rows: Array<{action_id:string;pet_id:string}>;
    try { rows = (await read.query("SELECT action_id,pet_id FROM silicon_genesis.outbox WHERE state='dispatched' ORDER BY created_at")).rows; }
    finally { read.release(); }
    let count = 0;
    for (const row of rows) await this.gate.run(row.pet_id, async () => {
      const client = await this.pool.connect();
      try {
        await client.query('BEGIN');
        const previous=await this.readForDispatch(client,row.pet_id,this.archive);
        const action = await client.query('SELECT action_id,action_type,payload,state,receipt FROM silicon_genesis.outbox WHERE action_id=$1 AND pet_id=$2 FOR UPDATE', [row.action_id,row.pet_id]);
        if (!action.rows.length || action.rows[0].state !== 'dispatched') { await client.query('ROLLBACK'); return; }
        const draft=structuredClone(previous);
        const intent = {id:action.rows[0].action_id,type:action.rows[0].action_type,payload:action.rows[0].payload};
        const ack=action.rows[0].receipt;
        const verified=intent.type==='qq.send'&&ack?.status==='completed'&&ack.evidence?.kind==='qq.send'&&
          ack.evidence.actionId===intent.id&&typeof ack.evidence.messageId==='string'&&ack.evidence.messageId.length>0;
        const receipt: ExecutionReceipt = verified?ack:{status:'unknown',evidence:{reason:'进程退出时执行结果未确认，须先对账'}};
        this.lifecycle.complete(draft,intent,receipt);
        draft.version++;
        await this.writeDispatch(client,previous,draft,this.archive);
        await client.query("UPDATE silicon_genesis.outbox SET state=$3,receipt=$2::jsonb,updated_at=now() WHERE action_id=$1", [row.action_id,JSON.stringify(receipt),receipt.status]);
        await client.query('COMMIT'); this.notify(draft); count++;
      } catch (error) { await client.query('ROLLBACK'); throw error; }
      finally { client.release(); }
    });
    return count;
  }

  async dispatch(actionId: string, archive=this.archive, yieldToCare?:(petId:string)=>boolean): Promise<ExecutionReceipt> {
    const lookup = await this.pool.connect();
    let petId: string, lane:string;
    try {
      const result = await lookup.query('SELECT pet_id,action_type FROM silicon_genesis.outbox WHERE action_id=$1', [actionId]);
      if (result.rows.length !== 1) throw new Error('行动不存在');
      petId = result.rows[0].pet_id;
      lane=result.rows[0].action_type==='qq.send'?'qq\0'+petId:petId;
    } finally { lookup.release(); }
    if(!yieldToCare)return this.gate.run(petId,()=>this.dispatchOwned(petId,lane,actionId,archive));
    const waiting=this.priorityWaiting.get(petId)??new Set<Promise<void>>();
    let finish!:()=>void;
    const done=new Promise<void>(resolve=>{finish=resolve;});
    waiting.add(done);
    this.priorityWaiting.set(petId,waiting);
    try{return await this.gate.run(petId,()=>this.dispatchOwned(petId,lane,actionId,archive,yieldToCare));}
    finally{
      waiting.delete(done);
      if(!waiting.size)this.priorityWaiting.delete(petId);
      finish();
    }
  }

  private async readForDispatch(client:Client,petId:string,archive?:ChatArchiveReader):Promise<CanonicalEnvelope> {
    if(archive){
      const current=await archive.read(client,petId,true);
      if(!current)throw Error('生命状态不存在');
      return current;
    }
    const {rows}=await client.query('SELECT version::text,payload FROM silicon_genesis.life_state WHERE pet_id=$1 FOR UPDATE',[petId]);
    const current=rows[0]?.payload;
    if(!current||current.petId!==petId||current.version!==Number(rows[0].version))throw Error('生命状态信封不一致');
    return current;
  }

  private async writeDispatch(client:Client,previous:CanonicalEnvelope,draft:CanonicalEnvelope,archive?:ChatArchiveReader){
    if(archive)await writeChatEnvelope(client,previous,draft,archive);
    else await client.query('UPDATE silicon_genesis.life_state SET version=$2,payload=$3::jsonb,updated_at=now() WHERE pet_id=$1',
      [draft.petId,draft.version,JSON.stringify(draft)]);
  }

  private async dispatchOwned(petId: string,lane:string, actionId: string, archive?:ChatArchiveReader,yieldToCare?:(petId:string)=>boolean): Promise<ExecutionReceipt> {
    while(true) {
      const running=this.active.get(lane);
      const waiting=yieldToCare||lane!==petId?undefined:this.priorityWaiting.get(petId)?.values().next().value;
      const completion=waiting??running?.done;
      if(!completion)break;
      if(yieldToCare&&running&&!running.priority&&!yieldToCare(petId))this.interrupt(petId);
      await (this.gate.waitOutside ? this.gate.waitOutside(()=>completion) : completion);
      if(this.gate.signal.aborted)throw new Error('写入租约已失去');
    }
    const persist=async(client:Client,previous:CanonicalEnvelope,draft:CanonicalEnvelope)=>{
      draft.version++;
      if(archive&&intent.type==='qq.send'){
        if(!await archive.write(client,previous.version,draft,true))throw Error('存档版本已变化');
      }else await this.writeDispatch(client,previous,draft,archive);
    };
    const client = await this.pool.connect();
    let intent: OutboxIntent, policy='noninterruptible';
    try {
      await client.query('BEGIN');
      const previous=await this.readForDispatch(client,petId,archive);
      const result = await client.query('SELECT action_id,pet_id,action_type,payload,state FROM silicon_genesis.outbox WHERE action_id=$1 FOR UPDATE', [actionId]);
      const row = result.rows[0];
      if (!row || row.pet_id !== petId || row.state !== 'pending') throw new Error('行动不处于待执行状态');
      if (!this.executors.has(row.action_type)) throw new Error('没有已注册的行动执行器');
      intent = {id:row.action_id,type:row.action_type,payload:row.payload};
      const draft=this.lifecycle.makeDraft?.(previous,intent)??structuredClone(previous);
      const decision = this.lifecycle.prepare(draft, intent);
      policy=draft.life.actions.find(action=>action.id===actionId)?.interruptPolicy ?? 'noninterruptible';
      if (!decision.allowed) {
        const receipt: ExecutionReceipt = {status:'cancelled',evidence:{reason:decision.reason || '当前状态不允许执行'}};
        this.lifecycle.complete(draft, intent, receipt);
        await persist(client,previous,draft);
        await client.query("UPDATE silicon_genesis.outbox SET state='cancelled',receipt=$2::jsonb,updated_at=now() WHERE action_id=$1", [actionId,JSON.stringify(receipt)]);
        await client.query('COMMIT');
        this.notify(draft);
        return receipt;
      }
      await persist(client,previous,draft);
      await client.query("UPDATE silicon_genesis.outbox SET state='dispatched',updated_at=now() WHERE action_id=$1", [actionId]);
      await client.query('COMMIT');
    } catch (error) { await client.query('ROLLBACK'); throw error; }
    finally { client.release(); }
    let receipt: ExecutionReceipt;
    const controller=new AbortController();
    const cancel=()=>controller.abort(this.gate.signal.reason);
    this.gate.signal.addEventListener('abort',cancel,{once:true});
    let finish!:()=>void;const done=new Promise<void>(resolve=>{finish=resolve;});
    this.active.set(lane,{controller,policy,done,priority:!!yieldToCare});
    try {
      if (this.gate.signal.aborted) throw new Error('写入租约不可用');
      const execute=async()=>{
        const outcome=await this.executors.get(intent.type)!(petId,intent,controller.signal);
        if(intent.type==='qq.send'&&outcome.status==='completed'&&outcome.evidence?.actionId===intent.id&&outcome.evidence.kind==='qq.send'&&outcome.evidence.messageId){
          const journal=await this.pool.connect();
          try{await journal.query("UPDATE silicon_genesis.outbox SET receipt=$2::jsonb WHERE action_id=$1 AND state='dispatched'",[intent.id,JSON.stringify(outcome)]);}
          finally{journal.release();}
        }
        return outcome;
      };
      // Let touch, care, chat and helper observations commit while the body is
      // moving. Reacquire the gate before projecting into the latest envelope.
      receipt = await (this.gate.waitOutside ? this.gate.waitOutside(execute) : execute());
      if (this.gate.signal.aborted) throw new Error('写入租约已失去');
      if (!receipt || !['completed','failed','cancelled','unknown'].includes(receipt.status) || !receipt.evidence || typeof receipt.evidence !== 'object') throw new Error('执行回执无效');
    } catch {
      receipt = {status:'unknown', evidence:{reason:'执行结果无法确认，须先对账'}};
    } finally {this.gate.signal.removeEventListener('abort',cancel);this.active.delete(lane);finish();}
    // Once the ownership lease is lost, do not perform any more writes from
    // this process; the next owner will reconcile the durable dispatched row.
    if (this.gate.signal.aborted) throw new Error('写入租约已失去，行动结果须由新实例对账');
    const doneClient = await this.pool.connect();
    try {
      await doneClient.query('BEGIN');
      const previous=await this.readForDispatch(doneClient,petId,archive);
      const draft=this.lifecycle.makeDraft?.(previous,intent)??structuredClone(previous);
      receipt = this.lifecycle.validateReceipt?.(draft,intent,receipt) ?? receipt;
      this.lifecycle.complete(draft, intent, receipt);
      await persist(doneClient,previous,draft);
      const result = await doneClient.query(`UPDATE silicon_genesis.outbox SET state=$2,receipt=$3::jsonb,updated_at=now()
        WHERE action_id=$1 AND state='dispatched' RETURNING action_id`, [actionId,receipt.status,JSON.stringify(receipt)]);
      if (result.rowCount !== 1) throw new Error('行动回执冲突，须对账');
      await doneClient.query('COMMIT');
      this.notify(draft);
      return receipt;
    } catch (error) { await doneClient.query('ROLLBACK'); throw error; }
    finally { doneClient.release(); }
  }
}
