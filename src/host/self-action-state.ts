import type {ActionProposal,LifeState} from '../kernel/types.js';

// Match the body's existing thirst threshold and wait for the previous sip to settle.
export function needsSelfWater(human:Record<string,any>,now:number):boolean {
  return human.helperReady===true && human.restrained===false && !human.sleeping &&
    !(human.restingUntil>now) && human.stats?.hydration<30 && !(human.cooldowns?.water>now);
}

/** Drinking is self care, not evidence that dad supplied care. Reuse an
 * existing physical-care grant without rewriting saved capabilities. */
export function selfActionState(state:LifeState,proposal:ActionProposal):LifeState {
  if(proposal.actionType!=='care.water'||state.constraints.capabilities.some(c=>c.name==='care.water'))return state;
  const care=state.constraints.capabilities.find(c=>c.name==='care.feed'&&c.enabled);
  if(!care)return state;
  return {...state,constraints:{...state.constraints,capabilities:[...state.constraints.capabilities,{...care,name:'care.water'}]}};
}
