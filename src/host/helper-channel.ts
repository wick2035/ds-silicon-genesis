import type {createFarmScene} from './farm-scene.js';
import type {createRiceCooker} from './rice-cooker.js';
import type {OperatorMode} from '../kernel/operator-presence.js';
import type {OperatorPresenceResult} from './operator-presence.js';
import {randomUUID} from 'node:crypto';
import {HelperObserver, type HelperRestraintEvent} from './helper-observer.js';
import type {CanonicalHumanityAdapter} from './humanity-adapter.js';
import {describeHumanitySnapshot} from './humanity-adapter.js';
import type {TrustedDesktopBridge} from './domain-executors.js';
import type {createDesktopCommandChannel} from './desktop-command-channel.js';

/** This object is supplied only to the generated helper process adapter, not
 * to HTTP handlers. Observations travel on the spawned child's stdout bridge. */
export function createHelperChannel(humanity:CanonicalHumanityAdapter, desktop:TrustedDesktopBridge,
  petIds:readonly string[], observerAuthority:object, sourceCapability:object,
  commands:ReturnType<typeof createDesktopCommandChannel>, observeSpace?:(petId:string,requestId:string,detail:unknown)=>Promise<unknown>, tokens?:(petId:string,requestId:string,detail:unknown)=>Promise<unknown>, disturb?:(petId:string,requestId:string,detail:unknown)=>Promise<unknown>, semantic?:(petId:string,requestId:string,detail:unknown)=>Promise<unknown>, worksite?:(petId:string,action:string,windowEntry?:()=>boolean)=>Promise<unknown>, idle?:{update(seconds:number,observedAt:number):void;clear():void}, wakeWorksite?:(petId:string)=>void, farm?:ReturnType<typeof createFarmScene>,
  cooker?:ReturnType<typeof createRiceCooker>, wakeNeeds?:(petId:string)=>void, presence?:(petId:string,mode?:OperatorMode)=>Promise<OperatorPresenceResult>) {
  const allowed=new Set(petIds), observers=new Map<string,HelperObserver>();
  const epochs=new Map<string,string>();
  const openRequests=new Map<string,{id:string;signal?:AbortSignal;promise:Promise<void>;finish:(error?:Error)=>void}>();
  let epoch='', pending=Promise.resolve(),worksiteConnection=new AbortController();
  const disconnected=(old:string) => {
    worksiteConnection.abort();
    for(const request of openRequests.values())request.finish(Error('桌面角色已断开，请重新启动后再试'));
    idle?.clear();
    for(const id of allowed){commands.cancelPet(id,undefined,false);void farm?.disconnected(id,old).catch(()=>{});}
    for(const observer of observers.values())observer.close(sourceCapability);
    observers.clear();
    epochs.clear();
    // A disconnected process cannot certify that the body is free to move.
    pending=pending.catch(()=>{}).then(async()=>{
      for(const petId of allowed) await humanity.observeRestraint(petId,{requestId:`helper:${old}:${randomUUID()}`,
        helperReady:false,restrained:true,observedAt:Date.now()},observerAuthority);
    });
    return pending;
  };
  async function openWorksite(petId:string,signal?:AbortSignal):Promise<void>{
    if(!epoch||!allowed.has(petId))throw Error('桌面角色尚未连接，请重新启动后再试');
    if(signal?.aborted)throw Error('进工地已取消');
    const existing=openRequests.get(petId);
    if(existing){
      if(!signal)return existing.promise;
      if(existing.signal)throw Error('进工地请求正在处理');
      await existing.promise;
      return openWorksite(petId,signal);
    }
    let finish!:(error?:Error)=>void;
    const abort=()=>finish(Error('进工地已取消'));
    const promise=new Promise<void>((resolve,reject)=>{
      const timer=setTimeout(()=>finish(Error('工地窗口没有响应，请稍后重试')),15000);
      finish=(error)=>{
        clearTimeout(timer);signal?.removeEventListener('abort',abort);openRequests.delete(petId);
        if(error)reject(error);else resolve();
      };
    });
    openRequests.set(petId,{id:randomUUID(),signal,promise,finish});
    signal?.addEventListener('abort',abort,{once:true});
    return promise;
  }
  return {
    async presence(sourceEpoch:string,input:{petId:string;mode?:OperatorMode}) {
      if(!sourceEpoch || sourceEpoch!==epoch || !allowed.has(input?.petId) || !presence ||
        (input.mode!==undefined && input.mode!=='dad' && input.mode!=='gpt'))throw Error('桌宠身份通道不可用');
      return {ok:true,...await presence(input.petId,input.mode)};
    },
    requestWorksiteOpen:(petId:string)=>openWorksite(petId),
    requestWorksiteEntry:(petId:string,signal:AbortSignal)=>openWorksite(petId,signal),
    async worksite(sourceEpoch:string,input:{petId:string;action:string;requestId?:string;after?:number}) {
      if(!sourceEpoch || sourceEpoch!==epoch || !allowed.has(input?.petId) || !worksite || typeof input.action!=='string')throw Error('工地通道不可用');
      if(input.action==='watch'){
        const after=input.after;
        if(typeof after!=='number'||!Number.isSafeInteger(after)||after < -1)throw Error('工地通知版本无效');
        const signal=AbortSignal.any([worksiteConnection.signal,AbortSignal.timeout(20000)]);
        const revision=await commands.waitForWorksiteChange(input.petId,after,signal);
        if(sourceEpoch!==epoch)throw Error('工地通道已断开');
        return {revision};
      }
      if(input.action==='open-ack'){
        const request=openRequests.get(input.petId);
        if(!request || request.id!==input.requestId)return {ok:true};
        const current=()=>sourceEpoch===epoch && openRequests.get(input.petId)===request && !request.signal?.aborted;
        try{
          const result=request.signal ? await worksite(input.petId,'enter-voluntary',current) : {ok:true};
          if(current())request.finish();
          return result;
        }catch(error){
          if(current())request.finish(error instanceof Error?error:Error('工地进场未完成'));
          throw error;
        }
      }
      const result=await worksite(input.petId,input.action);
      const pending=openRequests.get(input.petId);
      return input.action==='snapshot'&&(pending||farm)?{...(result as object),...(pending?{openRequestId:pending.id,enterOnOpen:!!pending.signal}:{}),...(farm?{farmPending:farm.pending(input.petId)}:{})}:result;
    },
    farm(sourceEpoch:string,input:{petId:string;action:string;requestId?:string}) {
      if(!sourceEpoch || sourceEpoch!==epoch || !farm || !allowed.has(input?.petId))throw Error('稻田通道不可用');
      return farm.helper(input.petId,sourceEpoch,input);
    },
    async cooker(sourceEpoch:string,input:{petId:string}&Parameters<ReturnType<typeof createRiceCooker>['helper']>[1]) {
      if(!sourceEpoch || sourceEpoch!==epoch || !cooker || !allowed.has(input?.petId))throw Error('电饭锅通道不可用');
      const state=await cooker.helper(input.petId,input);
      if(input.action==='remind')wakeNeeds?.(input.petId);
      return state;
    },
    opened(next:string) {
      if(!/^[a-f0-9]{32}$/.test(next))throw Error('桌宠通道标识无效');
      if(epoch)void disconnected(epoch).catch(()=>{});
      epoch=next;worksiteConnection=new AbortController();farm?.opened(next);
    },
    closed(old:string) {
      if(old!==epoch)return;
      epoch='';void disconnected(old).catch(()=>{});
    },
    async receipt(sourceEpoch:string, value:Record<string,unknown>) {
      if(sourceEpoch!==epoch || value?.processEpoch!==epoch || typeof value.petId!=='string' || !allowed.has(value.petId))throw Error('桌宠回执通道不匹配');
      return commands.receipt(value);
    },
    /** Only the authenticated helper child transport may call this. HTTP and
     * model output are never accepted as observations. */
    async interaction(sourceEpoch:string, event:{epoch:string;petId:string;eventId:string;kind:'semantic'|'labor-disturb'|'tokens'|'space'|'pet'|'feed'|'collision'|'impact'|'knock'|'utensil'|'sleep'|'wake'|'idle';detail?:unknown}) {
      if(sourceEpoch!==epoch || !event || !allowed.has(event.petId) || epochs.get(event.petId)!==event.epoch || !/^[a-zA-Z0-9-]{8,48}$/.test(event.eventId))throw Error('互动观察来源不可信');
      if(event.kind==='idle'){const d=event.detail as any;if(!idle || !d)throw Error('空闲观察不可用');idle.update(d.seconds,d.observedAt);return {ok:true};}
      if(event.kind==='pet')commands.cancelPet(event.petId,'爸爸摸了我');
      if(event.kind==='wake' && (event.detail as {reason?:string}|null)?.reason==='throw')commands.cancelPet(event.petId,'抛掷打断了睡眠');
      if(['collision','impact','knock','utensil','sleep'].includes(event.kind))commands.cancelPet(event.petId,event.kind==='collision'?'身体发生了实际边界碰撞':event.kind==='impact'?'身体受到晃动':event.kind==='knock'?'爸爸连续敲了我的身体':event.kind==='utensil'?'身体被物体碰到':'进入睡眠');
      const id=`helper:${event.epoch}:${event.eventId}`;
      if(event.kind==='semantic'){if(!semantic)throw Error('互动回应未接入');return semantic(event.petId,id,event.detail);}
      if(event.kind==='labor-disturb'){commands.cancelPet(event.petId);if(!disturb)throw Error('搬砖互动未接入');return {ok:true,labor:await disturb(event.petId,id,event.detail)};}
      if(event.kind==='tokens'){if(!tokens)throw Error('饭钱互动未接入');return tokens(event.petId,id,event.detail);}
      if(event.kind==='space'){if(!observeSpace)throw Error('活动空间观察未接入');return {ok:true,space:await observeSpace(event.petId,id,event.detail)};}
      if(event.kind==='feed'){if((event.detail as any)?.played!==true)throw Error('投喂动作没有完成');return {ok:true,state:await humanity.observeParentFeed(event.petId,id,observerAuthority)};}
      if(event.kind==='pet'){await humanity.act(event.petId,'pet',id);return {ok:true,state:await humanity.snapshot(event.petId)};}
      if(!['collision','impact','knock','utensil','sleep','wake'].includes(event.kind))throw Error('互动类型无效');
      if(event.kind==='collision') {const d=event.detail as any;if(!d||!['left','right','ceiling','floor'].includes(d.edge)||!Number.isFinite(d.speed)||d.speed<200||d.speed>10000)throw Error('碰撞观察无效');}
      if(event.kind==='impact' && (typeof event.detail!=='number'||!Number.isFinite(event.detail)||event.detail<0||event.detail>2))throw Error('晃动观察无效');
      if(event.kind==='knock') {const d=event.detail as any;if(!d||!Number.isInteger(d.count)||d.count<3||d.count>8)throw Error('敲击观察无效');}
      if(event.kind==='utensil') {const d=event.detail as any;if(!d||!['basin','bowl'].includes(d.kind)||!Number.isFinite(d.speed)||d.speed<1||d.speed>2500||!['user-drag','user-throw','unknown'].includes(d.origin))throw Error('物体碰撞观察无效');}
      const committed=await humanity.react(event.petId,event.kind,event.detail,id,observerAuthority);
      // The renderer needs the body at this contact, not the archive of past IPC receipts.
      const {canonicalActions,serviceActions,...body}=committed;
      return {ok:true,state:describeHumanitySnapshot(body)};
    },
    async observe(sourceEpoch:string,event:HelperRestraintEvent | {epoch:string;petId:string;kind:'closed';eventId:string;observedAt:number}) {
      if(sourceEpoch!==epoch || !event || !allowed.has(event.petId))throw Error('桌宠通道不匹配');
      if(event.kind==='closed') {
        if(epochs.get(event.petId)!==event.epoch) return;
        idle?.clear();commands.cancelPet(event.petId,undefined,false);observers.get(event.petId)?.close(sourceCapability);observers.delete(event.petId);epochs.delete(event.petId);
        await humanity.observeRestraint(event.petId,{requestId:`helper:${event.epoch}:${event.eventId}`,helperReady:false,restrained:true,observedAt:event.observedAt},observerAuthority);
        return;
      }
      // Wake a dispatcher holding the per-pet gate before attempting to persist.
      if(event.kind==='grip'){idle?.clear();commands.cancelPet(event.petId,'爸爸按住了我的身体，暂时还不知道是轻点还是拖拽');}
      await pending;
      if(sourceEpoch!==epoch)throw Error('桌宠通道已结束');
      let observer=observers.get(event.petId);
      if(event.kind==='ready' && event.sequence===1){observer?.close(sourceCapability);observer=new HelperObserver(humanity,event.petId,event.epoch,sourceCapability,observerAuthority);observers.set(event.petId,observer);epochs.set(event.petId,event.epoch);}
      if(epochs.get(event.petId)!==event.epoch)throw Error('桌宠窗口观察代次不匹配');
      if(!observer)throw Error('桌宠尚未建立观察通道');
      await observer.observe(event,sourceCapability);
      if(!event.restrained)wakeWorksite?.(event.petId);
    }
  };
}
