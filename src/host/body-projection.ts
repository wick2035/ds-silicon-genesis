import type { BodyProjection, CanonicalEnvelope } from '../storage/postgres.js';
import {actHumanity} from '../../vendor/dsh-pet/src/host/humanity.mjs';
import {bodyContinuity,bodyFear,bodyHealthView,bodyInjuryPain} from './body-health.js';

/** Rest is not physical sleep; an awake, hungry pet can accept a meal. */
export function projectActionBody(envelope: Readonly<CanonicalEnvelope>, projection: ReturnType<BodyProjection>, actionType: string) {
  const human=envelope.humanity as Record<string,any>;
  if (projection.body.sleeping && human.sleeping !== true && ['care.feed','service.eat-rice','care.water'].includes(actionType) && actHumanity(human,actionType==='care.water'?'water':'feed').ok)
    return {...projection,body:{...projection.body,sleeping:false}};
  return projection;
}

/** Pure projection of the last committed body state; never advances time. */
export const projectBody: BodyProjection = (envelope: Readonly<CanonicalEnvelope>) => {
  const human = envelope.humanity as Record<string, any>;
  const stats = human.stats, emotions = human.emotions;
  if (!stats || !emotions || !Number.isFinite(human.updatedAt)) throw new Error('原身心状态不完整');
  const number = (value: unknown) => {
    if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 100) throw new Error('原身心数值无效');
    return value;
  };
  // Stamina/energy/satiety may dip below zero when a forced batch overdraws the
  // body; the rest of the stats stay within 0–100.
  const drainable = (value: unknown) => {
    if (typeof value !== 'number' || !Number.isFinite(value) || value < -100 || value > 100) throw new Error('原身心数值无效');
    return value;
  };
  const energy=drainable(stats.energy), stamina=drainable(stats.stamina), satiety=drainable(stats.satiety);
  const hydration=number(stats.hydration), comfort=number(stats.comfort);
  const pain=Math.max(number(stats.pain),bodyInjuryPain(human));
  const stress=number(stats.stress), security=number(stats.security);
  const clamp = (value: number) => Math.max(0,Math.min(100,value));
  const interaction = Number.isFinite(human.lastInteraction) ? human.lastInteraction : human.updatedAt;
  const satisfied = Number.isFinite(human.satisfaction?.curiosity) ? human.satisfaction.curiosity : 0;
  const injury = human.injury && Number.isFinite(human.injury.guardUntil) && human.updatedAt < human.injury.guardUntil;
  const health = human.health ? bodyHealthView(human) : undefined;
  const continuity = health && bodyContinuity(human,envelope.life,health);
  return {
    body:{energy,stamina,hunger:100-satiety,hydration,comfort:Math.min(comfort,100-(health?.cold?.discomfort??0)),pain,
      ...(health ? {health} : {}),
      ...(continuity ? {continuity} : {}),
      sleeping:human.sleeping === true || (Number.isFinite(human.restingUntil) && human.updatedAt < human.restingUntil),
      // The renderer must explicitly report release; absent observation cannot authorize movement.
      restrained:human.helperReady !== true || human.restrained !== false, injured:!!injury || pain >= 16},
    emotions:{joy:number(emotions.joy),sadness:number(emotions.sadness),anger:number(emotions.anger),fear:Math.max(number(emotions.fear),bodyFear(human)),love:number(emotions.love),aversion:number(emotions.aversion),longing:number(emotions.longing),
      // Existing humanity calls these desires; expose the same deterministic cues without inventing histories.
      curiosity:clamp(26+energy*.4-stress*.3-pain*.2-satisfied-(health?.cold?.discomfort??0)*.5),
      loneliness:clamp(18+Math.max(0,human.updatedAt-interaction)/3600000*4+pain*.12+(100-security)*.12)}
  };
};
