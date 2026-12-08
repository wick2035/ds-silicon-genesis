import assert from 'node:assert/strict';
import {readFile, readdir} from 'node:fs/promises';
import test from 'node:test';
import vm from 'node:vm';
import ts from 'typescript';
import {projectLegacySnapshot} from '../dist/host/legacy-snapshot.js';
import {isPresentationRoute} from '../dist/host/visual-routes.js';
import {createHumanity} from '../vendor/dsh-pet/src/host/humanity.mjs';

const assets = new URL('../vendor/dsh-pet/assets/', import.meta.url);
const helper = new URL('../vendor/dsh-pet/runtime/electron-helper/', import.meta.url);
const source = await readFile(new URL('sprite/life-scenes.js', helper), 'utf8');
const config = ts.parseConfigFileTextToJson('config.jsonc', await readFile(new URL('config.jsonc', assets), 'utf8')).config;
const {animations} = config;
const calendar = (date, time = '19:00') => scenes.calendar(Date.parse(`${date}T${time}:00+08:00`));
class PetSprite {}
const scenes = vm.runInNewContext(`${source}\ndesktopLifeScenes`, {PetSprite});

test('116 段 WebM 均可通过正常桌面场景触发', async () => {
  const actual = (await readdir(new URL('webm/', assets))).filter(file => file.endsWith('.webm')).map(file => file.slice(0, -5));
  const {world} = projectLegacySnapshot({legacy: {}, humanity: createHumanity(), life: {constraints: {}}});
  const used = new Set([
    ...animations.idle, ...animations.turn, ...animations.drag, ...animations.moves.actions.map(action => action.name),
    ...animations.sleep.flatMap(set => [...set.start, ...set.loop, ...set.end]),
    ...['balance', 'whisper', 'workStatus'].flatMap(key => animations.events[key].flat()),
    ...['pet', 'soothe', 'happy', 'drink', 'rest', 'approach', 'beg', 'eat'].map(key => world.actions[key][0]),
    '点击回应-傲娇生气', '吃白饭', animations.baifan[1],
    scenes.stretch, scenes.brush, scenes.doze, scenes.startled, scenes.wave, scenes.token,
    ...scenes.leisure(animations.categories, 'left'),
  ]);
  for (let now = Date.parse('2026-01-01T00:00:00+08:00'); now < Date.parse('2027-01-01T00:00:00+08:00'); now += 3600000) {
    const time = scenes.calendar(now);
    for (const clip of [...time.holiday, ...time.meal, ...time.snack, ...time.season]) used.add(clip);
  }
  assert.deepEqual(actual.filter(clip => !used.has(clip)), [], '没有触发场景的素材');
  assert.deepEqual([...used].filter(clip => !actual.includes(clip)), [], '找不到源文件的场景');
  assert.equal(actual.length, 116);
});

test('餐点按香港时间切换，节令区分阴历、闰月和四季', () => {
  const cases = [['05:59', null], ['06:00', '吃早餐'], ['10:59', '吃早餐'], ['11:00', '吃午餐'],
    ['13:59', '吃午餐'], ['14:00', null], ['16:59', null], ['17:00', '吃晚餐'], ['20:59', '吃晚餐'], ['21:00', null]];
  for (const [time, clip] of cases) assert.equal(calendar('2026-04-21', time).meal[0] ?? null, clip, time);
  assert.ok(calendar('2026-04-21', '14:00').snack.includes('吃饭团'));
  assert.deepEqual([...calendar('2026-04-21', '17:00').snack], []);
  assert.ok(calendar('2026-02-17').holiday.includes('舞狮头'));
  assert.ok(calendar('2026-03-03').holiday.includes('吃汤圆'));
  assert.ok(calendar('2026-04-05').holiday.includes('吃青团'));
  assert.ok(calendar('2026-06-19').holiday.includes('吃粽子'));
  assert.ok(calendar('2026-09-25').holiday.includes('中秋赏月吃月饼'));
  assert.ok(calendar('2026-10-31').holiday.includes('萌化小幽灵'));
  assert.ok(calendar('2026-12-25').holiday.includes('装点圣诞树'));
  assert.ok(calendar('2025-08-29').holiday.includes('穿针乞巧'));
  assert.deepEqual([...calendar('2028-06-27').holiday], [], '闰五月初五不重播端午');
  for (const [date, clip] of [['2026-03-01', '放风筝'], ['2026-06-01', '摇扇纳凉'],
    ['2026-09-01', '被落叶淹没'], ['2026-12-01', '堆雪人']]) assert.ok(calendar(date).season.includes(clip));
});

test('普通动画池保留带字片段的朝向限制，轮完再重复', () => {
  const played = new Set();
  const left = scenes.leisure(animations.categories, 'left');
  const right = scenes.leisure(animations.categories, 'right');
  assert.ok(left.includes('深度思考碎碎念'));
  assert.ok(!right.includes('深度思考碎碎念'));
  for (const scene of ['晨间刷牙', '吃早餐', '吃白饭', '中秋赏月吃月饼', '吃Token']) assert.ok(!left.includes(scene));
  for (let i = 0; i < right.length; i++) {
    const selected = scenes.pickUnplayed(right, played);
    assert.ok(selected);
    assert.ok(!played.has(selected));
    played.add(selected);
  }
  assert.equal(scenes.pickUnplayed(right, played), undefined);
  assert.ok(animations.categories.find(category => category.noMirror).actions.includes(scenes.pickUnplayed(left, played)));
});

test('桌宠世界标记活动中的各渠道对话，工作状态允许通过原端点收起', () => {
  const now = Date.now();
  const state = {legacy: {chatTurns: {turn: {status: 'running', at: now, channel: 'qq'}}}, humanity: createHumanity(now), life: {constraints: {}}};
  assert.equal(projectLegacySnapshot(state, {}, now).world.chatActive, true);
  assert.equal(projectLegacySnapshot(state, {}, now + 120000).world.chatActive, false);
  assert.equal(isPresentationRoute('/dsh-pet-7340/work-status', 'POST'), true);
  assert.equal(isPresentationRoute('/dsh-pet-7340/work-status', 'DELETE'), true);
});

test('前台点播实际结束时照常确认，后台换片期间不推进自动场景', async () => {
  const playback = await readFile(new URL('sprite/playback.js', helper), 'utf8');
  class Player {}
  vm.runInNewContext(playback, {PetSprite: Player});
  const player = new Player();
  const reports = [];
  player.playback = 'explicit-playback';
  player.reportPlayback = (...args) => reports.push(args);
  player.pending = {gen: 4};
  player.onLifeClipEnded = () => assert.fail('后台素材还在加载');
  player.handleEnded(3);
  assert.deepEqual(reports, [['explicit-playback', 'ended']]);
  assert.equal(player.playback, null);
  assert.equal(player.pending.gen, 4);
});
