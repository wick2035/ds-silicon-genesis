import {operatorDescription} from '../kernel/operator-presence.js';
import type {CanonicalEnvelope} from '../storage/postgres.js';
import {runReaction} from './reaction-response.js';

/** Only committed manual transfers produce a reaction, never historical replay. */
export function createWorksiteReactions(initial:CanonicalEnvelope,
  respond:(petId:string,event:{eventId:string;description:string},signal:AbortSignal)=>Promise<string>,
  publish:(petId:string,event:{eventId:string;action:'enter-forced'|'release'|'force-work'|'touch'|'drag'},text:string,fallback:boolean)=>Promise<void>,signal?:AbortSignal) {
  const seen=new Set(initial.life.events.map(event=>event.eventId));
  return (state:CanonicalEnvelope)=>{
    if(signal?.aborted||state.petId!==initial.petId)return;
    for(const event of state.life.events){
      if(seen.has(event.eventId))continue;
      seen.add(event.eventId);
      const action=(event.payload as any)?.action;
      if(event.type!=='interaction.worksite'||!['enter-forced','release','force-work','touch','drag'].includes(action)||Object.hasOwn(state.life.invalidSources,event.eventId))continue;
      const transfer={eventId:event.eventId,action:action as 'enter-forced'|'release'|'force-work'|'touch'|'drag'};
      const description=action==='touch'?'爸爸刚刚在搬砖工地碰了碰你，请根据当前身体和心情自然回应。':action==='drag'?'爸爸刚刚在搬砖工地拖动了你，原来的动作被打断，请根据此刻感受自然回应。':action==='enter-forced'?'爸爸刚刚把你拖进了搬砖网页，等人来接你才能出去。请根据自己的感受自然地对爸爸说一句话。':action==='release'?'爸爸刚刚把你从搬砖网页接回了桌面。请根据自己的感受自然地对爸爸说一句话。':'爸爸刚刚强制你进入工地继续搬砖，违背了你的意愿。这次强迫已使恐惧与压力上升、安全感下降；实际疼痛与疲惫见身体记录。结合被强迫的经历、当前恐惧、疼痛和与爸爸的关系，自主决定如何反应、表达或抗议，不要把这当作自愿接活，不要编造未发生的搬运或伤害。';
      void runReaction(signal=>respond(state.petId,{eventId:event.eventId,description:operatorDescription(description,event)},signal),'worksite',signal)
        .then(result=>{if(result&&!signal?.aborted)return publish(state.petId,transfer,result.text,result.fallback);}).catch(error=>console.error('[worksite] 无法显示回应',error));
    }
  };
}
