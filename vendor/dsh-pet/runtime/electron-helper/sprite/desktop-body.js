// Physical executor for the native desktop sprite. Model output is data only.
'use strict';
(() => {
  const proto=PetSprite.prototype, old={idle:proto.playIdle,switchTo:proto.switchTo,dispose:proto.dispose,whisper:proto.showWhisper};
  const phonePose='待机呼吸休闲';
  const sulkPose='点击回应-傲娇生气', tailSlap='用鲸鱼尾巴拍打地面';
  const affectBlocked=(sprite,w)=>!w||w.paused||w.sleeping||w.activity||w.soft?.current||w.labor?.current?.status==='working'||
    sprite.sleeping||sprite.unconscious||sprite.frozen||sprite.bodyProtected||sprite.phoneUsing||sprite.bodyExecuting||sprite.dragState.active||sprite.playback||
    w.command&&['queued','running'].includes(w.command.status);
  // Spoken words live in the serialized chat. The overhead bubble is thought only.
  proto.showWhisper=function(...args){if(this.renderingInnerThought)return old.whisper.apply(this,args);};
  proto.showInnerThought=function(text){if(Date.now()<(this.careBubbleUntil||0))return;this.renderingInnerThought=true;try{return this.showWhisper(text,undefined,undefined,6500,false);}finally{this.renderingInnerThought=false;}};
  proto.showCareReaction=function(text,duration=12000,anim=false){if(this.dazeBubble)this.cancelBody?.();this.careBubbleUntil=Date.now()+duration;this.renderingInnerThought=true;const play=anim===true&&!this.sleeping&&!this.bodyExecuting&&!this.bodyProtected&&!this.phoneUsing&&!this.dragState?.active&&!this.playback&&this.animations?.events?.whisper?.length>0;try{return this.showWhisper(text,undefined,undefined,duration,play);}finally{this.renderingInnerThought=false;}};
  proto.playIdle=function(...args){if(this.unconscious || this.bodyProtected || this.bodyExecuting || this.phoneUsing || this.lifeScene)return;if(this.playAngerPose()||this.playAffectIdle?.())return;for(const video of [this.videoA,this.videoB])if(video)video.playbackRate=1;return old.idle.apply(this,args);};
  proto.switchTo=function(name,...args){
    if(this.unconscious||this.priorityCare)return;
    const sleepAsset=this.sleeping&&name===this.sleepSet?.[this.sleepPhase];
    if(!sleepAsset&&this.bodyProtected&&name!=='工作状态-垂头叹气冒汗')return;
    if(!sleepAsset&&this.phoneUsing&&!this.bodyProtected&&name!==phonePose)return;
    if(name!==this.activeAngerPose)this.activeAngerPose=null;
    for(const video of [this.videoA,this.videoB])if(video){video.defaultPlaybackRate=this.affectIdleRate||1;video.playbackRate=this.affectIdleRate||1;}
    return old.switchTo.call(this,name,...args);
  };
  proto.requestCare=async function(action){
    const response=await fetch(BASE+'/humanity/care?pet='+encodeURIComponent(this.pet.id),{
      method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({action,requestId:crypto.randomUUID()}),
      signal:AbortSignal.any([this.ac.signal,AbortSignal.timeout(120000)]),
    });
    const result=await response.json();
    if(!response.ok||!result.ok||result.pending)throw Error(result.message||'照料还未确认完成');
    if(result.state){this.humanity=result.state;this.syncPainState(result.state);}
    return result;
  };
  proto.switchAffectPose=function(name,once,pace){this.affectIdleRate=pace;try{return this.switchTo(name,once);}finally{this.affectIdleRate=null;}};
  proto.playAngerPose=function(){
    if(this.lifeScene)return false;
    const a=this.liveAffect,w=this.affectWorld,anger=a?.emotions?.anger;
    if(!(anger>=32)||affectBlocked(this,w)||w.body?.phase!=='well'||this.pending||this.ac?.signal.aborted||this.throwRef!=null||this.moveRef!=null||
      this.posFollow!=null||this.riceDragging||this.riceFlying||this.tokenScene?.dragging||this.workState&&this.workState!=='success'&&this.workState!=='error')return false;
    const strong=anger>=70&&!a.hardRest, now=Date.now();
    if(this.lastAngerPose&&now-this.lastAngerPose.at<(strong?24000:32000))return false;
    const asset=strong&&this.lastAngerPose?.asset!==tailSlap?tailSlap:sulkPose;
    this.lastAngerPose={at:now,asset};this.activeAngerPose=asset;
    this.stopMove();this.switchAffectPose(asset,true,Math.max(.9,a.pace));return true;
  };
  proto.playAffectIdle=function(){
    if(this.lifeScene)return false;
    const a=this.liveAffect,w=this.affectWorld;
    if(!a||affectBlocked(this,w))return false;
    const fatigue=w.actions?.rest?.[0];
    const idle=this.animations?.idle?.[0]||w.actions?.listen?.[0];
    const loopingFatigue=fatigue&&this.anim===fatigue&&this.once;
    if(fatigue&&(a.hardRest||a.idleAction==='rest')){
      if(this.tryLifeDoze?.())return true;
      if(!loopingFatigue){
        this.stopMove();
        this.switchAffectPose(fatigue,false,a.pace);
      }
      return true;
    }
    if(a.key==='calm'){
      if(!loopingFatigue||!idle)return false;
      this.switchAffectPose(idle,true,1);
      return true;
    }
    if(a.key==='anger')return false;
    const asset=w.actions?.[a.idleAction]?.[0];if(!asset)return false;
    const now=Date.now();
    if(this.lastAffectPose && now-this.lastAffectPose<18000){
      this.stopMove();this.switchAffectPose(idle,!!this.hasLifeScenes?.(),a.pace);return true;
    }
    this.lastAffectPose=now;this.stopMove();
    this.switchAffectPose(asset,true,a.pace);return true;
  };
  proto.syncAffectBody=function(world){
    const changed=this.liveAffect?.key!==world.affect?.key||this.liveAffect?.hardRest!==world.affect?.hardRest||this.affectWorld?.sleeping!==world.sleeping;
    this.liveAffect=world.affect;this.affectWorld=world;
    if(this.bodyExecuting&&world.affect?.hardRest&&this.bodyCommandId===world.command?.id&&world.command?.status==='interrupted')this.cancelBody?.();
    const now=Date.now();
    if(this.activeAngerPose){
      // Let the one-shot finish. Recover the idle chain if loading or playback failed.
      if(now-this.lastAngerPose.at<23000)return;
      this.activeAngerPose=null;
      if(!this.pending&&!affectBlocked(this,world))this.playIdle();
      return;
    }
    const loopingIdle=this.once&&(this.animations?.idle?.includes(this.anim)||this.anim===world.actions?.rest?.[0]);
    if((!this.anim||loopingIdle)&&this.playAngerPose())return;
    if(changed||now-(this.lastAffectPose||0)>=18000)this.playAffectIdle();
  };
  proto.syncPhoneBody=function(world){
    if(this.priorityCare)return;
    const on=world.activity?.kind==='phone'&&!world.sleeping&&world.body?.mobility===1&&!this.sleeping&&!this.frozen&&!this.dragState.active;
    if(on&&!this.phoneArt){const img=document.createElement('img');img.className='pet-phone-art';img.alt='大肥鱼坐下来，双手拿着手机认真看';img.src=BASE+'/humanity/phone.png';img.onload=()=>this.painStage?.classList.add('has-phone-art');this.painStage?.append(img);this.phoneArt=img;}
    if(this.phoneUsing===on)return;
    this.phoneUsing=on;this.painStage?.classList.toggle('is-using-phone',on);
    if(on){this.cancelBody?.();this.stopMove();this.switchTo(phonePose,false);this.showInnerThought('这个小问题，我想自己弄明白……');}
    else if(!this.bodyProtected&&!this.sleeping)this.playIdle();
  };
  proto.syncCollapsePose=function(unconscious){
    if(unconscious===!!this.unconscious)return;
    this.unconscious=unconscious;
    this.el.classList.toggle('is-unconscious',unconscious);
    this.syncInputRegions();
    if(!unconscious)return;

    this.setTip(false);
    this.cancelLifeScene?.();
    this.cancelBody?.();
    this.onPointerUp();
    this.stopThrow();
    this.stopMove();
    this.stopPainReaction?.();
    this.sleeping=false;
    this.sleepPhase=null;
    this.sleepSet=null;
    this.restAction=null;
    this.deferredCareSleep=null;
    this.pending=null;
    if(this.playback){
      this.reportPlayback(this.playback,'cancelled','superseded');
      this.playback=null;
    }
    // Take both video layers out of the composition so an old sleep frame cannot flash on rescue.
    for(const video of [this.videoA,this.videoB]){
      video.onended=null;
      video.pause();
      video.classList.remove('is-front');
    }
  };
  proto.pollBody=async function(){
    if(this.bodyPolling||this.ac.signal.aborted)return;this.bodyPolling=true;
    const throwToken=this.throwToken;
    try{
      const res=await fetch(BASE+'/humanity/companion/world?pet='+encodeURIComponent(this.pet.id),{cache:'no-store',signal:AbortSignal.any([this.ac.signal,AbortSignal.timeout(5000)])});
      if(!res.ok)return;
      const data=await res.json(),world=data.world,c=world?.command;
      if(!world)return;
      const unconscious=world.unconscious===true;
      const revived=this.unconscious&&!unconscious;
      this.syncCollapsePose(unconscious);
      if(unconscious){this.affectWorld=world;return;}
      this.syncPhoneBody(world);
      this.syncAffectBody(world);
      if(revived&&!this.pending&&world.confirmedSleep!==true)this.playIdle();
      void this.pollLifeScenes?.();
      const confirmedSleep=world.confirmedSleep;
      if(this.restAction&&c?.id!==this.restAction.id&&typeof confirmedSleep==='boolean'&&!this.sleepReportPending){
        this.restAction=null;
        this.sleeping=false;this.sleepPhase=null;this.sleepSet=null;
        if(!confirmedSleep){
          this.pending=null;
          if(this.humanity)this.syncPainState(this.humanity);
          if(!this.dragState.active)this.playIdle();
        }
      }
      // Rehydrate a committed sleep after a reconnect or interrupted wake.
      if(confirmedSleep===true&&!this.sleeping&&!this.bodyExecuting&&!this.sleepReportPending&&
        !this.lifeScene?.gate.wake&&this.throwRef==null&&this.throwToken===throwToken){
        const set=(this.animations.sleep||[]).find(s=>s?.start?.length&&s?.loop?.length&&s?.end?.length);
        if(set){
          this.sleeping=true;this.sleepSet={start:set.start[0],loop:set.loop[0],end:set.end[0]};
          this.sleepPhase='loop';this.stopMove();this.stopPainReaction?.();this.switchTo(this.sleepSet.loop,false);
        }
      }
      const thought=data.world?.body?.phase!=='well'?data.world?.body?.label:c?.source==='curiosity'?data.world.questions.at(-1)?.text:'';
      if(thought && thought!==this.lastInnerThought){this.lastInnerThought=thought;this.showInnerThought(thought);}
      if(c?.source==='silicon-rest'){
        if(this.bodySeen===c.id+':0')return;
        this.bodySeen=c.id+':0';
        const hasSleepSet=(this.animations.sleep||[]).some(s=>s?.start?.length&&s?.loop?.length&&s?.end?.length);
        if(this.bodyExecuting||this.dragState.active||this.throwRef!=null||this.sleepReportPending||this.frozen||!hasSleepSet||this.sleeping===(c.restKind==='sleep')){
          await window.petBridge.reportActionReceipt({id:c.id,actionId:c.id,restKind:c.restKind,index:0,surface:'desktop',status:'interrupted',played:false});
          return;
        }
        this.restAction={id:c.id,kind:c.restKind};this.postSleepAction(c.restKind);return;
      }
      if(this.bodyExecuting && (!c||c.id!==this.bodyCommandId||!['queued','running'].includes(c.status)))this.cancelBody?.();
      if(!data.ok||!c||c.surface!=='desktop'||!['queued','running'].includes(c.status)||Date.now()>c.expires||this.bodyExecuting||this.bodySeen===c.id+':'+c.index)return;
      this.bodySeen=c.id+':'+c.index;void this.executeBody(c,data.world.actions);
    }catch(e){if(!this.ac.signal.aborted)console.warn('[大肥鱼身体]',e.message);}finally{this.bodyPolling=false;}
  };
  proto.executeBody=async function(c,actions){
    const step=c.steps[c.index];
    const daze=step.action==='daze';
    const idleMotion=c.source==='silicon-walk'&&!daze;
    const setDazeBubble=visible=>{
      if(!daze||!!this.dazeBubble===visible)return;
      this.dazeBubble=visible;
      this.renderBubble();
    };
    // Parent feeding uses the white-rice pose; inventory meals keep their own animation.
    const asset=c.source==='silicon-eat'&&c.itemId==='parent'&&step.action==='eat'?'吃白饭':actions[step.action]?.[0];if(!asset){if(c.source==='silicon-walk')await window.petBridge.reportActionReceipt({id:c.id,actionId:c.actionId,motion:'walk',activity:step.action,index:c.index,surface:'desktop',status:'interrupted'}).catch(()=>{});if(c.source==='silicon-eat')await window.petBridge.reportActionReceipt({id:c.id,actionId:c.actionId,itemId:c.itemId,index:c.index,surface:'desktop',status:'interrupted',reason:'照料动画素材不可用'}).catch(()=>{});return;}
    const post=(status,extra={})=>c.source==='silicon-walk'
      ? window.petBridge.reportActionReceipt({id:c.id,actionId:c.actionId,motion:'walk',activity:step.action,index:c.index,surface:'desktop',status:status==='failed'?'interrupted':status,...extra}).catch(()=>{})
      : c.source==='silicon-eat'
      ? window.petBridge.reportActionReceipt({id:c.id,actionId:c.actionId,itemId:c.itemId,index:c.index,surface:'desktop',status:status==='failed'?'interrupted':status,...extra})
      : fetch(BASE+'/humanity/companion/world?pet='+encodeURIComponent(this.pet.id),{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({action:'receipt',id:c.id,index:c.index,surface:'desktop',status,...extra}),signal:AbortSignal.any([this.ac.signal,AbortSignal.timeout(5000)])}).catch(()=>{});
    if(idleMotion && !await window.petBridge.canStartIdleMotion().catch(()=>false)){await post('interrupted');return;}
    if(daze && (this.todoOpen || this.lifeScene || this.throwRef!=null || Date.now()<(this.careBubbleUntil||0) ||
      this.workOn && ['success','error'].includes(this.workState))){await post('interrupted');return;}
    const priorityCare=c.priorityCare===true;
    const gentleCare=priorityCare||c.source==='silicon-eat'&&['eat','drink','pet','soothe','accompany'].includes(step.action);
    if(!priorityCare&&(this.sleeping||this.frozen||(this.bodyProtected&&!gentleCare)||this.phoneUsing||this.dragState.active)){await post('interrupted',{reason:'睡眠、恢复、学习或爸爸正在互动'});return;}
    this.bodyExecuting=true;this.bodyCommandId=c.id;this.careVisual=gentleCare;
    this.priorityCare=priorityCare;
    if(priorityCare){
      this.stopThrow();this.stopDragFollow();
      this.phoneUsing=false;this.painStage?.classList.remove('is-using-phone');
    }
    if(gentleCare){
      this.bodyProtected=false;
      this.painStage?.classList.remove('is-crying');
      this.painStage?.classList.add('is-playing-care');
      this.riceProp?.classList.add('is-playing-care');
      this.paintSoft?.();
    }
    this.stopMove();
    if(step.action==='beg')this.showRiceProp?.('bowl');
    const from={...this.pos};let cancelled=false,played=false,videoEnded=false,terminal,video,frame,timer,inputTimer,inputCheck=false,inputActive=true;
    let dazeStarted;
    const markEnded=()=>{videoEnded=true;};
    const deliver=async(status,extra={})=>{terminal={status,extra};for(let attempt=0;attempt<3;attempt++){try{await post(status,extra);return;}catch(error){if(attempt===2){console.warn('[进食回执]',error.message);return;}await new Promise(resolve=>setTimeout(resolve,250*(attempt+1)));}}};
    const abortPlayback=()=>{cancelled=true;setDazeBubble(false);this.stopMove();failPlayback?.(Error('爸爸的互动或新动作打断了这次尝试'));};
    let failPlayback;
    try{
      const done=new Promise((resolve,reject)=>{
        failPlayback=reject;
        this.cancelBody=priorityCare?null:abortPlayback;
        this.ac.signal.addEventListener('abort',abortPlayback,{once:true});
        // System input anywhere on the computer ends autonomous play, including
        // typing in another window. Check throughout the action, not just before it.
        if(idleMotion)inputTimer=setInterval(async()=>{
          if(inputCheck||cancelled)return;inputCheck=true;
          try{if(!await window.petBridge.canStartIdleMotion().catch(()=>false)&&inputActive)this.cancelBody?.();}
          finally{inputCheck=false;}
        },500);
        timer=setTimeout(()=>reject(Error('动作素材播放超时')),22000);
        const careVideo=priorityCare&&(this.front===0?this.videoB:this.videoA);
        if(priorityCare)old.switchTo.call(this,asset,true);
        else this.switchTo(asset,true);
        const watch=()=>{
          if(this.ac.signal.aborted||!priorityCare&&(this.sleeping||this.bodyProtected||this.dragState.active||this.frozen)){abortPlayback();return;}
          const front=this.front===0?this.videoA:this.videoB;
          if(this.anim===asset && !this.pending && (!priorityCare||front===careVideo) && front.readyState>=2 && (!front.paused||priorityCare&&front.ended)){
            if(!played){
              setDazeBubble(true);
              if(daze&&this.bubbleSlot!=='daze'){abortPlayback();return;}
              played=true;video=front;front.playbackRate=priorityCare?1:Math.max(.55,Math.min(1.12,c.affect?.pace||1));const started=post('playing');
              if(daze)dazeStarted=started;else void started.catch(()=>{});
              if(['walk','run','approach'].includes(step.action)){
                const screen=S.screenOfBox(this.throwSpaceOf(),this.pos.x,this.pos.y),area=AREAS[screen]||AREAS[0];
                let x=step.target==='left'?area.x+area.width*.22:step.target==='right'||step.target==='edge'?area.x+area.width*.78:area.x+area.width*.5;
                if(Math.abs(x-this.pos.x-this.halfW)<8)x=area.x+area.width*((x-area.x)/area.width<.5?.65:.35);
                this.facing=x<this.pos.x+this.halfW?'left':'right';
                this.moveToCenter(x/VIEW.w,(this.pos.y+this.halfH)/VIEW.h,'line',Math.min(6500,Math.max(1600,front.duration*600))/front.playbackRate);
              }
              if(front.ended)markEnded();
              else front.addEventListener('ended',markEnded,{once:true});
            }
          }
          if(daze&&played&&this.bubbleSlot!=='daze'){abortPlayback();return;}
          if(videoEnded && (!['walk','run','approach'].includes(step.action) || this.posFollow===null)){resolve();return;}
          if(played && (front!==video || this.anim!==asset)){reject(Error('动作被其他互动打断'));return;}
          frame=requestAnimationFrame(watch);
        };frame=requestAnimationFrame(watch);
      });
      await done;
      setDazeBubble(false);
      if(dazeStarted)await dazeStarted;
      await deliver('completed',{played,distance:Math.hypot(this.pos.x-from.x,this.pos.y-from.y),...(daze?{dazeVisible:true}:{})});
    }catch(e){setDazeBubble(false);if(!terminal)await deliver(cancelled?'interrupted':'failed',{reason:e.message});}
    finally{
      setDazeBubble(false);
      inputActive=false;clearTimeout(timer);clearInterval(inputTimer);cancelAnimationFrame(frame);
      this.ac.signal.removeEventListener('abort',abortPlayback);
      if(video){video.playbackRate=1;video.removeEventListener?.('ended',markEnded);}
      this.bodyExecuting=false;this.cancelBody=null;this.careVisual=false;this.priorityCare=false;
      if(gentleCare){this.painStage?.classList.remove('is-playing-care');this.riceProp?.classList.remove('is-playing-care');}
      if(!this.ac.signal.aborted){
        if(priorityCare&&this.affectWorld)this.syncPhoneBody(this.affectWorld);
        if(gentleCare&&this.humanity)this.syncPainState(this.humanity);
        this.paintSoft?.();
        const sleepAsset=priorityCare&&this.sleepSet?.[this.sleepPhase];
        if(sleepAsset&&this.sleeping)this.switchTo(sleepAsset,this.sleepPhase!=='loop');
        else if(!this.bodyProtected&&!this.sleeping)this.playIdle();
        if(this.deferredCareSleep){const state=this.deferredCareSleep;this.deferredCareSleep=null;this.setSleep(state);}
      }
    }
  };
  proto.dispose=function(...args){this.cancelBody?.();return old.dispose.apply(this,args);};
})();
