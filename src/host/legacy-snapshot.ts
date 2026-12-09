import { ABILITIES } from '../../vendor/pet-plugins/behavior/core.mjs';
import { BODY_ACTIONS } from '../../vendor/pet-plugins/behavior/embodiment.mjs';
import { deriveAffect } from '../../vendor/pet-plugins/behavior/affect.mjs';
import { SOFT_SCENES } from '../../vendor/pet-plugins/behavior/soft-tantrum.mjs';
import { describeHumanity } from '../../vendor/dsh-pet/src/host/humanity.mjs';
import { spiritCost } from '../kernel/spirit.js';
import {bodyFear,isUnconscious} from './body-health.js';
import {hasRunningChat} from './active-conversation.js';
import {autonomousUsageProjection} from './autonomous-usage.js';
import type {CanonicalEnvelope,DesktopWorldState} from '../storage/postgres.js';
type Obj=Record<string,any>;

export function projectLabor(pet:Obj) {
  const labor=pet.labor||{},contracts=labor.contracts||[];
  const open=contracts.filter((c:Obj)=>['offered','working','paused','queued'].includes(c.status) && (!Number.isFinite(c.done)||!Number.isFinite(c.trips)||c.done<c.trips));
  const active=open[0];
  // Old thoughts lack the body state and time at which they were generated.
  const current=active?{...active,thought:''}:null;
  return {current,draft:labor.draft||null,execution:labor.execution||null,error:labor.error||null,
    message:labor.lastSpeech?.contractId===current?.id?labor.lastSpeech:null,awaitingReply:labor.awaitingReply===true,
    queue:open.slice(1),history:contracts.filter((c:Obj)=>['paid','declined','cancelled','unpaid'].includes(c.status)).slice(-12).reverse(),balance:pet.wallet?.balance};
}

export function projectCompanionDetails(p:Obj,now=Date.now(),life?:CanonicalEnvelope['life']) {
  const config=p.config||{};
  const day=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Hong_Kong',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date(now));
  const abilities=Object.fromEntries(Object.entries(p.abilities||{}).map(([key,value])=>[key,{...(value as Obj),title:(ABILITIES as Obj)[key]||key}]));
  const projectOutcome=autonomousUsageProjection(life,p.worksite?.strategyDecisionId);
  const learning={day,used:p.usage?.[day]?.totalCalls||0,limit:config.learning?.dailyModelCalls,days:Object.entries(p.usage||{}).sort(([a],[b])=>b.localeCompare(a)).map(([date,value])=>{const u=value as Obj,details=Array.isArray(u.callDetails)?u.callDetails:[];return {day:date,used:u.totalCalls||0,unattributed:Math.max(0,(u.totalCalls||0)-details.length),corrections:Array.isArray(u.corrections)?u.corrections:[],details:[...details].reverse().map(({activityRefs,...detail}:Obj)=>{
    const activity=projectOutcome({...detail,id:detail.id,status:detail.status,activityRefs});
    return activity?{...detail,activity}:detail;
  })};}),status:!config.networkLearning?'phone-closed':!p.abilities?.search||!Object.values(p.abilities||{}).some((a:any)=>a.status==='granted')?'permission-needed':'ready'};
  return {abilities,learning};
}

export function projectDesktopWorld(envelope:DesktopWorldState, now=Date.now()) {
  const p=envelope.legacy as Obj,h=describeHumanity(envelope.humanity,now);
  h.emotions.fear=Math.max(h.emotions.fear,bodyFear(envelope.humanity));
  const config=p.config||{},wallet=p.wallet||{},services=p.services||{},inventory=Array.isArray(services.inventory)?services.inventory:[],costs=config.costs||{};
  const service={menu:[{id:'rice',name:'大白饭',price:costs.feed,effects:{satiety:12,joy:12,stamina:2,comfort:3,love:3}}],inventory:inventory.filter((i:Obj)=>!['eaten','discarded'].includes(i.status)),eating:services.eating??null,balance:wallet.balance,frozen:wallet.frozen,phone:{price:0,spiritCost:spiritCost('learning.observe'),networkOpen:!!config.networkLearning,searchGranted:p.abilities?.search?.status==='granted',dailyRuns:config.exploration?.dailyRuns},purchasing:{price:costs.feed,shortfall:wallet.frozen?0:Math.max(0,(costs.feed||0)-(wallet.balance||0)),canAfford:!!wallet.frozen||wallet.balance>=costs.feed},foodNeed:{satiety:h.stats?.satiety??null,desire:h.desires?.food??null,lastFedAt:h.lastFedAt??null,resting:!!h.resting,body:h.body??null,feedCooldownUntil:h.cooldowns?.feed??0},recent:Object.values(services.receipts||{}).sort((a:any,b:any)=>(a.at||0)-(b.at||0)).slice(-5)};
  const labor=projectLabor(p);
  const unconscious=isUnconscious(envelope.humanity);
  const soft={scenes:Object.entries(SOFT_SCENES).map(([id,s])=>({id,label:s.label,pose:s.pose})),current:p.world?.soft?.current?.expires>now?p.world.soft.current:null};
  const world={...(p.world||{}),command:null,soft,activity:null,body:h.body||null,unconscious,sleeping:!unconscious&&!!(h.sleeping||h.resting),confirmedSleep:!unconscious&&envelope.humanity.sleeping===true,space:p.space||null,paused:envelope.life.constraints.paused,actions:{...BODY_ACTIONS,daze:['碎碎念-发呆碎碎念','发呆'],drink:['喝水','喝水'],pet:['点击回应-挠痒咯咯笑','被摸摸'],soothe:['点击回应-害羞惊讶','被安慰'],accompany:['待机呼吸休闲','安静陪伴']},affect:deriveAffect(h),services:service,labor};
  return {...world,chatActive:hasRunningChat(envelope,now)};
}

/** Projects the committed snapshot without advancing commands or settling labor. */
export function projectLegacySnapshot(envelope:CanonicalEnvelope, providers:Record<string,boolean>={}, now=Date.now()) {
  const p=structuredClone(envelope.legacy) as Obj, events=Array.isArray(p.events)?p.events:[],facts=(p.facts||[]).filter((x:Obj)=>!x.deleted),growth=p.growth||{};
  const sources=new Set<string>([...facts,...(growth.memories||[]),...(growth.persona?.versions||[])].flatMap((x:Obj)=>x.sources||[]));
  const {abilities,learning}=projectCompanionDetails(p,now,envelope.life);
  const world=projectDesktopWorld({...envelope,legacy:p},now);
  const {labor,services:service}=world;
  const state={...p,world:{...(p.world||{}),command:null},facts,sources:Object.fromEntries(events.filter((e:Obj)=>sources.has(e.id)).map((e:Obj)=>[e.id,{ts:e.ts,text:String(e.text||'').slice(0,1000)}])),seen:undefined,forgotten:undefined,events:events.slice(-100),reactionError:null,providers:{search:!!providers.search,fetch:!!providers.fetch,image:!!providers.image,model:!!providers.model,bili:!!providers.bili},abilities,jobs:(p.jobs||[]).slice(-20),stats:{events:events.length,memories:facts.length},growth:{...growth,memories:(growth.memories||[]).filter((m:Obj)=>!m.deleted),strategies:(growth.strategies||[]).filter((m:Obj)=>!m.deleted),attempts:(growth.attempts||[]).slice(-60),goals:(growth.goals||[]).slice(-30)},learning,services:service};
  return {state,world,labor,services:service};
}
