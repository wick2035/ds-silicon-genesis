import type {ChatArchiveReader} from './chat-write.js';
import type { Body, Emotions, KernelStore, LegacyCognitiveContext, LifeState } from '../kernel/types.js';
import type { PetGate } from './uow.js';

export interface Queryable {
  query(sql: string, values?: unknown[]): Promise<{ rows: any[]; rowCount: number | null }>;
}
type CognitiveState = Omit<LifeState, 'petId' | 'version' | 'body' | 'emotions' | 'legacyContext'>;
export interface CanonicalEnvelope {
  petId: string;
  version: number;
  legacy: Record<string, unknown>;
  humanity: Record<string, unknown>;
  life: CognitiveState;
}
export type DesktopWorldState = Pick<CanonicalEnvelope,'petId'|'legacy'|'humanity'> & {
  life:{constraints:Pick<CognitiveState['constraints'],'paused'>};
};
export type HumanityView = 'full'|'desktop';
// These maps hold idempotency receipts. Body simulation and animation do not consume them.
function desktopHumanity(humanity:CanonicalEnvelope['humanity']) {
  const {canonicalActions,serviceActions,...body}=humanity;
  return body;
}
export type FarmSceneState = Pick<CanonicalEnvelope,'legacy'|'humanity'> & {
  life:{invalidSources:CognitiveState['invalidSources'];constraints:Pick<CognitiveState['constraints'],'paused'>;spirit?:Pick<NonNullable<CognitiveState['spirit']>,'mode'>}
};
export type BodyProjection = (envelope: Readonly<CanonicalEnvelope>) => {body: Body; emotions: Emotions};
export type LegacyProjection = (envelope: Readonly<CanonicalEnvelope>) => LegacyCognitiveContext;
const canonical = (value: unknown): unknown => Array.isArray(value) ? value.map(canonical) :
  value && typeof value === 'object' ? Object.fromEntries(Object.entries(value as Record<string, unknown>)
    .sort(([a], [b]) => a.localeCompare(b)).map(([key, item]) => [key, canonical(item)])) : value;
const equal = (left: unknown, right: unknown) => JSON.stringify(canonical(left)) === JSON.stringify(canonical(right));
const budgetDay=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Hong_Kong',year:'numeric',month:'2-digit',day:'2-digit'});

/** Host mutations and kernel mutations must both use this envelope and CAS. */
export class PostgresKernelStore implements KernelStore {
  constructor(private readonly db: Queryable, private readonly projectBody: BodyProjection, private readonly gate: PetGate,
    private readonly projectLegacy: LegacyProjection, private readonly reads:Queryable=db,private readonly archive?:ChatArchiveReader) {}

  // These read-only projections are safe on a separate connection and avoid
  // transferring the archive on every scene refresh and animation receipt.
  async loadHumanity(petId:string,view:HumanityView='full'):Promise<CanonicalEnvelope['humanity']|null> {
    const select=(human:CanonicalEnvelope['humanity'])=>view==='desktop' ? desktopHumanity(human) : human;
    if (this.archive) return this.archive.project(this.db,petId,at=>select(at('humanity')));
    const state=await this.loadEnvelope(petId);
    return state ? select(state.humanity) : null;
  }

  async loadDesktopWorld(petId:string):Promise<DesktopWorldState|null> {
    if (!this.archive) return this.loadEnvelope(petId);
    return this.archive.project(this.db,petId,at=>{
      const turns:Record<string,{status:string}>=at('legacy','chatTurns')??{};
      return {
        petId:at('petId'), humanity:desktopHumanity(at('humanity')),
        life:{constraints:{paused:at('life','constraints','paused')}},
        legacy:{
          world:at('legacy','world'), space:at('legacy','space'),
          chatTurns:Object.fromEntries(Object.entries(turns).filter(([,turn])=>turn.status==='running')),
          labor:at('legacy','labor'), services:at('legacy','services'),
          wallet:{balance:at('legacy','wallet','balance'),frozen:at('legacy','wallet','frozen')},
          config:{costs:{feed:at('legacy','config','costs','feed')},networkLearning:at('legacy','config','networkLearning'),
            exploration:{dailyRuns:at('legacy','config','exploration','dailyRuns')}},
          abilities:{search:{status:at('legacy','abilities','search','status')}}
        }
      };
    });
  }

  async loadTokenScene(petId:string):Promise<Pick<CanonicalEnvelope,'version'|'legacy'>|null> {
    if(this.archive)return this.archive.project(this.reads,petId,(at,version)=>({version,legacy:{
      tokens:at('legacy','tokens')??null,wallet:{balance:at('legacy','wallet','balance')??null}
    }}));
    const {rows}=await this.reads.query(`
      SELECT version::text, payload#>'{legacy,tokens}' AS tokens, payload#>'{legacy,wallet,balance}' AS balance
      FROM silicon_genesis.life_state WHERE pet_id=$1`,[petId]);
    const row=rows[0];
    return row?{version:Number(row.version),legacy:{tokens:row.tokens,wallet:{balance:row.balance}}}:null;
  }

  async loadWorksiteCommand(petId:string):Promise<Record<string,any>|null> {
    if(this.archive)return this.archive.project(this.reads,petId,at=>at('legacy','world','command')??null);
    const {rows}=await this.reads.query(
      "SELECT payload#>'{legacy,world,command}' AS command FROM silicon_genesis.life_state WHERE pet_id=$1",[petId]);
    return rows[0]?.command??null;
  }

  async loadWorksite(petId:string):Promise<{legacy:CanonicalEnvelope['legacy'];life:Pick<CognitiveState,'actions'|'invalidSources'>}|null> {
    if(this.archive)return this.archive.project(this.reads,petId,at=>({legacy:{
      worksite:at('legacy','worksite')??null,farmVisit:at('legacy','farmVisit')??null,labor:at('legacy','labor')??null,
      wallet:{balance:at('legacy','wallet','balance')??null},
      world:{command:at('legacy','world','command')??null,commandHistory:at('legacy','world','commandHistory')??null}
    },life:{
      actions:((at('life','actions')??[]) as CognitiveState['actions']).filter(a=>a?.actionType==='labor.step'&&a.status==='UNKNOWN'),
      invalidSources:at('life','invalidSources')??{}
    }}));
    const {rows}=await this.reads.query(`
      WITH subject AS MATERIALIZED (
        SELECT payload->'legacy' AS legacy,payload#>'{life,actions}' AS actions,payload#>'{life,invalidSources}' AS invalid_sources
        FROM silicon_genesis.life_state WHERE pet_id=$1
      )
      SELECT jsonb_build_object('worksite',legacy->'worksite','farmVisit',legacy->'farmVisit',
        'labor',legacy->'labor','wallet',jsonb_build_object('balance',legacy#>'{wallet,balance}'),
        'world',jsonb_build_object('command',legacy#>'{world,command}','commandHistory',legacy#>'{world,commandHistory}')) AS legacy,
        jsonb_path_query_array(actions,'$[*] ? (@.actionType == "labor.step" && @.status == "UNKNOWN")') AS actions,invalid_sources
      FROM subject`,[petId]);
    return rows.length?{legacy:rows[0].legacy,life:{actions:rows[0].actions??[],invalidSources:rows[0].invalid_sources??{}}}:null;
  }

  async loadFarmScene(petId:string):Promise<FarmSceneState|null> {
    if(!this.archive)return this.loadCommittedEnvelope(petId);
    return this.archive.project(this.reads,petId,at=>{
      const farm=at('legacy','farm'),weatherEventId=farm?.day.eventId;
      const invalidWeather=typeof weatherEventId==='string' ? at('life','invalidSources',weatherEventId) : undefined;
      const mode=at('life','spirit','mode');
      return {legacy:{
        farm,farmVisit:at('legacy','farmVisit')??undefined,farmSeedBundles:at('legacy','farmSeedBundles'),
        wallet:{balance:at('legacy','wallet','balance'),frozen:at('legacy','wallet','frozen')},
        worksite:at('legacy','worksite'),labor:{contracts:at('legacy','labor','contracts')},
        config:{autonomousPaused:at('legacy','config','autonomousPaused'),costs:{riceSeed:at('legacy','config','costs','riceSeed')}},
        growth:{stopAt:at('legacy','growth','stopAt')}
      },humanity:{
        helperReady:at('humanity','helperReady'),restrained:at('humanity','restrained'),
        sleeping:at('humanity','sleeping'),restingUntil:at('humanity','restingUntil'),health:at('humanity','health')
      },life:{
        constraints:{paused:at('life','constraints','paused')===true},
        ...(mode?{spirit:{mode}}:{}),
        invalidSources:invalidWeather===undefined?{}:{[weatherEventId]:invalidWeather}
      }};
    });
  }

  loadEnvelope(petId: string): Promise<CanonicalEnvelope | null> {
    return this.readEnvelope(this.db,petId);
  }

  /** Reuse a caller-owned snapshot only while its committed version is current. */
  async refreshEnvelope(snapshot:CanonicalEnvelope):Promise<CanonicalEnvelope|null> {
    const {rows}=await this.db.query('SELECT version::text AS version FROM silicon_genesis.life_state WHERE pet_id=$1',[snapshot.petId]);
    if(!rows.length)return null;
    return Number(rows[0].version)===snapshot.version?snapshot:this.loadEnvelope(snapshot.petId);
  }

  loadCommittedEnvelope(petId: string): Promise<CanonicalEnvelope | null> {
    return this.readEnvelope(this.reads,petId);
  }

  async loadLifeSettings(petId:string) {
    const row=this.archive?await this.archive.project(this.reads,petId,(at,version)=>({
      version,paused:at('life','constraints','paused'),permissions:at('life','constraints','permissions'),
      groupChatBlocked:at('legacy','config','qqGroupBlocked')
    })):(await this.reads.query(
      `SELECT version::text AS version, payload#>'{life,constraints,paused}' AS paused,
        payload#>'{life,constraints,permissions}' AS permissions,
        payload#>'{legacy,config,qqGroupBlocked}' AS "groupChatBlocked"
        FROM silicon_genesis.life_state WHERE pet_id=$1`,[petId])).rows[0];
    const version=Number(row?.version);
    if(!Number.isSafeInteger(version)||typeof row?.paused!=='boolean'||!Array.isArray(row.permissions))
      throw Error('生命设置不可用');
    return {version,paused:row.paused as boolean,permissions:row.permissions as string[],groupChatBlocked:row.groupChatBlocked===true};
  }

  private async readEnvelope(db:Queryable,petId:string):Promise<CanonicalEnvelope|null> {
    if(this.archive){
      const state=await this.archive.read(db,petId);
      if(!state)return null;
      if(!state.legacy||!state.humanity||!state.life||Object.hasOwn(state.life,'body')||
        Object.hasOwn(state.life,'emotions')||Object.hasOwn(state.life,'legacyContext'))throw Error('生命状态信封无效，已停止读取');
      return structuredClone(state);
    }
    const result = await db.query(
      'SELECT version::text AS version, payload FROM silicon_genesis.life_state WHERE pet_id=$1', [petId]);
    if (!result.rows.length) return null;
    const { payload } = result.rows[0];
    const version = Number(result.rows[0].version);
    if (!Number.isSafeInteger(version) || payload?.petId !== petId || payload?.version !== version ||
        !payload.legacy || !payload.humanity || !payload.life ||
        Object.hasOwn(payload.life, 'body') || Object.hasOwn(payload.life, 'emotions') || Object.hasOwn(payload.life, 'legacyContext'))
      throw new Error('生命状态信封无效，已停止读取');
    return payload as CanonicalEnvelope;
  }

  async load(petId: string): Promise<LifeState | null> {
    const envelope = await this.loadEnvelope(petId);
    if (!envelope) return null;
    return this.projectEnvelope(envelope);
  }

  projectChatEnvelope(envelope:CanonicalEnvelope):LifeState {
    // The chat already owns a detached turn snapshot.
    return {...this.projectReadState(envelope),legacyContext:this.projectLegacy(envelope)};
  }

  projectEnvelope(envelope:CanonicalEnvelope):LifeState {
    return {...structuredClone(this.projectReadState(envelope)),legacyContext:this.projectLegacy(envelope)};
  }

  /** Shares archive arrays with the envelope. Use only for read-only views. */
  projectReadState(envelope:CanonicalEnvelope):Omit<LifeState,'legacyContext'> {
    const life=envelope.life, constraints={...life.constraints}, legacy=envelope.legacy as Record<string,any>;
    const day=budgetDay.format(new Date());
    const limit=legacy.config?.learning?.dailyModelCalls, used=legacy.usage?.[day]?.totalCalls ?? 0;
    if(Number.isSafeInteger(limit) && limit>=0 && Number.isSafeInteger(used) && used>=0)
      constraints.remainingBudget=Math.max(0,Math.max(0,limit-2)-used);
    return {...life,constraints,petId:envelope.petId,version:envelope.version,...this.projectBody(envelope)};
  }

  async commitEnvelope(petId: string, expectedVersion: number, next: CanonicalEnvelope): Promise<boolean> {
    return this.gate.run(petId, () => this.commitEnvelopeOwned(petId, expectedVersion, next));
  }

  private async commitEnvelopeOwned(petId: string, expectedVersion: number, next: CanonicalEnvelope): Promise<boolean> {
    if (!Number.isSafeInteger(expectedVersion) || expectedVersion < 0 || next.petId !== petId ||
        next.version !== expectedVersion + 1 || !next.legacy || !next.humanity || !next.life ||
        Object.hasOwn(next.life, 'body') || Object.hasOwn(next.life, 'emotions') || Object.hasOwn(next.life, 'legacyContext'))
      throw new Error('生命状态信封或版本无效');
    if(this.archive)return this.archive.write(this.db,expectedVersion,next);
    const result = await this.db.query(
      `UPDATE silicon_genesis.life_state SET version=$3, payload=$4::jsonb, updated_at=now()
       WHERE pet_id=$1 AND version=$2 RETURNING pet_id`,
      [petId, expectedVersion, next.version, JSON.stringify(next)]);
    return result.rowCount === 1;
  }

  async commit(petId: string, expectedVersion: number, next: LifeState): Promise<boolean> {
    const current = await this.loadEnvelope(petId);
    if (!current || current.version !== expectedVersion) return false;
    const projected = this.projectBody(current);
    if (!equal(next.body, projected.body) || !equal(next.emotions, projected.emotions))
      throw new Error('身体和情绪只能由身体权威更新');
    if (!equal(next.legacyContext, this.projectLegacy(current))) throw new Error('原角色与成长上下文不能从认知投影修改');
    const {petId: nextId, version, body: _body, emotions: _emotions, legacyContext: _legacy, ...life} = next;
    return this.commitEnvelope(petId, expectedVersion, {...current, petId: nextId, version, life});
  }

  async create(initial: CanonicalEnvelope): Promise<boolean> {
    return this.gate.run(initial.petId, () => this.createOwned(initial));
  }

  private async createOwned(initial: CanonicalEnvelope): Promise<boolean> {
    if (initial.version !== 0 || !initial.petId || !initial.legacy || !initial.humanity || !initial.life ||
        Object.hasOwn(initial.life, 'body') || Object.hasOwn(initial.life, 'emotions') || Object.hasOwn(initial.life, 'legacyContext')) throw new Error('初始信封无效');
    const layout=await this.db.query("SELECT to_regclass('silicon_genesis.life_state_base') IS NOT NULL AS available");
    const table=layout.rows[0]?.available?'silicon_genesis.life_state_base':'silicon_genesis.life_state';
    const result = await this.db.query(
      `INSERT INTO ${table}(pet_id,version,payload) VALUES($1,0,$2::jsonb)
       ON CONFLICT (pet_id) DO NOTHING RETURNING pet_id`, [initial.petId, JSON.stringify(initial)]);
    return result.rowCount === 1;
  }
}
