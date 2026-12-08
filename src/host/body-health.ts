import type {LifeEvent} from '../kernel/types.js';
import type {CanonicalEnvelope} from '../storage/postgres.js';

const minute = 60_000;
const dayClock = new Intl.DateTimeFormat('en-CA', {timeZone:'Asia/Hong_Kong', year:'numeric', month:'2-digit', day:'2-digit'});
const temperatures = {cool:14, moderate:23, hot:37} as const;
const humidities = {dry:30, moderate:50, humid:85} as const;
const bodyParts = {head:'头部', torso:'躯干', leftArm:'左臂', rightArm:'右臂', leftLeg:'左腿', rightLeg:'右腿', tail:'尾巴'} as const;
const organs = {brain:'脑', heart:'心', lungs:'肺', stomach:'胃', liver:'肝', kidneys:'肾'} as const;
const names = {...bodyParts, ...organs};
const sites = Object.keys(names) as Site[];
const organSites = Object.keys(organs) as Organ[];
const core = ['brain', 'heart', 'lungs'] as const;
type Site = keyof typeof names;
type Organ = keyof typeof organs;
type Humidity = keyof typeof humidities;
type Temperature = keyof typeof temperatures;
type Status = 'stable' | 'warning' | 'critical' | 'unconscious' | 'recovering';
type Hazard = 'cold' | 'heat';
type Exposure = {scene:'desktop'|'farm'|'worksite'|'shelter'; ambient:number; humidity:Humidity; rain:number; source:string; ownerOnly?:boolean};
type Scores = Record<Site,number>;
type HealthDraft = {petId:string; humanity:Record<string,unknown>; life:{events:LifeEvent[]}};
type BodyHealth = {
  at:number;
  settings:{temperature:Temperature; humidity:Humidity; revision:number};
  exposure:Exposure;
  wetness:number;
  workHeat:number;
  health:Scores;
  today:{date:string; low:Scores};
  causes:Partial<Record<Site,string>>;
  shelter:boolean;
  thermal:{kind?:Hazard; elapsed:number};
  collapseMs:number;
  collapseStarted?:boolean;
  status:Status;
  recoveryMs:number;
  unconsciousId?:string;
  helpRequested:boolean;
  eventCount:number;
  requests:Record<string,string>;
};

const neutral:Exposure = {scene:'desktop', ambient:23, humidity:'moderate', rain:0, source:'桌面环境'};
const shelterExposure:Exposure = {...neutral, scene:'shelter', source:'桌面休养区'};
const clamp = (number:number) => Math.max(0, Math.min(100, number));
const freshScores = () => Object.fromEntries(sites.map(site => [site, 100])) as Scores;
const getHealth = (human:Record<string,unknown>) => human.health as BodyHealth|undefined;
const healthyScore = 80;

/** Ongoing pain eases with the injury, independently of short-lived impact pain. */
export function bodyInjuryPain(human:Record<string,unknown>):number {
  const scores = getHealth(human)?.health;
  if (!scores) return 0;
  const lowest = Math.min(healthyScore, ...Object.values(scores));
  return Math.ceil(clamp(healthyScore - lowest));
}

function createHealth(at:number):BodyHealth {
  return {
    at, settings:{temperature:'moderate', humidity:'moderate', revision:0}, exposure:{...neutral},
    wetness:0, workHeat:0, health:freshScores(), today:{date:dayClock.format(at), low:freshScores()},
    causes:{}, shelter:false, thermal:{elapsed:0}, collapseMs:0, status:'stable', recoveryMs:0,
    helpRequested:false, eventCount:0, requests:{}
  };
}

export function isUnconscious(human:Record<string,unknown>) {
  return getHealth(human)?.status === 'unconscious';
}

export function bodyFear(human:Record<string,unknown>):number {
  const status=getHealth(human)?.status;
  return status==='critical' ? 85 : status==='warning' ? 55 : 0;
}

export function workHealthBlock(human:Record<string,unknown>):string|undefined {
  const health = getHealth(human);
  if (health?.status === 'unconscious') return '大肥鱼昏迷了，正在等待抢救';
  if (health?.status === 'critical') return '核心器官危重，大肥鱼需要停工休养';
  if (health?.status === 'recovering' || health?.shelter) return '大肥鱼正在休养';
  if (health?.status === 'warning') return '大肥鱼的身体需要先脱险或休息';
}

const workActions = new Set(['labor.step','farm.enter','farm.tend','work.enter','work.begin','body.activity','care.play','token.pickup']);
const comaAllowed = new Set(['farm.leave','work.stop','work.leave']);

export function healthActionBlock(human:Record<string,unknown>, actionType:string, physical = false):string|undefined {
  if (isUnconscious(human) && !comaAllowed.has(actionType) &&
      (physical || workActions.has(actionType) || /^(care\.|body\.|self\.express$|qq\.send$|service\.eat-rice$)/u.test(actionType)))
    return '大肥鱼昏迷了，请先在照料页抢救';
  if (workActions.has(actionType)) return workHealthBlock(human);
}

function bodyEvent(draft:HealthDraft, health:BodyHealth, kind:string, description:string, at:number, causationId?:string) {
  const eventId = 'body-health:' + ++health.eventCount;
  const time = new Date(at).toISOString();
  draft.life.events.push({eventId, petId:draft.petId, type:'body.health', source:'body', occurredAt:time, receivedAt:time,
    evidenceLevel:'observed', ...(causationId ? {causationId} : {}), payload:{kind, description}});
  return eventId;
}

function sensation(health:BodyHealth) {
  const temperature = health.exposure.ambient + health.workHeat - health.wetness * .08;
  const warmth = temperature < 16 ? '冷' : temperature < 20 ? '凉' : temperature < 27 ? '舒适' : temperature < 33 ? '暖' : '热';
  const moisture = health.wetness < 10 ? '干燥' : health.wetness < 35 ? '微潮' : health.wetness < 75 ? '潮湿' : '湿透';
  const hazard:Hazard|undefined = temperature <= 10 ? 'cold' : temperature >= 35 ? 'heat' : undefined;
  return {temperature, warmth, moisture, hazard};
}

function severeSites(health:BodyHealth) {
  return sites.filter(site => health.health[site] < 40 && (Object.hasOwn(organs, site) || health.health[site] <= 20));
}

function riskReasons(health:BodyHealth):string[] {
  const {hazard} = sensation(health);
  const thermal = hazard && health.thermal.elapsed >= minute;
  const reasons = thermal ? [hazard === 'cold' ? '持续受冷' : '持续受热'] : [];
  return reasons.concat(severeSites(health).map(site => names[site] + (health.health[site] <= 20 ? '危重' : '重伤')));
}

function assess(draft:HealthDraft, health:BodyHealth, at:number, cause?:string) {
  if (health.status === 'unconscious') return;
  const coreCritical = core.some(organ => health.health[organ] <= 20);
  const reasons = riskReasons(health);
  const status = coreCritical ? 'critical' : reasons.length ? 'warning' : 'stable';
  if (core.filter(organ => health.health[organ] === 0).length < 2) {
    if (health.collapseStarted) bodyEvent(draft, health, 'stabilized', '核心器官暂时稳定，濒危倒计时解除', at, cause);
    health.collapseMs = 0;
    delete health.collapseStarted;
  } else if (!health.collapseStarted) {
    health.collapseStarted = true;
    bodyEvent(draft, health, 'collapse-risk', '多个核心器官衰竭，大肥鱼进入濒危倒计时', at, cause);
  }
  if (health.collapseMs >= 2 * minute) {
    health.status = 'unconscious';
    health.unconsciousId = bodyEvent(draft, health, 'unconscious', '多个核心器官衰竭，大肥鱼昏迷了，正在等待抢救', at, cause);
    draft.humanity.sleeping = false;
    draft.humanity.restingUntil = 0;
    return;
  }
  if (health.status === 'recovering') {
    if (health.recoveryMs < 20 * minute || organSites.some(organ => health.health[organ] < 60)) return;
    bodyEvent(draft, health, 'recovered', '大肥鱼结束了抢救后的休养，身体可以重新活动了', at, cause);
  } else if (health.status !== status) {
    if (status !== 'stable') bodyEvent(draft, health, status, reasons.join('、') + '，大肥鱼需要休养', at, cause);
    else bodyEvent(draft, health, 'stabilized', '大肥鱼的身体脱离了危险', at, cause);
  }
  health.status = status;
  if (status === 'stable') health.helpRequested = false;
  else if (!health.helpRequested && (coreCritical || health.exposure.ownerOnly || draft.humanity.helperReady !== true || draft.humanity.restrained !== false || draft.humanity.sleeping === true)) {
    health.helpRequested = true;
    bodyEvent(draft, health, 'help', reasons.join('、') + '，大肥鱼需要你帮她避险', at, cause);
  }
}

function rollover(health:BodyHealth, at:number) {
  const date = dayClock.format(at);
  if (health.today.date !== date) health.today = {date, low:{...health.health}};
}

function damage(health:BodyHealth, site:Site, amount:number, cause:string) {
  if (amount <= 0 || health.health[site] === 0) return;
  const value = clamp(health.health[site] - amount);
  health.health[site] = value;
  health.today.low[site] = Math.min(health.today.low[site], value);
  health.causes[site] = cause;
}

/** Advance the previously committed exposure before applying an input or scene change. */
export function advanceBodyHealth(draft:HealthDraft, at:number) {
  const health = getHealth(draft.humanity) ?? createHealth(at);
  draft.humanity.health = health;
  while (health.at < at) {
    const midnight = Date.parse(health.today.date + 'T00:00:00+08:00') + 24 * 60 * minute;
    const end = Math.min(at, health.at + minute, midnight);
    const elapsed = end - health.at;
    const minutes = elapsed / minute;
    if (health.status !== 'unconscious') {
      const before = sensation(health);
      const failing = core.filter(organ => health.health[organ] === 0).length >= 2;
      const {rain, humidity} = health.exposure;
      const target = humidity === 'humid' ? 25 : 0;
      const dryRate = humidity === 'humid' ? 2 : humidity === 'dry' ? 8 : 5;
      const difference = target - health.wetness;
      health.wetness = clamp(health.wetness + (rain ? rain * minutes : Math.sign(difference) * Math.min(Math.abs(difference), dryRate * minutes)));
      health.workHeat = Math.max(0, health.workHeat - minutes);
      const {hazard} = sensation(health);
      if (hazard) {
        const previous = health.thermal.kind === hazard ? health.thermal.elapsed : 0;
        health.thermal = {kind:hazard, elapsed:previous + (before.hazard === hazard ? elapsed : 0)};
        const excess = Math.max(0, health.thermal.elapsed - 5 * minute) - Math.max(0, previous - 5 * minute);
        const targets:Site[] = hazard === 'cold' ? ['heart','lungs'] : ['heart','kidneys'];
        for (const site of targets) damage(health, site, 2 * excess / minute, hazard === 'cold' ? '持续受冷' : '持续受热');
      } else {
        health.thermal = {elapsed:0};
        const safe = health.exposure.scene !== 'farm' && health.wetness < 20 && sensation(health).warmth === '舒适' && health.workHeat < 1;
        if (safe && (!failing || health.shelter)) {
          const rested = health.shelter || draft.humanity.sleeping === true || Number(draft.humanity.restingUntil) > health.at;
          for (const site of sites) health.health[site] = clamp(health.health[site] + minutes * (Object.hasOwn(organs, site) ? rested ? 1 : .25 : rested ? 2 : 1));
        }
      }
      if (health.status === 'recovering') health.recoveryMs += elapsed;
      if (failing) health.collapseMs += elapsed;
      assess(draft, health, end);
    }
    health.at = end;
    rollover(health, end);
  }
  return health;
}

function exposureFor(draft:CanonicalEnvelope, health:BodyHealth):Exposure {
  if (health.shelter) return shelterExposure;
  const legacy = draft.legacy as {farmVisit?:unknown; farm?:{day?:{weather?:string}}; worksite?:{inside?:boolean; forced?:boolean}};
  if (legacy.farmVisit) {
    const weather = legacy.farm?.day?.weather ?? 'sunny';
    const [ambient, rain, source] = weather === 'light-rain' ? [19,8,'稻田小雨'] :
      weather === 'heavy-rain' ? [15,20,'稻田大雨'] : weather.includes('hail') ? [11,25,'稻田冰雹'] :
      weather.includes('typhoon') ? [11,25,'稻田台风'] : [26,0,'稻田晴天'];
    return {scene:'farm', ambient, rain, source, humidity:'moderate'};
  }
  if (legacy.worksite?.inside) return {scene:'worksite', ambient:26, rain:0, source:'搬砖工地', humidity:'moderate', ownerOnly:legacy.worksite.forced};
  return {...neutral, ambient:temperatures[health.settings.temperature], humidity:health.settings.humidity};
}

export function syncBodyExposure(draft:CanonicalEnvelope, at:number) {
  const health = getHealth(draft.humanity);
  if (!health) return;
  health.exposure = exposureFor(draft, health);
  if (sensation(health).hazard !== health.thermal.kind) health.thermal = {elapsed:0};
  assess(draft, health, Math.max(health.at, at));
}

/** Rebase after recovering pending observations and acquiring a new host lease. */
export function resumeBodyClock(draft:CanonicalEnvelope, at:number) {
  const health = getHealth(draft.humanity) ?? createHealth(at);
  health.at = at;
  rollover(health, at);
  draft.humanity.health = health;
  syncBodyExposure(draft, at);
}

export function recordWorkHeat(draft:CanonicalEnvelope, at:number, effort:number) {
  if (!getHealth(draft.humanity) || isUnconscious(draft.humanity) || !(effort > 0)) return;
  const health = advanceBodyHealth(draft, at);
  if (health.status !== 'unconscious') health.workHeat = Math.min(6, health.workHeat + effort * .65);
}

export function recordBodyContact(draft:HealthDraft, at:number, event:string, detail:unknown, cause:string) {
  if (!getHealth(draft.humanity) || isUnconscious(draft.humanity)) return;
  const health = advanceBodyHealth(draft, at);
  if (health.status === 'unconscious') return;
  if (event === 'knock') {
    const count = (detail as {count:number}).count;
    if (!Number.isInteger(count) || count < 3 || count > 8) return;
    damage(health, 'head', count - 2, '连续敲击头部');
    if (count >= 7 && health.health.head <= 40) damage(health, 'brain', 3, '头部连续重击');
  } else if (event === 'collision') {
    const {edge, speed} = detail as {edge:string; speed:number};
    if (!Number.isFinite(speed) || speed < 550) return;
    const strength = Math.min(1, (speed - 200) / 1875);
    const force = 3 + 17 * strength;
    if (edge === 'ceiling') {
      damage(health, 'head', force, '撞到屏幕上沿');
      if (strength >= .7) damage(health, 'brain', 12 * strength, '头部重撞');
    } else if (edge === 'floor') {
      for (const site of ['leftLeg','rightLeg','tail'] as const) damage(health, site, force * .6, '撞到屏幕底边');
    } else if (edge === 'left' || edge === 'right') {
      const left = edge === 'left';
      const label = '撞到屏幕' + (left ? '左侧' : '右侧');
      damage(health, left ? 'leftArm' : 'rightArm', force, label);
      damage(health, 'torso', force * .65, label);
      if (strength >= .7) {
        damage(health, 'heart', 9 * strength, label);
        damage(health, 'lungs', 10 * strength, label);
        damage(health, left ? 'stomach' : 'liver', 6 * strength, label);
      }
    }
  }
  assess(draft, health, at, cause);
}

const labels:Record<Status,string> = {stable:'平稳', warning:'需要休养', critical:'核心器官危重', unconscious:'昏迷', recovering:'抢救后休养'};
const grade = (score:number) => score >= healthyScore ? '健全' : score >= 60 ? '轻伤' : score >= 40 ? '受损' : score > 20 ? '重伤' : '危重';

export function bodyHealthView(human:Record<string,unknown>, now=Date.now()) {
  const health = getHealth(human) ?? createHealth(now);
  const {warmth, moisture, temperature} = sensation(health);
  const counts = core.filter(organ => health.health[organ] === 0).length;
  const showCountdown = health.status === 'critical' && counts >= 2;
  const daily = health.today.date === dayClock.format(now) ? health.today : {date:dayClock.format(now), low:health.health};
  const row = (site:Site) => ({id:site, label:names[site], value:Math.ceil(health.health[site]), low:Math.ceil(Math.min(daily.low[site],health.health[site])),
    grade:grade(health.health[site]), cause:health.causes[site]});
  return {
    at:new Date(health.at).toISOString(), date:daily.date,
    warmth, moisture, feel:Math.round(temperature), wetness:Math.round(health.wetness),
    exposure:health.exposure.source, ambient:health.exposure.ambient, humidity:humidities[health.exposure.humidity],
    settings:health.settings, status:health.status, label:labels[health.status], reasons:riskReasons(health), sheltered:health.shelter,
    ...(showCountdown ? {collapseSeconds:Math.max(0,Math.ceil((2 * minute - health.collapseMs) / 1000))} : {}),
    ...(health.status === 'unconscious' ? {unconsciousId:health.unconsciousId} : {}),
    ...(health.status === 'recovering' ? {recoveryMinutes:Math.max(0,Math.ceil((20 * minute - health.recoveryMs) / minute))} : {}),
    parts:(Object.keys(bodyParts) as Site[]).map(row), organs:organSites.map(row)
  };
}

export type BodyHealthView = ReturnType<typeof bodyHealthView>;

export function bodyHealthPrompt(human:Record<string,unknown>):string {
  const view = bodyHealthView(human);
  const injuries = [...view.parts, ...view.organs].filter(item=>item.grade !== '健全').map(item=>item.label + item.grade);
  return '当前身体感受：' + view.warmth + '、' + view.moisture + '。环境：' + view.exposure + '。身体：' + view.label +
    (injuries.length ? '，' + injuries.join('、') : '') + '。' +
    (view.reasons.length ? '你会害怕伤势加重，优先停工脱险。危险来源：' + view.reasons.join('、') + '。' : '');
}

export function configureBodyEnvironment(draft:CanonicalEnvelope, at:number, input:Record<string,unknown>) {
  const health = advanceBodyHealth(draft, at);
  const {temperature, humidity, expectedRevision} = input;
  if (typeof temperature !== 'string' || !Object.hasOwn(temperatures, temperature) ||
      typeof humidity !== 'string' || !Object.hasOwn(humidities, humidity)) throw Error('请选择有效的桌面温度和湿度');
  if (expectedRevision !== health.settings.revision) throw Error('桌面环境已变化，请刷新后再设置');
  health.settings = {temperature:temperature as Temperature, humidity:humidity as Humidity, revision:health.settings.revision + 1};
  syncBodyExposure(draft, at);
}

export function enterBodyShelter(draft:CanonicalEnvelope, at:number) {
  const health = advanceBodyHealth(draft, at);
  if (health.shelter) return;
  health.shelter = true;
  syncBodyExposure(draft, at);
  bodyEvent(draft, health, 'shelter', '大肥鱼回到桌面休养区', at);
}

export function leaveBodyShelter(draft:CanonicalEnvelope, at:number) {
  const health = advanceBodyHealth(draft, at);
  if (!health.shelter) return;
  if (health.status !== 'stable') throw Error('她还需要休养，身体平稳后可以离开');
  health.shelter = false;
  syncBodyExposure(draft, at);
}

export function rescueBody(draft:CanonicalEnvelope, at:number, episode:unknown) {
  const health = advanceBodyHealth(draft, at);
  if (health.status !== 'unconscious' || typeof episode !== 'string' || episode !== health.unconsciousId)
    throw Error('当前昏迷状态已变化，请刷新后再试');
  health.status = 'recovering';
  health.recoveryMs = 0;
  health.collapseMs = 0;
  delete health.collapseStarted;
  health.wetness = 0;
  health.workHeat = 0;
  health.shelter = true;
  delete health.unconsciousId;
  for (const organ of organSites) health.health[organ] = Math.max(40, health.health[organ]);
  syncBodyExposure(draft, at);
  bodyEvent(draft, health, 'rescued', '抢救成功，大肥鱼醒了，正在缓慢恢复', at, episode);
}

export function rememberBodyRequest(draft:CanonicalEnvelope, id:string, signature:string) {
  const health = getHealth(draft.humanity);
  if (!health) throw Error('身体状态尚未就绪');
  const previous = health.requests[id];
  if (previous !== undefined && previous !== signature) throw Error('身体照料操作标识冲突');
  if (previous === signature) return false;
  health.requests[id] = signature;
  return true;
}

export function shouldSeekShelter(draft:CanonicalEnvelope) {
  const human = draft.humanity, health = getHealth(human);
  const legacy = draft.legacy as {config?:{autonomousPaused?:boolean}; growth?:{stopAt?:number}};
  return !draft.life.constraints.paused && !legacy.config?.autonomousPaused && !legacy.growth?.stopAt &&
    human.helperReady === true && human.restrained === false &&
    human.sleeping !== true && !(Number(human.restingUntil) > (health?.at ?? 0)) &&
    !!health && !health.shelter && !health.exposure.ownerOnly && ['warning','critical'].includes(health.status);
}
