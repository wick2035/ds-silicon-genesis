import type {FarmSceneState} from '../storage/postgres.js';

export type Scene = 'desktop'|'worksite'|'farm';
type IndoorScene = Exclude<Scene,'desktop'>;
export type SceneMove = {to:Scene;from?:IndoorScene};

export function checkSceneMovement(state:FarmSceneState,now:number,autonomous=true) {
  const human=state.humanity,pet=state.legacy as Record<string,any>;
  if(human.helperReady!==true || human.restrained!==false || human.sleeping ||
    (typeof human.restingUntil==='number' && human.restingUntil>now)) throw Error('她正在休息或身体暂时无法移动');
  if(autonomous && (state.life.constraints.paused || pet.config?.autonomousPaused || pet.growth?.stopAt ||
    (state.life.spirit && state.life.spirit.mode!=='awake'))) throw Error('她的自主活动暂时不可用');
}

export function parseSceneMove(text:string):SceneMove|undefined {
  const command=text.replace(/\s+/gu,'').replace(/吧?[。！!]*$/u,'').replace(/^(?:请)?(?:大肥鱼[，,])?(?:你)?(?:自己)?(?:先|现在)?/u,'');
  if(/^(?:\/回桌面|(?:回到?|返回)桌面)$/u.test(command))return {to:'desktop'};
  if(/^(?:\/出稻田|(?:离开|退出|走出)稻田(?:里)?|从稻田(?:里)?出来)$/u.test(command))return {to:'desktop',from:'farm'};
  if(/^(?:\/出工地|(?:离开|退出|走出)(?:搬砖)?工地(?:里)?|从(?:搬砖)?工地(?:里)?出来)$/u.test(command))return {to:'desktop',from:'worksite'};
  if(/^(?:\/进稻田|(?:从工地)?(?:进(?:入|去)?|去)稻田(?:里)?(?:[，,]?(?:我教你种(?:地|米)|在田边等我))?)$/u.test(command))return {to:'farm'};
  if(/^(?:\/进工地|(?:从稻田)?(?:进(?:入|去)?|去)(?:搬砖)?工地(?:里)?)$/u.test(command))return {to:'worksite'};
}

export const sceneLabel:Record<Scene,string>={desktop:'桌面',worksite:'工地',farm:'稻田'};

export function createSceneTravel(deps:{
  snapshot(id:string):Promise<{farmInside:boolean;location:{inside?:boolean;forced?:boolean;requested?:boolean}}>;
  enterFarm(id:string,signal:AbortSignal):Promise<unknown>;
  enterWorksite(id:string,signal:AbortSignal):Promise<unknown>;
  leaveFarm(id:string):Promise<void>;
  leaveWorksite(id:string,ownerRelease:boolean):Promise<unknown>;
  cancelWorksiteEntry(id:string):Promise<unknown>;
}) {
  const moving=new Set<string>();
  return async(id:string,{to,from}:SceneMove,signal:AbortSignal,ownerRelease=false)=>{
    if(signal.aborted)throw Error('移动已取消');
    if(moving.has(id))throw Error('正在切换场景，请等这次移动完成');
    moving.add(id);
    try {
      const {farmInside,location}=await deps.snapshot(id);
      if(signal.aborted)throw Error('移动已取消');
      const current:Scene=location.inside?'worksite':farmInside?'farm':'desktop';
      if(from && current!==from && current!=='desktop')throw Error(`她现在在${sceneLabel[current]}`);
      if(location.requested && !location.inside && to!=='worksite')await deps.cancelWorksiteEntry(id);
      if(current!==to){
        if(current==='farm')await deps.leaveFarm(id);
        if(current==='worksite')await deps.leaveWorksite(id,ownerRelease && location.forced===true);
        if(signal.aborted)throw Error('移动已取消');
        if(to==='farm')await deps.enterFarm(id,signal);
        if(to==='worksite')await deps.enterWorksite(id,signal);
      }
      return {status:'COMPLETED',location:to};
    } finally {moving.delete(id);}
  };
}
