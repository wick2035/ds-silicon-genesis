import type {LifeEvent, LifeState, MomentFeeling, MomentPresence} from './types.js';

export const momentEventType = 'self.moment';
export interface MomentDraft { text: string; sourceId: string }
type MomentHistory = Pick<LifeState, 'events' | 'invalidSources'>;

const hour = 3_600_000;
const reboundGap = 2_000;
const momentCooldown = 2 * 60_000;
const collisionEdges: Record<string, string> = {left:'屏幕左边',right:'屏幕右边',ceiling:'屏幕上沿',floor:'屏幕底边'};
const hongKongDay = new Intl.DateTimeFormat('en-CA', {timeZone:'Asia/Hong_Kong', dateStyle:'short'});
const byTime = (a: LifeEvent, b: LifeEvent) => Date.parse(a.occurredAt) - Date.parse(b.occurredAt);

function thoughtFeeling(event: LifeEvent) {
  const feeling = payload(event)?.feeling;
  return event.type === 'self.thought' && typeof feeling === 'string' ? feeling.trim() : '';
}

function happenedToday(event: LifeEvent, now: number, today: string) {
  const at = Date.parse(event.occurredAt);
  return Number.isFinite(at) && at <= now && hongKongDay.format(at) === today;
}

function payload(event: LifeEvent) {
  return event.payload as Record<string, unknown> | null;
}

function linkedSources(event: LifeEvent): string[] {
  const links = payload(event)?.sourceIds;
  return Array.isArray(links) ? links.filter((id): id is string => typeof id === 'string') : [];
}

function presenceTimeline(history: MomentHistory) {
  return history.events.filter(event => event.type === 'operator.presence' &&
    ['helper', 'life-ui'].includes(event.source) && event.evidenceLevel === 'observed' &&
    ['dad', 'gpt'].includes(String(payload(event)?.mode)) && !Object.hasOwn(history.invalidSources, event.eventId))
    .sort((a, b) => byTime(b, a));
}

function presenceAt(timeline: readonly LifeEvent[], at: number) {
  return timeline.find(event => Date.parse(event.occurredAt) <= at);
}

export function momentPresence(history: MomentHistory, now: number): MomentPresence | null {
  const latest = presenceAt(presenceTimeline(history), now);
  return latest ? {operator:payload(latest)?.mode === 'gpt' ? 'GPT' : '爸爸', since:latest.occurredAt} : null;
}

function physicalMoment(event: LifeEvent): 'drag' | 'collision' | undefined {
  if (event.evidenceLevel !== 'observed' && event.evidenceLevel !== 'verified') return;
  const data = payload(event);
  // Existing desktop observations store the drag-start description as text.
  if (event.type === 'interaction' && event.source === 'canonical-legacy' &&
      (data?.text === '爸爸开始拖动我' || data?.text === 'GPT开始拖动我' &&
        (event.roleplayActor === 'gpt' || data.roleplayActor === 'gpt'))) return 'drag';
  if (event.type !== 'body.observed' || event.source !== 'helper' || data?.event !== 'collision') return;
  const detail = data.detail as {edge?: string; speed?: number} | null;
  if (detail && Object.hasOwn(collisionEdges, detail.edge ?? '') &&
      typeof detail.speed === 'number' && detail.speed >= 200 && detail.speed <= 10_000) return 'collision';
}

function collisionBursts(events: LifeEvent[], now: number): Map<string, string> {
  const bursts = new Map<string, string>();
  const physical = events.filter(event => Date.parse(event.occurredAt) <= now && physicalMoment(event)).sort(byTime);
  let anchor: LifeEvent | undefined, previous: LifeEvent | undefined;
  for (const event of physical) {
    if (physicalMoment(event) === 'drag') {
      previous = undefined;
      continue;
    }
    const origin = (payload(event)?.detail as {origin?: string}).origin ?? 'unknown';
    const previousOrigin = previous && ((payload(previous)?.detail as {origin?: string}).origin ?? 'unknown');
    if (!previous || origin !== previousOrigin || Date.parse(event.occurredAt) - Date.parse(previous.occurredAt) > reboundGap) {
      anchor = event;
    }
    bursts.set(event.eventId, (anchor ?? event).eventId);
    previous = event;
  }
  return bursts;
}

function sourceLabel(event: LifeEvent, events: ReadonlyMap<string, LifeEvent>, presence: readonly LifeEvent[]): string | null {
  const data = payload(event);
  const physical = physicalMoment(event);
  if (physical === 'drag') return event.roleplayActor === 'gpt' || data?.roleplayActor === 'gpt'
    ? '在桌面上被GPT拖动了' : '在桌面上被拖动了';
  if (physical === 'collision') {
    const detail = data?.detail as {edge: string; origin?: string};
    const edge = collisionEdges[detail.edge];
    if (detail.origin !== 'user-throw') return '撞到' + edge;
    // Old helper observations recorded the throw but omitted its operator.
    const recordedPresence = presenceAt(presence, Date.parse(event.occurredAt));
    let actor = '';
    if (event.roleplayActor === 'gpt') actor = 'GPT';
    else if (event.actorId === 'dad') actor = '爸爸';
    else if (recordedPresence) actor = payload(recordedPresence)?.mode === 'gpt' ? 'GPT' : '爸爸';
    return '被' + actor + '甩出去后撞到' + edge;
  }
  if (event.type === 'self.thought') return '她记下了一个念头';
  if (event.type === 'conversation.assistant' && !data?.silent && ['desktop', 'qq-c2c', 'legacy'].includes(event.source)) {
    const origin = event.causationId ? events.get(event.causationId) : undefined;
    if (origin && (physicalMoment(origin) || origin.type === 'interaction.requested' && payload(origin)?.kind === 'physical')) return null;
    return origin?.roleplayActor === 'gpt' ? '和GPT聊了一会儿' : origin?.actorId === 'dad' ? '和爸爸聊了一会儿' : '聊了一会儿';
  }
  if (!['observed', 'verified'].includes(event.evidenceLevel)) return null;
  if (event.type === 'farm.weather' && typeof data?.weather === 'string' && data.weather !== 'sunny') return '稻田的天气有了变化';
  if (event.type === 'farm.tended') return ({plant:'在稻田播了种', water:'给稻田浇了水', fertilize:'给水稻施了肥', harvest:'收割了水稻'} as Record<string, string>)[String(data?.operation)] ?? '在稻田干了活';
  if (event.type === 'body.meal') return '吃了饭';
  if (event.type === 'social.care') return ({feed:'吃了爸爸喂的饭',water:'喝了水',pet:'被摸了摸头',play:'玩了一会儿',soothe:'得到了安抚',accompany:'有人陪了一会儿'} as Record<string,string>)[String(data?.action)] ?? null;
  if (event.type === 'interaction.worksite' && ['touch', 'drag', 'release', 'enter-forced', 'enter-voluntary', 'leave-voluntary'].includes(String(data?.action))) return '在搬砖工地的一次互动';
  if (event.type === 'action.receipt' && data?.status === 'COMPLETED') {
    switch (data.actionType) {
      case 'body.activity': return '在桌面活动了一会儿';
      case 'labor.step': return '搬完了一趟砖';
      case 'learning.observe': return '查到了想了解的资料';
      case 'image.observe': return '看了一张分享给她的图片';
    }
  }
  return null;
}

function matterIds(event: LifeEvent, events: Map<string, LifeEvent>): Set<string> {
  const ids = new Set<string>();
  const pending = [event.eventId];
  while (pending.length) {
    const id = pending.pop()!;
    if (ids.has(id)) continue;
    ids.add(id);
    const current = events.get(id);
    if (current?.type === 'self.thought') pending.push(...linkedSources(current));
    if (current?.type === 'conversation.assistant' && current.causationId) pending.push(current.causationId);
  }
  return ids;
}

export function observedMomentSources(history: MomentHistory, source: LifeEvent): LifeEvent[] {
  const events = new Map(history.events.map(event => [event.eventId, event]));
  return [...matterIds(source, events)].flatMap(id => {
    const event = events.get(id);
    if (!event || !['observed', 'verified'].includes(event.evidenceLevel) || !(byTime(event, source) <= 0)) return [];
    const dependencies = [id, ...linkedSources(event), ...(event.causationId ? [event.causationId] : [])];
    return dependencies.some(id => Object.hasOwn(history.invalidSources, id)) ? [] : [event];
  });
}

/** Recent first-person feelings have their own context, even when their subject was already shared. */
export function recentMomentFeelings(history: MomentHistory, now: number, topics: readonly LifeEvent[] = []): MomentFeeling[] {
  const today = hongKongDay.format(now);
  const events = new Map(history.events.map(event => [event.eventId, event]));
  const thoughts = history.events.filter(event => thoughtFeeling(event) && happenedToday(event, now, today) &&
    [...matterIds(event, events)].every(id => {
      const source = events.get(id);
      return source && Date.parse(source.occurredAt) <= now && !Object.hasOwn(history.invalidSources, id) &&
        !(source.type === 'self.thought' && Object.hasOwn(history.invalidSources, 'memory:'+id)) &&
        !(source.causationId && Object.hasOwn(history.invalidSources, source.causationId));
    }))
    .sort(byTime).slice(-3).map(event => {
      const text = payload(event)?.text;
      return {eventId:event.eventId, at:event.occurredAt, text:typeof text === 'string' ? text.trim().slice(0,500) : '',
        feeling:thoughtFeeling(event).slice(0,200)};
    });
  const physical = topics.filter(event => physicalMoment(event));
  if (!physical.length) return thoughts;
  const bursts = collisionBursts(history.events, now);
  const key = (id: string) => bursts.get(id) ?? id;
  const live = (event: LifeEvent) => Date.parse(event.occurredAt) <= now && !Object.hasOwn(history.invalidSources, event.eventId);
  const topicKeys = new Set(physical.map(event => key(event.eventId)));
  const sensations = new Map<string, MomentFeeling>();
  for (const event of history.events) {
    const subject = key(event.eventId), feeling = payload(event)?.feeling;
    if (!topicKeys.has(subject) || !live(event) || typeof feeling !== 'string' || !feeling.trim()) continue;
    const previous = sensations.get(subject);
    if (!previous || Date.parse(previous.at) < Date.parse(event.occurredAt)) {
      sensations.set(subject, {eventId:event.eventId,at:event.occurredAt,text:'',feeling:feeling.trim().slice(0,200)});
    }
  }
  const reactions = new Map<string, MomentFeeling>();
  for (const event of history.events.filter(event => event.type === 'conversation.assistant' &&
    event.source === 'desktop' && event.causationId && live(event)).sort(byTime)) {
    const origin = events.get(event.causationId!);
    if (!origin || !live(origin)) continue;
    const dragId = origin.type === 'interaction.requested' && payload(origin)?.kind === 'physical' ? payload(origin)?.physicalSourceId : undefined;
    const source = typeof dragId === 'string' ? events.get(dragId) : origin;
    const text = payload(event)?.text;
    if (!source || !physicalMoment(source) || !live(source) || byTime(event, source) < 0 ||
        payload(event)?.silent || typeof text !== 'string' || !text.trim()) continue;
    const subject = key(source.eventId);
    if (!topicKeys.has(subject)) continue;
    reactions.set(subject, {eventId:event.eventId,
      at:event.occurredAt, text:'', feeling:text.trim().slice(0,200)});
  }
  return [...thoughts,...physical.flatMap(event => {
    const subject = key(event.eventId);
    const reaction = reactions.get(subject) ?? sensations.get(subject);
    return reaction ? [{...reaction,sourceId:event.eventId}] : [];
  })].sort((a,b) => Date.parse(a.at) - Date.parse(b.at));
}

export function selectMomentEvents(history: MomentHistory, sources: ReadonlyMap<string, string>, now: number): LifeEvent[] {
  if (!sources.size) return [];
  const today = hongKongDay.format(now);
  const bursts = collisionBursts(history.events, now);
  const seen = new Set<string>();
  const ordered = history.events.filter(event => sources.has(event.eventId)).sort(byTime);
  const eligible = [...ordered].reverse().filter(event => {
    const burst = bursts.get(event.eventId);
    if (!burst) return true;
    if (seen.has(burst)) return false;
    seen.add(burst);
    return true;
  });
  const reserved = new Set(eligible.filter(event => thoughtFeeling(event) && happenedToday(event, now, today)).slice(0,2));
  for (const kind of ['drag','collision'] as const) {
    const latest = eligible.find(event => physicalMoment(event) === kind);
    if (latest) reserved.add(latest);
  }
  const recent = eligible.filter(event => !reserved.has(event)).slice(0,6 - reserved.size);
  const selected = new Set([...reserved, ...recent]);
  return ordered.filter(event => selected.has(event));
}

export function momentCooldownReason(history: MomentHistory, now: number): string | null {
  const withinCooldown = history.events.some(event => event.type === momentEventType &&
    now - Date.parse(event.occurredAt) < momentCooldown);
  return withinCooldown ? '距离上一条说说还不足两分钟，稍后可以继续分享' : null;
}

export function momentSources(history: MomentHistory, now: number): Map<string, string> {
  const sources = new Map<string, string>();
  if (momentCooldownReason(history, now)) return sources;
  const events = new Map(history.events.map(event => [event.eventId, event]));
  const published = history.events.filter(event => event.type === momentEventType);
  const presence = presenceTimeline(history);
  const bursts = collisionBursts(history.events, now);
  const burstKey = (id: string) => bursts.get(id) ?? id;

  const used = new Set(published.flatMap(event => linkedSources(event).flatMap(id => {
    const source = events.get(id);
    return source ? [...matterIds(source, events)] : [id];
  })).map(burstKey));
  for (const event of history.events) {
    const age = now - Date.parse(event.occurredAt);
    if (!(age >= 0 && age <= 24 * hour)) continue;
    const label = sourceLabel(event, events, presence);
    if (!label) continue;
    const related = matterIds(event, events);
    if ([...related].some(id => used.has(burstKey(id)) || Object.hasOwn(history.invalidSources, id) ||
        (events.get(id)?.type === 'self.thought' && Object.hasOwn(history.invalidSources, 'memory:'+id)))) continue;
    if (event.type === 'self.thought' && [...related].some(id => !events.has(id))) continue;
    const context = event.type === 'self.thought'
      ? [...related].filter(id => id !== event.eventId).map(id => {
          const origin = events.get(id);
          if (origin?.type === 'wallet') return '爸爸调整了饭钱';
          return origin && origin.type !== 'self.thought' ? sourceLabel(origin, events, presence) : null;
        }).find(Boolean) ?? label
      : label;
    sources.set(event.eventId, context);
  }
  return sources;
}

export function recordedMoments(history: MomentHistory & Pick<LifeState, 'memories'>) {
  const ids = new Set([...history.events.map(event => event.eventId), ...history.memories.filter(memory => memory.valid).map(memory => memory.id)]);
  return history.events.flatMap(event => {
    if (event.type !== momentEventType || Object.hasOwn(history.invalidSources, event.eventId)) return [];
    const source = linkedSources(event);
    const data = payload(event);
    if (!source.length || source.some(id => !ids.has(id) || Object.hasOwn(history.invalidSources, id)) ||
        typeof data?.text !== 'string' || typeof data.context !== 'string') return [];
    return [{id:event.eventId, at:event.occurredAt, text:data.text, context:data.context, sourceIds:[event.eventId, ...source]}];
  }).sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
}

export function readMoments(history: MomentHistory & Pick<LifeState, 'memories'>) {
  return recordedMoments(history).map(({sourceIds, ...moment}) => moment);
}
