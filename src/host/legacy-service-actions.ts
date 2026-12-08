import {operatorFields,operatorMode} from '../kernel/operator-presence.js';
import {stillCurious,type Curiosity,type CuriosityPlanner} from './care-curiosity.js';
import {availableRice} from './rice-inventory.js';
import {createHash} from 'node:crypto';
import {actHumanity} from '../../vendor/dsh-pet/src/host/humanity.mjs';
import {PET_COOLDOWN_MESSAGE,PET_EXPIRED_MESSAGE,PET_REQUEST_MAX_AGE_MS,petIsOnCooldown} from './manual-service-validation.js';
import type {CanonicalEnvelope} from '../storage/postgres.js';
import type {PetGate,UnitOfWork,OutboxDispatcher} from '../storage/uow.js';
import type {ActionCoordinator} from './action-coordinator.js';
import {healthActionBlock,isUnconscious} from './body-health.js';

/** Manual requests are persisted before dispatch; a repeat key never replays a
 * dispatched or unknown operation. Actual success requires a trusted receipt. */
export function createLegacyServiceActions(store:{loadEnvelope(id:string):Promise<CanonicalEnvelope|null>},gate:PetGate,uow:UnitOfWork,actions:ActionCoordinator,dispatcher:OutboxDispatcher,planCuriosity?:CuriosityPlanner,yieldToCare?:(petId:string)=>boolean) {
  const planning=new Map<string,Promise<Curiosity|null>>();
  return async(petId:string,input:Record<string,unknown>,origin:'user'|'autonomous'='user',requestSourceId?:string)=>{
    const key=input.key,command=input.command;
    if(typeof key!=='string'||!/^[a-zA-Z0-9:-]{8,100}$/.test(key)||typeof command!=='string'||command.length>160)throw Error('服务请求无效');
    const hash=createHash('sha256').update(petId+'\0'+key).digest('hex'),id='legacy-service:'+hash;
    const phone=/^\/手机\s+([^\r\n]+)$/u.exec(command.trim());
    const careCommands:Record<string,string>={'/喂':'care.feed','/喝水':'care.water','/摸摸':'care.pet','/玩':'care.play','/安慰':'care.soothe','/陪伴':'care.accompany'};
    const curiosity=command==='/好奇';
    if(curiosity && (origin!=='user'||input.wishId!==undefined||input.ability!==undefined))throw Error('好奇探索请求无效');
    const kind=curiosity?'learning.observe':command.trim()==='/甜食'?'service.sweet':['/休息','/打盹'].includes(command.trim())?'body.sleep':command.trim()==='/醒来'?'body.wake':careCommands[command.trim()]??(/^\/冰箱\s+(?:我要|给我|买|取)?(?:一碗)?(?:大白饭|白饭|白米饭|米饭)[。！!]?$/u.test(command.trim().replace(/\s+/g,' '))?'service.buy-rice':/^\/吃(?:\s+(?:大白饭|白饭|白米饭|米饭))?$/u.test(command.trim())?'service.eat-rice':phone?(input.ability==='image'?'image.observe':'learning.observe'):null);
    if(!kind)throw Error('没有这个生活服务');
    const manualCare=kind.startsWith('care.');
    if(manualCare&&origin!=='user')throw Error('照料须由用户手动发起');
    return gate.run(petId,async()=>{
      let state=await store.loadEnvelope(petId);if(!state||gate.signal.aborted)throw Error('生命状态不可用');
      const blocked=healthActionBlock(state.humanity,kind,kind==='learning.observe'||kind==='image.observe');
      if(blocked)throw Error(blocked);
      const wish=typeof input.wishId==='string'?(state.legacy as any).wishes?.find((w:any)=>w.id===input.wishId):undefined;
      let action=state.life.actions.find(a=>a.id===id);
      let topic:Curiosity|null=null;
      if(curiosity && !action){
        if(!planCuriosity)throw Error('探索提问尚未接入');
        const ready=actHumanity(state.humanity,'explore',Date.now());
        if(!ready.ok)throw Error(ready.reason==='cooldown'?'刚探索过，过一会儿再来看看吧':ready.message||'暂时不能探索');
        const snapshot=state;
        const generate=()=>{
          let task=planning.get(id);
          if(!task){task=planCuriosity(snapshot,gate.signal).finally(()=>planning.delete(id));planning.set(id,task);}
          return task;
        };
        topic=await (gate.waitOutside?gate.waitOutside(generate):generate());
        state=await store.loadEnvelope(petId);
        if(!state||gate.signal.aborted)throw Error('生命状态不可用');
        if(isUnconscious(state.humanity))throw Error('大肥鱼昏迷了，请先在照料页抢救');
        action=state.life.actions.find(a=>a.id===id);
        if(!action && (!topic||!stillCurious(state.life,topic)))return {key,command,ok:true,status:'idle',message:'最近还没有新的问题想查。'};
      }
      if(action && (action.actionType!==kind || (action.parameters as any).legacyCommand!==command || (action.parameters as any).wishId!==input.wishId))throw Error('服务请求编号冲突');
      if(kind==='care.pet' && !action){
        const now=Date.now();
        if(state.life.actions.some(a=>a.actionType==='care.pet' && (a.status==='DISPATCHED' ||
          (a.status==='PROPOSED'||a.status==='PENDING') && Date.parse(a.createdAt)>now-PET_REQUEST_MAX_AGE_MS)))
          throw Error('正在处理上一次摸摸，请稍等');
        if(petIsOnCooldown(state.humanity,now))throw Error(PET_COOLDOWN_MESSAGE);
      }
      if(kind==='care.feed' && (!action || action.status==='PROPOSED')) {
        const result=actHumanity(state.humanity,'feed',Date.now(),{manualCare:'request'});
        if(!result.ok)throw Error(result.message||'当前不能照料');
      }
      if(!action){
        if(input.wishId!==undefined && (!wish || wish.status!=='pending' || wish.topic!==phone?.[1].trim() || wish.ability!==input.ability || !['search','fetch','bili','image'].includes(wish.ability)))throw Error('念想或能力已变化');
        const item=kind==='service.eat-rice'?availableRice(state)[0]:null;
        if(kind==='service.eat-rice'&&!item)throw Error('现在没有可吃的熟饭，可以等电饭锅煮好或从冰箱买一碗');
        const fetchUrl=wish?.ability==='fetch'?phone?.[1].match(/https?:\/\/[^\s]+/i)?.[0]:undefined;
        if(wish?.ability==='fetch'&&!fetchUrl)throw Error('网页念想需要有效的公开网址');
        const attachment=kind==='image.observe'?[...state.life.events].reverse().find(e=>e.type==='attachment.shared'&&!Object.hasOwn(state!.life.invalidSources,e.eventId)&&(state!.legacy as any).attachments?.[(e.payload as any)?.attachmentId]):undefined;
        if(kind==='image.observe'&&!attachment)throw Error('还没有可观察的已分享图片');
        const now=new Date().toISOString(),parameters={legacyCommand:command,...(command.trim()==='/打盹'?{mode:'nap'}:{}),...(item?{itemId:item.id}:{}),...(topic?{kind:'search',query:topic.query,careAction:'explore'}:{}),...(phone?{kind:wish?.ability||'search',query:phone[1].trim(),...(input.careAction==='explore'?{careAction:'explore'}:{}),...(fetchUrl?{url:fetchUrl}:{}),...(typeof input.wishId==='string'?{wishId:input.wishId}:{}),...(attachment?{attachmentId:(attachment.payload as any).attachmentId,attachmentSourceId:attachment.eventId}:{})}:{})};
        state=await uow.apply(petId,state.version,draft=>{const sourceId='manual-service:'+hash;
          if(origin==='user') {
            const legacy=draft.legacy as Record<string,any>;
            const source=requestSourceId?draft.life.events.find(e=>e.eventId===requestSourceId&&e.type==='conversation.user'&&e.actorId==='dad'):undefined;
            if(requestSourceId&&(!source||Object.hasOwn(draft.life.invalidSources,requestSourceId)))throw Error('聊天服务请求来源无效');
            const mode=source?(source.roleplayActor==='gpt'?'gpt':'dad'):operatorMode(draft);
            (legacy.manualServiceRequests ||= {})[id]={kind,sourceId};
            draft.life.events.push({eventId:sourceId,petId,type:'service.requested',source:'user',actorId:'dad',...operatorFields(mode),
              ...(source?{causationId:source.eventId}:{}),occurredAt:now,receivedAt:now,evidenceLevel:'observed',
              payload:{actionId:id,kind,...(topic?{sourceIds:[topic.sourceId]}:{})}});
          }
          draft.life.actions.push({id,petId,actionType:kind,parameters,priority:manualCare?100:60,interruptPolicy:manualCare?'noninterruptible':'safe-point',requiredCapabilities:[kind],expectedStateVersion:draft.version,sourceIds:origin==='user'?(topic?[sourceId,topic.sourceId]:[sourceId]):[],status:'PROPOSED',createdAt:now,updatedAt:now});
          return actions.queueDraft(draft,id);});
        action=state.life.actions.find(a=>a.id===id);
      }
      if(!action)throw Error('服务状态不可用');
      if(action.status==='PENDING'||action.status==='PROPOSED'){
        if(action.status==='PROPOSED')await actions.queue(petId,id,state.version);
        await dispatcher.dispatch(id,undefined,manualCare?yieldToCare:undefined);
        state=await store.loadEnvelope(petId);
        action=state?.life.actions.find(a=>a.id===id);
      }
      const status=action?.status,reason=state?.life.receipts.find(r=>r.actionId===id)?.details?.reason;
      const careReason=kind.startsWith('care.')&&typeof reason==='string'&&['睡眠、恢复、学习或爸爸正在互动','爸爸的互动或新动作打断了这次尝试','动作被其他互动打断','动作素材播放超时','照料动画素材不可用',PET_EXPIRED_MESSAGE,PET_COOLDOWN_MESSAGE].includes(reason)?reason:undefined;
      const topicLabel=curiosity && action?.parameters.query ? '「'+action.parameters.query+'」' : '';
      return {key,command,actionId:id,ok:status==='COMPLETED'||status==='PENDING'||status==='DISPATCHED',status:status==='COMPLETED'?'done':status==='PENDING'||status==='DISPATCHED'?'pending':String(status||'unknown').toLowerCase(),message:topicLabel+(status==='COMPLETED'?(kind==='service.buy-rice'?'已得到一碗饭':kind==='service.eat-rice'?'已确认吃完':kind.startsWith('care.')?'照料已完成':kind==='body.sleep'?'已经休息':kind==='body.wake'?'已经醒来':kind==='service.sweet'?'吃了一点甜食，精神缓过来一些':'已读取真实资料，来源可在记忆中查看'):status==='PENDING'||status==='DISPATCHED'?'行动正在等待桌宠完成':status==='UNKNOWN'?'结果待确认，不能重复执行':careReason||'行动未完成')};
    });
  };
}
