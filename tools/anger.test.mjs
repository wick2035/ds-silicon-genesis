import test from 'node:test';
import assert from 'node:assert/strict';
import {advanceHumanity, createHumanity, reactConversationAnger, reactHumanity} from '../vendor/dsh-pet/src/host/humanity.mjs';
import {CompanionStore} from '../vendor/pet-plugins/behavior/core.mjs';
import {CanonicalChat} from '../dist/host/chat-service.js';
import {projectBody} from '../dist/host/body-projection.js';

const start = Date.parse('2026-12-07T00:15:00+08:00');
const anger = state => state.emotions.anger;
const thrown = speed => ({edge:'floor', origin:'user-throw', speed});

test('direct insults, threats and apologies affect anger according to the strongest cue', () => {
  const fresh = createHumanity(start);
  const irritated = reactConversationAnger(fresh, '你就是个废物，滚开。', start);
  assert.equal(anger(irritated), 5 + 14 * 85 / 90);
  const threatened = reactConversationAnger(fresh, '抱歉，你没用，再这样我会把你打哭。', start);
  assert.equal(anger(threatened), 5 + 26 * 85 / 90);
  assert.equal(anger(reactConversationAnger(threatened, '抱歉我不会再揍你了。', start)), anger(threatened) - 8);
  assert.equal(anger(fresh), 5);
  assert.deepEqual(threatened.stats, fresh.stats);
});

test('quotes, indirect speech, negation, playful nicknames and other targets are neutral', () => {
  const fresh = createHumanity(start);
  for (const message of [
    '她说「你是废物，我会揍你」。', '别人说，你是废物。', '我听到他威胁说要打你。',
    '我不是说你没用。你不是废物，我不打你。', '我不会把你打哭。', '我会让你不疼，也会帮你减轻疼痛。',
    '大肥鱼，今天想吃什么？', '你这只小笨蛋，逗你玩。', '要揍你啦，开玩笑的。',
    '我讨厌你爸爸的话。', '我会打你爸爸。', '我给你打个电话，打一声招呼。',
    '> 你是废物\n这句话太过分了。', '“对不起”这三个字怎么写？',
  ]) assert.equal(reactConversationAnger(fresh, message, start), fresh, message);
});

test('successive knocks and throws build anger, and escalation can reach strong anger while still in pain', () => {
  let state = createHumanity(start);
  for (const [ms, event, detail] of [
    [0, 'collision', thrown(3300)], [500, 'knock', {count:6}],
    [1300, 'collision', thrown(1145)], [1900, 'knock', {count:3}],
    [2700, 'collision', thrown(1012)], [3800, 'knock', {count:3}],
  ]) state = reactHumanity(state, event, start + ms, detail);
  assert.ok(anger(state) >= 50 && anger(state) <= 70, `physical ${anger(state)}`);
  state = reactConversationAnger(state, '我会让你一直疼。', start + 45_000);
  state = reactConversationAnger(state, '再告状我就收拾你。', start + 95_000);
  assert.ok(anger(state) >= 70 && anger(state) <= 90, `escalated ${anger(state)}`);
  assert.ok(state.stats.pain > 20 && state.emotions.fear > 15);
  assert.ok(anger(advanceHumanity(state, start + 695_000)) < 50);
});

test('a throw does not count each bounce as a new incident, and small or unexplained bumps stay mild', () => {
  const fresh = createHumanity(start);
  const first = reactHumanity(fresh, 'collision', start, thrown(2200));
  const bounce = reactHumanity(first, 'collision', start + 300, thrown(2200));
  assert.equal(anger(bounce), anger(advanceHumanity(first, start + 300)));
  assert.ok(bounce.stats.pain > advanceHumanity(first, start + 300).stats.pain);
  const later = reactHumanity(bounce, 'collision', start + 1200, thrown(2200));
  assert.ok(anger(later) > anger(bounce) + 10);
  assert.ok(anger(reactHumanity(fresh, 'collision', start, thrown(420))) < 7);
  assert.ok(anger(reactHumanity(fresh, 'collision', start, {...thrown(2200), origin:'unknown'})) < 7);
});

test('legacy anger above a steady pressure baseline has a ten-minute half-life', () => {
  const legacy = createHumanity(start);
  legacy.stats.stress = 0;
  legacy.emotions.anger = 95;
  assert.equal(anger(reactConversationAnger(legacy, '我会揍你。', start)), 95);
  assert.ok(Math.abs(anger(advanceHumanity(legacy, start + 600_000)) - 49) < 1e-8);
});

function chatFixture(events, {failModel = false} = {}) {
  const legacyStore = Object.create(CompanionStore.prototype);
  Object.assign(legacyStore, {data:{version:2, pets:{}}, loaded:true, clock:Date.now, save(){}, load(){}});
  const legacy = legacyStore.read('main');
  legacy.wallet.balance = 500;
  let saved = {petId:'main', version:0, legacy, humanity:createHumanity(), life:{events, actions:[], receipts:[],
    invalidSources:{}, relationships:[], constraints:{permissions:[]}, memories:[], commitments:[], goals:[],
    legacyContext:{personaDescription:'大肥鱼'}}};
  const signal = new AbortController().signal;
  const gate = {signal, run:(_id, operation) => operation()};
  const project = envelope => ({...envelope.life, ...projectBody(envelope)});
  const reader = {loadEnvelope:async () => structuredClone(saved), load:async () => project(saved),
    projectEnvelope:project, projectChatEnvelope:project};
  const uow = {async applyCurrent(_id, change) {
    const draft = structuredClone(saved);
    change(draft);
    draft.version++;
    saved = draft;
  }};
  const prompts = [];
  const model = {agentDefaultModel:{currentSelection:() => ({provider:'test', model:'test'})}, llm:{
    async *stream(options) {
      prompts.push(options);
      if (failModel) throw Error('模型服务失败');
      yield {type:'text', text:'我想先待一会儿。'};
    },
  }};
  const chat = new CanonicalChat(reader, gate, uow, {runAs:(_id, _kind, operation) => operation()}, model, async () => []);
  return {chat, prompts, signal, state:() => saved};
}

test('desktop emotion is committed once and visible to the same turn even when the model fails', async () => {
  for (const failModel of [false, true]) {
    const {chat, prompts, signal, state} = chatFixture([], {failModel});
    const turn = {requestId:'desktop-threat', petId:'main', channel:'desktop', actorId:'dad', text:'我会揍你。'};
    const first = chat.turn(turn, signal);
    if (failModel) await assert.rejects(first, /模型服务失败/);
    else assert.equal(await first, '我想先待一会儿。');
    const committed = anger(state().humanity);
    assert.ok(committed > 28 && committed < 31);
    assert.equal(anger(prompts[0].embodiedSnapshot.humanity), committed);
    assert.match(prompts[0].system, new RegExp(`"anger":${committed}`));
    if (failModel) await assert.rejects(chat.turn(turn, signal), /对话未完成/);
    else assert.equal(await chat.turn(turn, signal), '我想先待一会儿。');
    assert.equal(anger(state().humanity), committed);
    assert.equal(prompts.length, 1);
    assert.equal(state().life.events.filter(event => event.type === 'conversation.user').length, 1);
  }
});

test('QQ applies anger to authenticated private speech, with group speech excluded', async () => {
  const at = new Date().toISOString();
  const text = '你真没用。';
  const source = {eventId:'qq-source', petId:'main', type:'social.message', source:'qq', actorId:'dad',
    occurredAt:at, receivedAt:at, evidenceLevel:'observed'};
  for (const scene of ['c2c', 'group']) {
    const {chat, signal, state} = chatFixture([{...source, payload:{scene, groupId:'1', text}}]);
    await chat.qqTurn({petId:'main', scene, messages:[{eventId:source.eventId, text, isOwner:true}]}, signal);
    if (scene === 'c2c') assert.ok(anger(state().humanity) > 17);
    else assert.equal(anger(state().humanity), 5);
  }
});
