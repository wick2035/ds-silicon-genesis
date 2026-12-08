import type {CanonicalEnvelope} from '../storage/postgres.js';
import {cookerFacts,validateStartCooking} from './rice-cooker.js';
import {riceAvailability,validateRiceMeal} from './rice-inventory.js';

export const foodActionTypes=['service.buy-rice','service.cook-rice','service.eat-rice'] as const;
type FoodAction=typeof foodActionTypes[number];
export const isFoodAction=(type:string):type is FoodAction=>foodActionTypes.some(action=>action===type);
const foodResult=(validate:()=>void):string|null=>{
  try{validate();return null;}catch(error){return error instanceof Error?error.message:'食物条件不可用';}
};

export function foodDecisionOptions(state:CanonicalEnvelope) {
  const {purchase,inventory,availableItemIds}=riceAvailability(state), cooker=cookerFacts(state);
  const cookingPending=state.life.actions.some(a=>a.actionType==='service.cook-rice'&&['PENDING','DISPATCHED','UNKNOWN'].includes(a.status));
  const cookBlock=cookingPending?'上一次开锅还在等确认':cooker.batch?'锅里正在煮饭':
    cooker.remaining?'锅里还有熟饭':cooker.raw===0?'米缸里没有生米':foodResult(()=>validateStartCooking(state,1));
  const priority=inventory.find(item=>item.status==='available')?.source;
  const edible=inventory.filter(item=>item.status==='available'&&item.source===priority).map(item=>item.id);
  return {purchase,cooking:{maxBowls:cookBlock?0:cooker.maxBowls,reason:cookBlock},eating:{itemIds:edible,
    reason:availableItemIds.length?null:'目前没有可吃的熟饭'}};
}

/** Prior failures stay in the decision context even if other actions occurred since. */
export function recentFoodOutcomes(state:CanonicalEnvelope) {
  const live=(id:string)=>!Object.hasOwn(state.life.invalidSources,id);
  return state.life.actions.filter(action=>action.autonomous&&isFoodAction(action.actionType)&&action.sourceIds.every(live))
    .slice(-3).map(action=>{
      const receipt=state.life.receipts.find(r=>r.actionId===action.id&&r.receiptId===action.receiptId&&live(r.receiptId));
      const cancellation=state.life.events.filter(e=>e.type==='action.cancelled'&&live(e.eventId)&&
        (e.payload as {actionId?:string}|null)?.actionId===action.id).at(-1);
      const reason=receipt?.details.reason??(cancellation?.payload as {reason?:unknown}|undefined)?.reason;
      return {actionType:action.actionType,status:action.status,at:action.updatedAt,
        ...(typeof reason==='string'?{reason:reason.slice(0,160)}:{})};
    });
}

/** Check current facts before offering an action and again before persisting it. */
export function foodDecisionBlock(state:CanonicalEnvelope,type:string,parameters?:Record<string,unknown>):string|null {
  if(!isFoodAction(type))return null;
  const options=foodDecisionOptions(state);
  if(type==='service.buy-rice')return options.purchase.reason;
  if(type==='service.cook-rice')return options.cooking.reason??(parameters?foodResult(()=>validateStartCooking(state,parameters.bowls)):null);
  if(options.eating.reason||!parameters)return options.eating.reason;
  const invalid=foodResult(()=>validateRiceMeal(state,parameters.itemId));
  if(invalid)return invalid;
  return options.eating.itemIds.includes(parameters.itemId as string)?null:'请先吃锅里可用的熟饭，或选择另一碗仍可用的饭';
}

/** Keep the relevant condition stable through chat, routine hunger and small
 * balance changes. A newly feasible or different resource can be tried. */
export function foodDecisionConditions(state:CanonicalEnvelope,type:FoodAction,parameters:Record<string,unknown>) {
  const pet=state.legacy as Record<string,any>,human=state.humanity;
  const options=foodDecisionOptions(state);
  if(type==='service.buy-rice')return {canBuy:options.purchase.allowed,inside:pet.worksite?.inside===true};
  if(type==='service.cook-rice')return {maxBowls:options.cooking.maxBowls};
  return {eligible:options.eating.itemIds.includes(parameters.itemId as string),ready:human.helperReady===true,
    sleeping:human.sleeping===true,restrained:human.restrained===true,full:Number((human.stats as any)?.satiety)>90,
    inside:pet.worksite?.inside===true||!!pet.farmVisit};
}
