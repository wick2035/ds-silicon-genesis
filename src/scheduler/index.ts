import { PgBoss } from 'pg-boss';
import { createHash } from 'node:crypto';
import { Cognition, type CognitiveResult } from '../cognition/index.js';
import type { LifeKernel } from '../kernel/index.js';
import type { CognitiveResultCoordinator } from '../host/cognitive-result.js';
import type {DurableCognitiveBudget} from '../host/cognitive-budget.js';
import type {AutonomousCallRef} from '../host/autonomous-usage.js';
import { DESKTOP_IDLE_SECONDS, type DesktopIdleSample } from '../host/desktop-idle.js';

const queueFor = (petId: string) => 'life-wakeup-' + createHash('sha256').update(petId).digest('hex').slice(0, 24);
const JOB_SCHEMA = 'silicon_genesis_jobs';
/** Atomically lease due work and coalesce event IDs up to cursor. finish must preserve later events. */
export interface WakeCoordinator {
  claim(petId: string, now: string): Promise<{ cursor: string; changed: boolean } | null>;
  finish(petId: string, cursor: string, nextWakeAt: string): Promise<void>;
  release(petId: string, cursor: string): Promise<void>;
}
/** Must invoke the authoritative body/action adapter, never fabricate outcomes. */
export interface DeterministicActivity { run(petId: string, signal: AbortSignal, options: { allowAutonomous: boolean }): Promise<void> }
export interface SchedulerOptions {
  connectionString: string;
  petId: string;
  intervalSeconds: number;
  signal: AbortSignal;
  wakeCoordinator: WakeCoordinator;
  deterministic: DeterministicActivity;
  farm?:{settle(petId:string):Promise<unknown>};
  cooker?:{settle(petId:string):Promise<unknown>};
  groupConversation?: {run(petId:string,signal:AbortSignal):Promise<void>};
  foodRequests?: {run(petId:string,signal:AbortSignal):Promise<void>};
  survivalSpeech?:(petId:string,signal:AbortSignal)=>Promise<void>;
  resultCoordinator: CognitiveResultCoordinator;
  autonomousBudget?:Pick<DurableCognitiveBudget,'trackAutonomous'>;
  idleDesktopActivity?:(petId:string,signal:AbortSignal,idleSeconds:number)=>Promise<CognitiveResult|null>;
  dailyInitiative?:(petId:string,signal:AbortSignal)=>Promise<CognitiveResult|null>;
  development?: {run(petId:string,signal:AbortSignal):Promise<void>};
  reminders?: {run(petId:string,signal:AbortSignal):Promise<void>};
  whisper?: {settings():{automaticWhispers:boolean;whisperIntervalSec:number};run(petId:string,signal:AbortSignal):Promise<void>};
  cognitiveIntervalSeconds?: number;
  idle?: {snapshot():DesktopIdleSample|undefined};
  /** Must establish exclusive ownership and disable old autonomous writers before start. */
  assertExclusive: () => Promise<void>;
  onResult?: (result: CognitiveResult) => void;
}

/** The database queue deduplicates wakeups; it never executes proposed actions. */
export class LifeScheduler {
  private readonly boss: PgBoss;
  private readonly queue: string;
  private readonly controller = new AbortController();
  private starting?: Promise<void>;
  private stopping?: Promise<void>;
  private timer?: ReturnType<typeof setTimeout>;
  private pendingSend?: Promise<void>;
  private lastIdleCheck?: {generation:number;retryAt:number};
  private bossStarted = false;
  private started = false;
  private stopped = false;
  private readonly ownershipLost = () => { void this.stop().catch(() => this.report({ status: 'degraded', reason: 'stop_failed' })); };
  constructor(private readonly kernel: LifeKernel, private readonly cognition: Cognition, private readonly options: SchedulerOptions) {
    if (!options.resultCoordinator || !options.connectionString || !options.petId || !Number.isInteger(options.intervalSeconds) || options.intervalSeconds < 10 || (options.cognitiveIntervalSeconds !== undefined && (!Number.isInteger(options.cognitiveIntervalSeconds) || options.cognitiveIntervalSeconds < 300))) throw new Error('Invalid scheduler configuration');
    this.queue = queueFor(options.petId);
    this.boss = new PgBoss({ connectionString: options.connectionString, schema: JOB_SCHEMA });
    this.boss.on('error', () => { if (!this.stopped) this.report({ status: 'degraded', reason: 'wakeup_unavailable' }); });
    if (options.signal.aborted) { this.stopped = true; this.controller.abort(); }
    else options.signal.addEventListener('abort', this.ownershipLost, { once: true });
  }
  private nextInterval(now:number):number {
    const interval=this.options.intervalSeconds*1000;
    return Math.floor(now/interval)*interval+interval;
  }
  private idleDue():DesktopIdleSample|undefined {
    const idle=this.options.idle?.snapshot();
    if(!this.options.idleDesktopActivity || !idle || idle.seconds<DESKTOP_IDLE_SECONDS) return;
    if(this.lastIdleCheck?.generation===idle.generation && Date.now()<this.lastIdleCheck.retryAt) return;
    return idle;
  }
  async requestIdleWake():Promise<void> {
    if(this.idleDue()) await this.requestWake(this.options.petId);
  }
  private async settleTurn(decide:()=>Promise<CognitiveResult|null>,idleBefore:DesktopIdleSample|undefined,idleTurn=false):Promise<boolean>{
    const {petId,autonomousBudget}=this.options;
    const run=async(calls:readonly AutonomousCallRef[])=>{
      const result=await decide();
      await this.acceptResult(result,idleBefore,calls,idleTurn);
      if(result)this.report(result);
      return !!result||calls.length>0;
    };
    return autonomousBudget?autonomousBudget.trackAutonomous(petId,run):run([]);
  }
  private async acceptResult(result:CognitiveResult|null,idleBefore:DesktopIdleSample|undefined,
    calls:readonly AutonomousCallRef[],idleTurn:boolean):Promise<void> {
    const {petId,idle,resultCoordinator,autonomousBudget}=this.options,signal=this.controller.signal;
    if(signal.aborted)return;
    const stillIdle=()=>{
      const after=idle?.snapshot();
      return !!(idleBefore&&after&&idleBefore.seconds>=DESKTOP_IDLE_SECONDS&&
        after.seconds>=DESKTOP_IDLE_SECONDS&&idleBefore.generation===after.generation);
    };
    const desktopAvailable=()=>idleTurn?stillIdle():!!idle?.snapshot();
    if(result?.status==='proposed'){
      const plannedActivity=result.candidates.plan.some(step=>step.actionType==='body.activity');
      const activity=result.proposal?.actionType==='body.activity'&&result.proposal.parameters?.activity;
      if(plannedActivity || activity==='daze'&&!desktopAvailable() ||
        result.proposal?.actionType==='body.activity'&&activity!=='daze'&&!stillIdle()){
        result={...result,proposal:null,candidates:{...result.candidates,plan:[]}};
      }
    }
    if(autonomousBudget)await resultCoordinator.acceptTurn(petId,result,signal,{calls,desktopAvailable});
    else if(result?.status==='proposed')await resultCoordinator.accept(petId,result,signal);
  }
  private async runIdleActivity():Promise<boolean> {
    const idle=this.idleDue();
    if(!idle||this.controller.signal.aborted)return false;
    this.lastIdleCheck={generation:idle.generation,retryAt:Date.now()+this.options.intervalSeconds*1000};
    return this.settleTurn(()=>this.options.idleDesktopActivity!(this.options.petId,this.controller.signal,idle.seconds),idle,true);
  }
  async start(): Promise<void> {
    if (this.started || this.starting || this.stopped) throw new Error('Scheduler cannot be started');
    const startup = this.startInternal();
    this.starting = startup;
    try { await startup; } finally { this.starting = undefined; }
  }
  private async startInternal(): Promise<void> {
    let attemptedBossStart = false;
    try {
      await this.options.assertExclusive();
      if (this.stopped) throw new Error('Scheduler stopped');
      attemptedBossStart = true;
      await this.boss.start();
      this.bossStarted = true;
      if (this.stopped) throw new Error('Scheduler stopped');
      // exclusive policy admits at most one pending, retrying or active job per key.
      await this.boss.createQueue(this.queue, { policy: 'exclusive' });
      const queue = await this.boss.getQueue(this.queue);
      if (!queue || queue.policy !== 'exclusive') throw new Error('Existing wakeup queue is not exclusive');
      if (this.stopped) throw new Error('Scheduler stopped');
      await this.boss.work<{ petId: string }>(this.queue, async jobs => {
        for (const job of jobs) {
          if (this.controller.signal.aborted) return;
          if (job.data.petId !== this.options.petId) throw new Error('Incorrect pet wakeup');
          const claimedAt=Date.now(),nextWake=new Date(this.nextInterval(claimedAt)).toISOString();
          const claim = await this.options.wakeCoordinator.claim(this.options.petId, new Date(claimedAt).toISOString());
          if (!claim) {
            // A desktop idle sample can arrive between regular life ticks.
            await this.runIdleActivity();
            continue;
          }
          try {
            if (this.controller.signal.aborted) throw new Error('Scheduler stopped');
            const before = await this.kernel.getState(this.options.petId);
            if(before.body.health?.collapseSeconds===undefined){
              if(this.options.reminders)await this.options.reminders.run(this.options.petId,this.controller.signal);
              if(this.options.farm)await this.options.farm.settle(this.options.petId);
              if(this.options.cooker)await this.options.cooker.settle(this.options.petId);
            }
            if (this.controller.signal.aborted) throw new Error('Scheduler stopped');
            await this.options.deterministic.run(this.options.petId, this.controller.signal, { allowAutonomous: !before.constraints.paused });
            const sensed=before.body.health?await this.kernel.getState(this.options.petId):before;
            if(sensed.body.health?.status==='unconscious'){
              await this.options.wakeCoordinator.finish(this.options.petId,claim.cursor,nextWake);
              continue;
            }
            if(sensed.body.health?.collapseSeconds!==undefined&&this.options.survivalSpeech){
              try{await this.options.survivalSpeech(this.options.petId,this.controller.signal);}
              catch{if(!this.controller.signal.aborted)this.report({status:'degraded',reason:'survival_speech_unavailable'});}
              await this.options.wakeCoordinator.finish(this.options.petId,claim.cursor,nextWake);
              continue;
            }
            const acuteCold=sensed.body.health?.cold?.interferesWithActivity===true;
            const mildCold=!acuteCold&&sensed.body.health?.status==='stable'&&sensed.body.health.warmth==='冷';
            const ranWarmup=mildCold&&!sensed.constraints.paused&&await this.runIdleActivity();
            if(!ranWarmup&&!acuteCold&&!sensed.constraints.paused&&this.options.groupConversation){try{await this.options.groupConversation.run(this.options.petId,this.controller.signal);}catch{this.report({status:'degraded',reason:'group_conversation_unavailable'});}}
            if (this.controller.signal.aborted) throw new Error('Scheduler stopped');
            const resumed=!ranWarmup&&await this.options.resultCoordinator.resume(this.options.petId,this.controller.signal);
            const state = await this.kernel.getState(this.options.petId);
            if(!ranWarmup&&!acuteCold&&!state.constraints.paused && this.options.development)await this.options.development.run(this.options.petId,this.controller.signal);
            // A due turn considers her whole life, including quiet days.
            // Hunger and desktop idleness are not prerequisites for initiative.
            const ranIdle=ranWarmup||(!resumed&&!state.constraints.paused&&!acuteCold&&!mildCold &&
              !state.body.health?.cold?.sourceId&&await this.runIdleActivity());
            const idleBefore=this.options.idle?.snapshot();
            const desktopAvailable=this.options.autonomousBudget?!!idleBefore:undefined;
            if (!ranIdle && !resumed && !state.constraints.paused && await this.options.resultCoordinator.claimCognition(this.options.petId,this.options.cognitiveIntervalSeconds??1800,this.controller.signal,desktopAvailable)) {
              await this.settleTurn(async()=>{
                const fresh=await this.kernel.getState(this.options.petId);
                const affectedByCold=!!fresh.body.health?.cold?.sourceId;
                const daily=affectedByCold ? null : await this.options.dailyInitiative?.(this.options.petId,this.controller.signal);
                return daily??this.cognition.propose(fresh,this.controller.signal,()=>this.kernel.getState(this.options.petId));
              },idleBefore);
            }
            // An independent, rate-limited appeal never takes priority over
            // comprehensive cognition or spends its daily allowance.
            if(this.options.foodRequests&&!this.controller.signal.aborted){try{await this.options.foodRequests.run(this.options.petId,this.controller.signal);}catch{this.report({status:'degraded',reason:'food_request_unavailable'});}}
            if (this.controller.signal.aborted) throw new Error('Scheduler stopped');
            await this.options.wakeCoordinator.finish(this.options.petId,claim.cursor,nextWake);
          } catch (error) {
            await this.options.wakeCoordinator.release(this.options.petId, claim.cursor);
            throw error;
          }
        }
      });
      if (this.stopped) throw new Error('Scheduler stopped');
      this.started = true;
      await this.pump();
      if (this.stopped) throw new Error('Scheduler stopped');
    } catch (error) {
      if (attemptedBossStart) { try { await this.boss.stop({ graceful: true }); } finally { this.bossStarted = false; } }
      this.started = false;
      throw error;
    }
  }
  private report(result: CognitiveResult): void { try { this.options.onResult?.(result); } catch { /* observers cannot alter job state */ } }
  async requestWake(petId:string):Promise<void> {
    if(petId!==this.options.petId)throw Error('Incorrect pet wakeup');
    if (this.stopped || !this.started) return;
    if(this.pendingSend)return this.pendingSend;
    const sending = (async () => {
      try {
        // Exclusive queue + singletonKey deduplicates across restarts and retries.
        await this.boss.send(this.queue, { petId: this.options.petId }, { singletonKey: this.options.petId, retryLimit: 3 });
      } catch { if (!this.stopped) this.report({ status: 'degraded', reason: 'wakeup_unavailable' }); }
    })();
    this.pendingSend = sending;
    try { await sending; } finally { if (this.pendingSend === sending) this.pendingSend = undefined; }
  }
  private async pump(): Promise<void> {
    await this.requestWake(this.options.petId);
    // This independent timer repairs the wakeup after a job exhausts retries.
    if (!this.stopped && this.started) {
      const now=Date.now();
      this.timer = setTimeout(() => { void this.pump(); }, this.nextInterval(now)-now);
    }
  }
  async stop(): Promise<void> {
    if (this.stopping) return this.stopping;
    this.stopped = true;
    this.controller.abort();
    this.options.signal.removeEventListener('abort', this.ownershipLost);
    if (this.timer) clearTimeout(this.timer);
    const stop = (async () => {
      if (this.starting) { try { await this.starting; } catch { /* startup performs cleanup */ } }
      if (this.pendingSend) await this.pendingSend;
      if (this.bossStarted) { await this.boss.stop({ graceful: true }); this.bossStarted = false; }
      this.started = false;
    })();
    this.stopping = stop;
    return stop;
  }
}
