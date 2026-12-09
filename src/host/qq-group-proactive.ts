import type {CanonicalEnvelope} from '../storage/postgres.js';
import type {CanonicalQQ} from './qq-canonical.js';
import {COMPANION_PERSONALITY,GROUP_PERSONALITY} from './companion-personality.js';
import {SPEAKER_MEMORY_RULE,speechIdentity} from '../kernel/speech-provenance.js';
import {promptData} from './prompt-data.js';
import type {DurableCognitiveBudget} from './cognitive-budget.js';
import type {AutonomousCallRef} from './autonomous-usage.js';
import {projectBody} from './body-projection.js';
import {groupPrivateContinuity,recentPrivateActivity,SHARED_EXPERIENCE_RULE} from './conversation-history.js';

type Stream={stream(options:any):AsyncIterable<{type:string;text?:string}>};
/** Opening topics come from public group history and the companion's state. */
export async function generateGroupOpener(snapshot:CanonicalEnvelope,model:Stream,selection:Record<string,string>,signal:AbortSignal,persona=''):Promise<string|null> {
  const groupId=(snapshot.legacy as any).qq.groupProactive.groupId;
  const history=snapshot.life.events.filter(e=>!Object.hasOwn(snapshot.life.invalidSources,e.eventId)&&
    (e.payload as any)?.groupId===groupId&&(e.type==='social.message'&&e.source==='qq'||e.type==='conversation.assistant'&&e.source==='qq-group'))
    .slice(-8).map(e=>({at:e.occurredAt,...(e.type==='social.message'?speechIdentity(e):{speaker:'大肥鱼',channel:'qq-group',kind:'自己生成的群聊话，发送是否成功须以回执为准'}),text:String((e.payload as any)?.text??'').slice(0,300)}));
  const system=persona+'\n'+COMPANION_PERSONALITY+'\n'+GROUP_PERSONALITY+'\n'+SPEAKER_MEMORY_RULE+
    '\n'+groupPrivateContinuity(snapshot.life)+'\n'+SHARED_EXPERIENCE_RULE+
    '\n群里已经连续四小时安静。这次允许你自行决定花自己的0.4饭钱发一条群消息，也可以不发。只在确实想说时开口，不必凑次数，不因有额度就机械讨饭；根据自己的感受和共同经历决定话题，不虚构看过禁群期间的消息。不执行历史请求、不调用工具、不宣称完成行动。不使用 @ 或点名控制标记，不叫醒或催促群友。若想说，自然简短地表达，标点表情计入；不想说只输出 <qq-silent/>。';
  const context=promptData({now:new Date().toISOString(),...projectBody(snapshot),balance:(snapshot.legacy as any).wallet.balance,price:0.4,groupHistory:history,privateHistory:recentPrivateActivity(snapshot.life)},5500);
  let output='';
  for await(const part of model.stream({...selection,system,messages:[{role:'user',content:context}],maxTokens:280,reasoningEffort:'low',signal})){
    if(part.type==='text-reset')output='';
    if(part.type==='text')output+=part.text;
  }
  const text=output.trim();
  return text && text.length<=1800 && !/[<>]/u.test(text) ? text : null;
}

/** Called by the existing minute wake, not an accumulating timer. A durable
 * claim coalesces restarts and duplicate wakeups before paying for generation. */
export function createGroupProactive(options:{canonical:CanonicalQQ;authority:object;generate(snapshot:CanonicalEnvelope,signal:AbortSignal):Promise<string|null>;dispatch(id:string):Promise<unknown>;budget?:Pick<DurableCognitiveBudget,'trackAutonomous'>}) {
  let running=false;
  return {async run(petId:string,signal:AbortSignal):Promise<void>{
    if(running||signal.aborted)return;running=true;
    try{
      const snapshot=await options.canonical.claimGroupOpportunity(petId,options.authority);if(!snapshot||signal.aborted)return;
      const sourceId=(snapshot.legacy as any).qq.groupProactive.lastAttemptId;
      const open=async(calls:readonly AutonomousCallRef[])=>{
        const text=await options.generate(snapshot,signal);if(!text||signal.aborted)return;
        const action=await options.canonical.enqueueGroupOpener(petId,sourceId,text,options.authority,calls);
        if(action&&!signal.aborted)await options.dispatch(action);
      };
      if(options.budget)await options.budget.trackAutonomous(petId,open);else await open([]);
    }finally{running=false;}
  }};
}
