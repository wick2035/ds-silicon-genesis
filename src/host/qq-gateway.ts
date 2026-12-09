import {correctionFollowup,denial} from './dialogue-evidence.js';
import { readFile } from 'node:fs/promises';
import { writeFileSync, renameSync } from 'node:fs';
import { QQPetBridge } from '../../vendor/pet-plugins/behavior/qq-bridge.mjs';
import { CanonicalQQ, createQQExecutor, QQPlatformRejection, QQ_REPLY_MAX_LENGTH, QQ_REPLY_WINDOW_MS, type QQIncoming, type QQSendInput } from './qq-canonical.js';
import {qqMentionContent} from './qq-mentions.js';
import type { OutboxIntent, ExecutionReceipt } from '../storage/uow.js';
import {GROUP_SLEEP_REPLY,type QQTurnResult} from './qq-sleep.js';
import {GroupRoutingError} from './group-addressing.js';
import {platformNickname} from './group-people.js';

interface QQConfig { enabled:boolean; appId:string; appSecret:string; petId?:string; sandbox?:boolean; ownerOpenid?:string; groupOpenid?:string; groupOwnerOpenid?:string; groupEnabled?:boolean; groupMode?:'owner'|'mentions'|'all'; pairingCode?:string; pairingExpiresAt?:number; groupPairingCode?:string; groupPairingExpiresAt?:number }
export async function readQQConfig(path:string):Promise<QQConfig> {
  const config=JSON.parse((await readFile(path,'utf8')).replace(/^\uFEFF/,'')) as QQConfig;
  if(!config || config.enabled!==true || !config.appId || !config.appSecret) throw new Error('QQ 配置未启用或凭据缺失');
  return config;
}
export interface QQGatewayOptions {
  config:QQConfig; canonical:CanonicalQQ; ingressAuthority:object; signal:AbortSignal;
  /** Uses the same authenticated conversation/model boundary as desktop. */
  onTurn(input:{petId:string;scene:'c2c'|'group';messages:Array<{text:string;isOwner:boolean;eventId:string}>;
    selectReplyTo?:(eventId:string,directed?:boolean)=>void;sleepCatchupId?:string},signal:AbortSignal):Promise<QQTurnResult>;
  /** Dispatches an already persisted outbox row, never directly sends. */
  dispatch(actionId:string):Promise<ExecutionReceipt|void>;
  onStatus?:(state:string)=>void;
  diagnosticPath?:string;
}

/** Private transport metadata only: never persist content, codes or OpenIDs. */
function diagnostics(path?:string) {
  const latest:Record<string,unknown>={startedAt:new Date().toISOString()};
  return (stage:string,details:Record<string,unknown>)=>{
    if(!path)return;
    latest[stage]={at:new Date().toISOString(),...details};
    latest.recentStages=[...(Array.isArray(latest.recentStages)?latest.recentStages:[]),{stage,...latest[stage] as object}].slice(-120);
    if(stage==='inbound')latest.recentInbound=[...(Array.isArray(latest.recentInbound)?latest.recentInbound:[]),latest[stage]].slice(-12);
    try {writeFileSync(path+'.tmp',JSON.stringify(latest,null,2)+'\n',{mode:0o600});renameSync(path+'.tmp',path);}catch{}
  };
}
type Item={text:string;isOwner:boolean;eventId:string;messageId:string;receivedAt:number;priority?:boolean;actor?:string;reference?:string;sleepCatchupId?:string;deliveryAnchor?:{eventId:string;messageId:string}};
type GroupReply={anchor:Item;text:string;epoch:number;mentionActorId?:string;mergeable?:boolean};
const GROUP_COOLDOWN_MS=10_000, GROUP_BATCH_PAUSE_MS=1_000, GROUP_BATCH_MAX_MS=3_000;
const qqId=(value:unknown):value is string=>typeof value==='string'&&value.length>0&&value.length<=200&&!/[\s<>\x00-\x1f]/u.test(value);
/** Reuses only original QQ gateway handshake, heartbeat and reconnection. All
 * application input, pairing and outbound delivery are overridden below. */
export class CanonicalQQGateway extends QQPetBridge {
  readonly #options:QQGatewayOptions;
  readonly #diagnostic:ReturnType<typeof diagnostics>;
  #items:Item[]=[];
  #timer?:ReturnType<typeof setTimeout>;
  #batchStarted=0;
  #batchUpdated=0;
  #lastGroupReply=0;
  #lastGroupTurnMs=0;
  #groupPending=false;
  #groupReplies:GroupReply[]=[];
  #replyTimer?:ReturnType<typeof setTimeout>;
  #sendingGroup=false;
  #catchupItems:Item[]=[];
  #claimingSleep=false;
  #groupBlocked=false;
  #groupEpoch=0;
  #groupAbort=new AbortController();
  #ingress={group:Promise.resolve(),c2c:Promise.resolve()};
  #privateSerial:Promise<void>=Promise.resolve();
  #closed=false;
  #abort=()=>{this.stop();};
  readonly executor:(petId:string,intent:OutboxIntent,signal:AbortSignal)=>Promise<ExecutionReceipt>;
  constructor(options:QQGatewayOptions) {
    const diagnostic=diagnostics(options.diagnosticPath);
    super(options.config,{status:(status:any)=>{
      diagnostic('connection',{state:status.state,reason:status.reason,lastGroupEventType:status.groups?.lastEventType,lastGroupEventAt:status.groups?.lastEventAt});
      try{options.onStatus?.(status.state);}catch{}
    },canSpeak:()=>true});
    this.#options=options;
    this.#diagnostic=diagnostic;
    this.executor=createQQExecutor({send:(input,signal)=>this.sendMessage(input,signal)});
    if(options.signal.aborted) this.#closed=true; else options.signal.addEventListener('abort',this.#abort,{once:true});
  }
  async start():Promise<void> { if(this.#closed || this.#options.signal.aborted) throw new Error('QQ 通道不可用'); await super.start(); }
  setGroupBlocked(blocked:boolean):void {
    if(this.#groupBlocked===blocked)return;
    this.#groupBlocked=blocked;this.#groupEpoch++;
    this.#groupAbort.abort();this.#groupAbort=new AbortController();
    if(blocked){if(this.#timer)clearTimeout(this.#timer);if(this.#replyTimer)clearTimeout(this.#replyTimer);this.#replyTimer=undefined;this.#timer=undefined;this.#items=[];this.#catchupItems=[];this.#groupReplies=[];this.#batchStarted=0;this.#batchUpdated=0;this.#lastGroupTurnMs=0;}
  }
  /** Called by committed wake observations; the canonical claim survives restarts. */
  async resumeSleepInbox():Promise<void>{
    if(this.#claimingSleep||this.#closed||this.#groupBlocked||this.#options.signal.aborted)return;
    this.#claimingSleep=true;const epoch=this.#groupEpoch;
    try{
      const claim=await this.#options.canonical.claimSleepInbox(this.#options.config.petId||'main',this.#options.ingressAuthority);
      if(!claim||this.#closed||this.#groupBlocked||epoch!==this.#groupEpoch)return;
      const ids=new Set(claim.messages.map(m=>m.eventId));
      this.#items=this.#items.filter(m=>!ids.has(m.eventId));
      if(!this.#items.length)this.#batchStarted=this.#batchUpdated=0;
      this.#catchupItems.push(...claim.messages.map(m=>({...m,isOwner:false,receivedAt:Date.now(),sleepCatchupId:claim.id,deliveryAnchor:claim.anchor})));
      this.scheduleGroup();
    }finally{this.#claimingSleep=false;}
  }
  /** No legacy api() send is allowed; gateway uses only GET /gateway. */
  async api(route:string, body?:unknown):Promise<any> {
    if(route!=='/gateway' || body!==undefined) throw new Error('QQ 直接发送被禁用');
    return this.request(route,undefined,this.#options.signal);
  }
  private async request(route:string,body:Record<string,unknown>|undefined,signal:AbortSignal):Promise<any> {
    if(this.#closed || signal.aborted) throw new Error('QQ 已停止');
    const access=await this.token();
    const response=await this.fetch(this.base+route,{method:body?'POST':'GET',headers:{Authorization:'QQBot '+access,'X-Union-Appid':this.#options.config.appId,'Content-Type':'application/json'},...(body?{body:JSON.stringify(body)}:{}),signal:AbortSignal.any([signal,this.abort.signal,AbortSignal.timeout(15000)])});
    if(!response.ok) { if(response.status===401)this.expiresAt=0;if(response.status>=400&&response.status<500&&response.status!==408)throw new QQPlatformRejection('QQ 平台拒绝消息');throw new Error('QQ 平台请求失败'); }
    return response.json();
  }
  private async sendMessage(input:QQSendInput,signal:AbortSignal):Promise<{messageId:string}> {
    if(input.scene==='group'){
      const epoch=this.#groupEpoch;
      if(this.#groupBlocked || await this.#options.canonical.groupBlocked?.(this.#options.config.petId||'main') || epoch!==this.#groupEpoch)throw Error('爸爸已禁止群聊');
      signal=AbortSignal.any([signal,this.#groupAbort.signal]);
    }
    const memberOpenid=input.mention?await this.#options.canonical.mentionForSend(this.#options.config.petId||'main',input):undefined;
    const content=qqMentionContent(input.content,memberOpenid);
    const route=(input.scene==='group'?'/v2/groups/':'/v2/users/')+encodeURIComponent(input.destination)+'/messages';
    const result=await this.request(route,{content,msg_type:0,...(input.replyTo?{msg_id:input.replyTo,msg_seq:input.replySeq??1}:{})},signal);
    if(typeof result?.id!=='string'||!result.id) throw new Error('QQ 未返回消息回执');
    return {messageId:result.id};
  }
  receive(message:any,scene:'c2c'|'group'='c2c',eventType=''):Promise<void> {
    const gatewayAt=Date.now();
    const receive=()=>this.accept(message,scene,eventType,gatewayAt);
    const next=this.#ingress[scene].then(receive,receive);
    this.#ingress[scene]=next.catch(()=>{});
    return next;
  }
  private async accept(message:any,scene:'c2c'|'group',eventType:string,gatewayAt:number):Promise<void> {
    if(this.#closed || this.#options.signal.aborted) return;
    const epoch=this.#groupEpoch;
    if(scene==='group'&&(this.#groupBlocked || await this.#options.canonical.groupBlocked?.(this.#options.config.petId||'main') || epoch!==this.#groupEpoch))return;
    this.#diagnostic('inbound',{scene,eventType});
    const actor=scene==='group'?message?.author?.member_openid:message?.author?.user_openid;
    if(typeof actor!=='string'||typeof message?.id!=='string'||typeof message?.content!=='string'||message.author?.bot===true || (scene==='group'&&this.botId===actor)) {this.#diagnostic('inbound',{scene,eventType,result:'invalid-or-self-message'});return;}
    const age=Date.now()-Date.parse(message.timestamp); if(!Number.isFinite(age)||age < -60000){this.#diagnostic('inbound',{scene,eventType,result:'invalid-or-stale-timestamp'});return;}
    const text:string=message.content.trim().replace(/<qqbot-at-user\s+id=(["'])([^"'<>\s]+)\1\s*\/>/giu,(_tag:string,_quote:string,id:string)=>`<@!${id}>`);
    const platformAt=eventType==='GROUP_AT_MESSAGE_CREATE';
    let mentionsPet=false,mentionOpenids:string[]=[],referencedOpenids:string[]=[];
    if(scene==='group') {
      const isPet=(id:string)=>id===this.botId||id===this.#options.config.appId;
      const inline=[...text.matchAll(/<@!?([^>\s]+)>/gu)];
      const leading=[...(text.match(/^(?:<@!?[^>\s]+>\s*)+/u)?.[0]??'').matchAll(/<@!?([^>\s]+)>/gu)].map(m=>m[1]);
      const metadata=(message.mentions as unknown[]|undefined);
      const known=(Array.isArray(metadata)?metadata.slice(0,16):[]).map((value):unknown=>{
        const m=value as Record<string,unknown>|null;
        return m?.member_openid??m?.user_openid??m?.id;
      }).filter(qqId);
      // The gateway event says the bot was mentioned somewhere. When markup
      // survives, a mention inside the sentence can simply be its subject.
      mentionsPet=inline.length===0?(platformAt||known.some(isPet)):
        leading.some(isPet)||platformAt&&leading.length>0&&!inline.some(m=>isPet(m[1]));
      mentionOpenids=[...new Set((inline.length?leading:known).filter(qqId).filter(id=>!isPet(id)))].slice(0,16);
      referencedOpenids=[...new Set(inline.map(m=>m[1]).filter(qqId).filter(id=>!isPet(id)&&!mentionOpenids.includes(id)))].slice(0,16);
    }
    const reference=message.message_reference?.message_id;
    const input:QQIncoming={messageId:message.id,scene,actorOpenid:actor,text,occurredAt:message.timestamp,gatewayAt:new Date(gatewayAt).toISOString(),...(scene==='group'?{
      groupOpenid:message.group_openid,mentioned:platformAt,mentionsPet,mentionOpenids,referencedOpenids,...(qqId(reference)?{replyToMessageId:reference}:{}),
      nickname:platformNickname(message.author)
    }:{})};
    this.#diagnostic('inbound',{scene,eventType,characters:text.length,
      hasBindingWord:text.includes('绑定群'),commandOffset:text.indexOf('/绑定群'),
      startsWithAt:text.startsWith('@'),startsWithStructuredMention:text.startsWith('<@'),
      firstCodePoint:text.codePointAt(0),
      containsConfiguredGroupCode:scene==='group'&&!!this.#options.config.groupPairingCode&&text.includes(this.#options.config.groupPairingCode),
      whitespaceAfterCommand:text.includes('/绑定群')?text.codePointAt(text.indexOf('/绑定群')+4):undefined});
    const petId=this.#options.config.petId||'main';
    // Group mention IDs can differ from READY.user.id and AppID. A pairing
    // command is authorized by its one-time code, not by the mentioned ID.
    // Keep the original text for ordinary conversation and normalize pairing only.
    const withoutMentions=scene==='group'?text.replace(/^(?:<@!?[^>\s]+>\s*)+/u,''):text;
    const plainMentionCommand=scene==='group'?/^@[^\r\n]*?\s+(\/绑定群 \S+)\s*$/u.exec(withoutMentions)?.[1]:undefined;
    const pairingText=scene==='group'?(plainMentionCommand??(withoutMentions.startsWith('/绑定群 ')?withoutMentions:text)):text;
    const paired=age>QQ_REPLY_WINDOW_MS?{paired:false,eventId:undefined}:await this.#options.canonical.pair(petId,{...input,text:pairingText},this.#options.ingressAuthority);
    if(/^\/绑定(?:群)?\s/u.test(pairingText))this.#diagnostic('pairing',{scene,paired:paired.paired});
    if(paired.paired && paired.eventId) { await this.respond(scene,[{text:'',isOwner:true,eventId:paired.eventId,messageId:message.id,receivedAt:Date.now()}],scene==='group'?'群绑定好啦。':'绑定好啦。'); return; }
    if(scene==='group')input.text=text.replace(/<@!?([^>\s]+)>/gu,(_tag,id,offset)=>
      offset===0&&[this.botId,this.#options.config.appId].includes(id)?'':[this.botId,this.#options.config.appId].includes(id)?'@大肥鱼':'@群友').trim();
    if(!input.text)return;
    if(age>QQ_REPLY_WINDOW_MS&&/^\/绑定(?:群)?\s/u.test(pairingText))return;
    const result=await this.#options.canonical.receive(petId,input,this.#options.ingressAuthority);
    if(!result.accepted||!result.eventId||this.#closed) return;
    if(age>QQ_REPLY_WINDOW_MS){this.#diagnostic('listened',{scene,eventId:result.eventId,reason:'past-reply-window'});return;}
    const item:Item={actor,reference:input.replyToMessageId,priority:mentionsPet||!!input.replyToMessageId||correctionFollowup(input.text),text:input.text,isOwner:result.isOwner,eventId:result.eventId,messageId:input.messageId,receivedAt:Date.parse(input.occurredAt)};
    this.#diagnostic('queued',{eventId:item.eventId,scene,gatewayAt,platformAt:item.receivedAt});
    if(scene==='c2c') { this.enqueuePrivateTurn(item); return; }
    if(this.#groupBlocked||epoch!==this.#groupEpoch)return;
    this.#batchUpdated=Date.now();
    if(!this.#items.length)this.#batchStarted=this.#batchUpdated;
    if(denial.test(item.text))this.#groupReplies=this.#groupReplies.filter(r=>!this.clarifies(item,r.anchor));
    this.#items.push(item);
    while(this.#items.length>24 || (this.#items.length>1 && this.#items.reduce((n,x)=>n+x.text.length,0)>6000)) {const oldest=this.#items.findIndex(x=>!x.priority);this.#items.splice(Math.max(0,oldest),1);}
    this.scheduleGroup();
  }
  private scheduleGroup():void {
    if(this.#timer)clearTimeout(this.#timer);
    this.#timer=undefined;
    if(this.#closed || this.#groupBlocked || this.#groupPending || this.#groupReplies.length>=2 || (!this.#items.length&&!this.#catchupItems.length))return;
    if(this.#catchupItems.length&&this.#sendingGroup)return;
    const now=Date.now();
    const sendAt=this.#sendingGroup?now+GROUP_COOLDOWN_MS:this.#lastGroupReply+GROUP_COOLDOWN_MS;
    const generationLead=Math.max(8000,this.#lastGroupTurnMs);
    const urgent=this.#items.length>=4||this.#items.some(m=>m.priority);
    // Use only spare time before the next send slot to collect ordinary messages.
    const readyAt=urgent?now:Math.min(this.#batchStarted+GROUP_BATCH_MAX_MS,
      Math.max(this.#batchUpdated+GROUP_BATCH_PAUSE_MS,sendAt-generationLead));
    const flushAt=this.#catchupItems.length?sendAt:readyAt;
    this.#timer=setTimeout(()=>{
      this.#timer=undefined;
      this.#groupPending=true;
      void this.runTurn('group',[]).catch(()=>this.statusSafe('message-failed')).finally(()=>{
        this.#groupPending=false;
        this.scheduleGroup();
      });
    },Math.max(0,flushAt-now));
  }
  private enqueuePrivateTurn(item:Item):void {
    this.#privateSerial=this.#privateSerial.then(()=>this.runTurn('c2c',[item])).catch(()=>this.statusSafe('message-failed'));
  }
  private clarifies(newer:Item,older:Item):boolean {
    if(!newer.actor||newer.actor!==older.actor||newer.receivedAt<older.receivedAt||newer.receivedAt-older.receivedAt>120000||!denial.test(newer.text))return false;
    return newer.reference===older.messageId||!!newer.reference&&newer.reference===older.reference||
      correctionFollowup(older.text)&&(!older.reference&&!newer.reference);
  }
  private statusSafe(state:string):void { try{this.#options.onStatus?.(state);}catch{} }
  private async runTurn(scene:'c2c'|'group',items:Item[],epoch=this.#groupEpoch):Promise<void> {
    if(scene==='group'&&(this.#groupBlocked||epoch!==this.#groupEpoch))return;
    if(scene==='group'&&!items.length){
      items=this.#catchupItems.length?this.#catchupItems.splice(0,3):this.#items.splice(0);
      if(!this.#items.length)this.#batchStarted=this.#batchUpdated=0;
    }
    items=items.filter(item=>Date.now()-item.receivedAt<=QQ_REPLY_WINDOW_MS);
    if(!items.length||this.#closed||this.#options.signal.aborted)return;
    const started=Date.now();
    this.#diagnostic('turnStarted',{scene,eventIds:items.map(m=>m.eventId),messages:items.length,oldestAgeMs:started-items[0].receivedAt});
    let text:QQTurnResult,anchor=items.at(-1)!,failed=false,preserveAnchor=false;
    // Bound a single turn so a stalled model/gateway can never wedge the whole
    // serial queue; the next owner message is then free to proceed.
    const turnAbort=new AbortController();
    const turnSignal=AbortSignal.any([this.#options.signal,turnAbort.signal,AbortSignal.timeout(90000),...(scene==='group'?[this.#groupAbort.signal]:[])]);
    try {
      text=await this.#options.onTurn({petId:this.#options.config.petId||'main',scene,messages:items.map(({text,isOwner,eventId})=>({text,isOwner,eventId})),
        ...(anchor.sleepCatchupId?{sleepCatchupId:anchor.sleepCatchupId}:{}),
        ...(scene==='group'?{selectReplyTo:(eventId:string,directed?:boolean)=>{
          const selected=items.find(item=>item.eventId===eventId);
          if(selected){anchor=selected;preserveAnchor=directed===true;}
        }}:{})},turnSignal);
    } catch(error) {
      failed=true;
      this.statusSafe('message-failed');
      if(this.#closed||this.#options.signal.aborted || scene==='group'&&(this.#groupBlocked||epoch!==this.#groupEpoch))return;
      if(scene==='group'&&error instanceof GroupRoutingError){
        this.#diagnostic('turnFinished',{scene,disposition:'failed',durationMs:Date.now()-started,pendingMessages:this.#items.length});
        return;
      }
      const walletEmpty=error instanceof Error && error.message==='模拟饭钱已用完，请先添加饭钱';
      text=scene==='c2c'&&walletEmpty?'我的饭钱用完啦，请先加一点。':'我暂时没接上，请稍后再试。';
    }
    if(this.#closed||this.#options.signal.aborted||scene==='group'&&(this.#groupBlocked||epoch!==this.#groupEpoch))return;
    const durationMs=Date.now()-started;
    const ordinary=typeof text==='string'&&!failed&&!anchor.sleepCatchupId&&text!==GROUP_SLEEP_REPLY;
    if(scene==='group'&&ordinary)this.#lastGroupTurnMs=durationMs;
    this.#diagnostic('turnFinished',{scene,eventId:anchor.eventId,disposition:text?'generated':'listened',durationMs,pendingMessages:this.#items.length});
    if(scene==='group'&&this.#items.some(m=>this.clarifies(m,anchor)))return;
    if(typeof text==='string'){if(text.trim())await this.respond(scene,[anchor],text,ordinary&&!anchor.priority&&!preserveAnchor);}
    else if(text&&scene==='group'){
      for(const reply of text.replies){const target=items.find(item=>item.eventId===reply.anchorEventId);if(target&&reply.text.trim())this.#groupReplies.push({anchor:target,text:reply.text,epoch,mentionActorId:reply.mentionActorId});}
      void this.flushGroupReplies().catch(()=>this.statusSafe('message-failed'));
    }
  }
  private async respond(scene:'c2c'|'group',items:Item[],text:string,mergeable=false):Promise<void> {
    if(scene==='group'){
      const anchor=items.at(-1);if(!anchor||this.#closed||this.#groupBlocked)return;
      this.#groupReplies.push({anchor,text,epoch:this.#groupEpoch,mergeable});void this.flushGroupReplies().catch(()=>this.statusSafe('message-failed'));return;
    }
    await this.sendResponse(scene,items,text);
  }
  /** Only the timer waits for group cooldown; private turns keep their serial lane. */
  private async flushGroupReplies():Promise<void>{
    if(this.#sendingGroup||this.#closed||this.#groupBlocked)return;
    if(this.#replyTimer)clearTimeout(this.#replyTimer);this.#replyTimer=undefined;
    const now=Date.now();
    this.#groupReplies=this.#groupReplies.filter(reply=>reply.epoch===this.#groupEpoch&&now-reply.anchor.receivedAt<=QQ_REPLY_WINDOW_MS);
    const delay=this.#lastGroupReply+GROUP_COOLDOWN_MS-now;
    if(this.#groupReplies.length&&delay>0){this.#replyTimer=setTimeout(()=>{this.#replyTimer=undefined;void this.flushGroupReplies().catch(()=>this.statusSafe('message-failed'));},delay);return;}
    const reply=this.#groupReplies.shift();if(!reply){this.scheduleGroup();return;}
    const replies=[reply];
    let length=reply.text.trim().length;
    while(reply.mergeable&&this.#groupReplies[0]?.mergeable){
      const next=this.#groupReplies[0];
      length+=1+next.text.trim().length;
      if(length>QQ_REPLY_MAX_LENGTH)break;
      replies.push(this.#groupReplies.shift()!);
    }
    this.#sendingGroup=true;
    this.scheduleGroup();
    try{
      if(replies.length>1){
        const parts=replies.map(({anchor,text})=>({sourceEventId:anchor.eventId,messageId:anchor.messageId,text}));
        await this.dispatchResponse('group',replies.at(-1)!.anchor,
          this.#options.canonical.enqueueGroupBatch(this.#options.config.petId||'main',parts,this.#options.ingressAuthority));
      }else await this.sendResponse('group',[reply.anchor],reply.text,reply.mentionActorId);
    }finally{
      this.#sendingGroup=false;
      if(this.#groupReplies.length)this.#replyTimer=setTimeout(()=>{this.#replyTimer=undefined;void this.flushGroupReplies().catch(()=>this.statusSafe('message-failed'));},Math.max(0,this.#lastGroupReply+GROUP_COOLDOWN_MS-Date.now()));
      this.scheduleGroup();
    }
  }
  private async sendResponse(scene:'c2c'|'group',items:Item[],text:string,mentionActorId?:string):Promise<void> {
    if(scene==='group'&&this.#groupBlocked)return;
    const last=items.at(-1); if(!last||this.#closed||this.#options.signal.aborted)return;
    const target=last.deliveryAnchor??last;
    await this.dispatchResponse(scene,last,this.#options.canonical.enqueue(this.#options.config.petId||'main',(last.sleepCatchupId?last.sleepCatchupId+':':'reply:')+target.messageId,scene,text,target.eventId,target.messageId,this.#options.ingressAuthority,mentionActorId));
  }
  private async dispatchResponse(scene:'c2c'|'group',anchor:Item,enqueued:Promise<string|null>):Promise<void> {
    const epoch=this.#groupEpoch,started=Date.now();
    this.#diagnostic('sendStarted',{scene,eventId:anchor.eventId,anchorAgeMs:started-anchor.receivedAt});
    const action=await enqueued;
    if(action&&!this.#closed&&!this.#options.signal.aborted && (scene!=='group'||!this.#groupBlocked&&epoch===this.#groupEpoch)) {
      let status:ExecutionReceipt['status']='unknown';
      try {
        status=(await this.#options.dispatch(action))?.status??'unknown';
        if(status!=='completed')this.statusSafe('message-failed');
      } finally {
        if(scene==='group')this.#lastGroupReply=Date.now();
        this.#diagnostic('sendFinished',{scene,eventId:anchor.eventId,status,durationMs:Date.now()-started});
      }
    }
  }
  stop():void {
    if(this.#closed)return; this.#closed=true;
    this.#groupAbort.abort();
    if(this.#timer)clearTimeout(this.#timer);if(this.#replyTimer)clearTimeout(this.#replyTimer);this.#items=[];this.#catchupItems=[];this.#groupReplies=[];
    this.#options.signal.removeEventListener('abort',this.#abort);
    super.stop();
  }
}
