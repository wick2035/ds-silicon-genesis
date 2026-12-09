import {randomUUID} from 'node:crypto';
import {validateProposal} from '../kernel/index.js';
import {checkSpirit} from '../kernel/spirit.js';
import type {ActionProposal} from '../kernel/types.js';
import type {CanonicalEnvelope} from '../storage/postgres.js';
import {hasRunningChat} from './active-conversation.js';
import {canWarmByRunning,coldPreventsDesktopActivity,healthActionBlock} from './body-health.js';
import {projectBody} from './body-projection.js';
import {farmVisit} from './farm.js';

const busy=new Set(['PROPOSED','PENDING','DISPATCHED']);
const coldRunPrefix='cold-run:';

export function checkDesktopActivity(state:CanonicalEnvelope,action:Pick<ActionProposal,'id'|'parameters'>,
  now:number):void {
  const pet=state.legacy as Record<string,any>;
  const daze=action.parameters.activity==='daze';
  if((!daze&&pet.space?.mode!=='outside') || pet.worksite?.inside || farmVisit(state) ||
    pet.labor?.contracts?.some((contract:any)=>contract.status==='working'))
    throw Error('当前桌面空间或工作状态不允许活动');
  if(coldPreventsDesktopActivity(state.humanity))throw Error('当前受冷需要回暖');
  if(action.id.startsWith(coldRunPrefix) &&
    (action.parameters.activity!=='run'||!canWarmByRunning(state.humanity)||
      !(Number((state.humanity.stats as Record<string,unknown>)?.energy)>=25)||
      !(Number((state.humanity.stats as Record<string,unknown>)?.stamina)>=25)))
    throw Error('当前体感或体力不适合小跑回暖');
  if((daze || action.id.startsWith(coldRunPrefix)) && (pet.config?.autonomousPaused || pet.growth?.stopAt || hasRunningChat(state,now)))
    throw Error('当前无法开始自主桌面活动');
}

export function desktopActivityProposal(state:CanonicalEnvelope,parameters:Record<string,unknown>,now:number,
  warmup=false):ActionProposal|null {
  if(state.life.actions.some(action=>busy.has(action.status)))return null;
  const proposal:ActionProposal={id:(warmup?coldRunPrefix:'')+randomUUID(),petId:state.petId,
    expectedStateVersion:state.version,actionType:'body.activity',parameters,priority:warmup?65:50,
    interruptPolicy:'interruptible',requiredCapabilities:['body.activity'],sourceIds:[]};
  try{
    const life={...state.life,petId:state.petId,version:state.version,...projectBody(state)};
    if(parameters.activity!=='daze'&&(life.body.energy<25||life.body.stamina<25))return null;
    if(healthActionBlock(state.humanity,proposal.actionType,true))return null;
    checkDesktopActivity(state,proposal,now);
    validateProposal(life,proposal);
    checkSpirit(life,proposal.actionType,now);
    return proposal;
  }catch{return null;}
}
