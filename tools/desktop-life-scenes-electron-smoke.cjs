'use strict';

const {app, BrowserWindow, ipcMain} = require('electron');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const {setTimeout: delay} = require('node:timers/promises');
const ts = require('typescript');

const vendor = path.join(__dirname, '..', 'vendor', 'dsh-pet');
const helper = path.join(vendor, 'runtime', 'electron-helper');
const assets = path.join(vendor, 'assets');
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'silicon-life-scenes-smoke-'));
const config = ts.parseConfigFileTextToJson('config.jsonc', fs.readFileSync(path.join(assets, 'config.jsonc'), 'utf8')).config;
config.pets = [{ ...config.pets[0], id: 'main', size: 280, display: 'desktop', fixedEnabled: true }];
config.animationWeights = { idle: 100, turn: 0, move: 0 };
const body = { phase: 'well', mobility: 1 };
const calm = { key: 'calm', needs: {}, pace: 1, emotions: {} };
const world = { body, affect: calm, actions: { rest: ['待机疲惫'], drink: ['喝水'], daze: ['碎碎念-发呆碎碎念'], run: ['开心小跑'], pickup: ['原地重力下蹲压缩'] },
  confirmedSleep: false, sleeping: false, questions: [] };
const coin = { id: 'fixture-coin', x: .4, y: .7, ts: 0, surface: 'desktop' };
const receipts = [];
let sleepingReports = 0, wakeReports = 0, releaseWake, holdWake = false;
let balancePercent = 0, failedAsset, idleSince = Date.now() - 16000;
let coins = [coin], tokenVersion = 1, win;
let inputRegions, worksiteDrops = 0;

app.setPath('userData', profile);
process.env.SILICON_HELPER_EPOCH = 'b'.repeat(32);
app.disableHardwareAcceleration();
if (process.platform === 'win32') app.commandLine.appendSwitch('disable-gpu-sandbox');

function json(res, value) {
  res.writeHead(200, {'Content-Type': 'application/json'});
  res.end(JSON.stringify(value));
}

function media(req, res, file) {
  const size = fs.statSync(file).size;
  const [, first, last] = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range ?? '') ?? [];
  const start = first ? Number(first) : 0;
  const end = last ? Math.min(Number(last), size - 1) : size - 1;
  const headers = {'Content-Type': 'video/webm', 'Content-Length': end - start + 1, 'Accept-Ranges': 'bytes'};
  if (first) headers['Content-Range'] = `bytes ${start}-${end}/${size}`;
  res.writeHead(first ? 206 : 200, headers);
  const stream = fs.createReadStream(file, {start, end});
  res.on('close', () => stream.destroy());
  stream.pipe(res);
}

const server = http.createServer((req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  if (req.method === 'OPTIONS') { res.writeHead(204).end(); return; }
  const url = new URL(req.url, 'http://127.0.0.1');
  const route = url.pathname.replace('/dsh-pet-7340/', '');
  if (route === 'config') return json(res, {main: config});
  if (route === 'state') return json(res, {counter: 0, sections: {}, pets: {}});
  if (route === 'humanity/state') return json(res, {ok: true, state: {body, stats: {energy: 75, stamina: 80, pain: 0}}});
  if (route === 'humanity/companion/world') return json(res, {ok: true, world});
  if (route === 'humanity/companion/tokens') return json(res, {ok: true, tokens: {coins, balance: 200, version: tokenVersion}});
  if (route === 'balance') return json(res, {ok: true, provider: 'fixture', shape: 'custom', custom: {percent: balancePercent, views: []}});
  if (['humanity/begging.png', 'humanity/bowl.png'].includes(route)) {
    res.writeHead(200, {'Content-Type': 'image/png'});
    return res.end(fs.readFileSync(path.join(assets, 'rice-' + path.basename(route))));
  }
  if (route.startsWith('thumb/main/')) {
    const clip = decodeURIComponent(route.slice('thumb/main/'.length));
    const file = path.join(assets, 'webm', clip);
    if (clip === path.basename(clip) && clip !== failedAsset && fs.existsSync(file)) return media(req, res, file);
    res.writeHead(404).end();
    return;
  }
  return json(res, {ok: true});
});

const run = code => win.webContents.executeJavaScript(code);
const current = () => run(`(() => {
  const s = sprites[0];
  const v = s && (s.front === 0 ? s.videoA : s.videoB);
  return s && {anim:s.anim, pending:!!s.pending, playing:!!v && !v.paused && v.videoWidth===640 && v.currentTime>0,
    scene:s.lifeScene?.kind, sleeping:!!s.sleeping};
})()`);

async function waitFor(check, label) {
  for (let attempt = 0; attempt < 180; attempt++) {
    if (await check()) return;
    await delay(40);
  }
  throw Error(`${label} (${JSON.stringify(await current())})`);
}

async function playing(clip) {
  await waitFor(async () => {
    const state = await current();
    return state?.anim === clip && !state.pending && state.playing;
  }, `等待播放 ${clip}`);
}

async function finish() {
  await run(`(() => {
    const s = sprites[0], video = s.front === 0 ? s.videoA : s.videoB;
    video.currentTime = video.duration - .15;
  })()`);
}

async function tap() {
  await run(`(() => {
    const s = sprites[0], r = s.hit.getBoundingClientRect();
    const pointer = {bubbles:true, pointerId:3, button:0, clientX:r.x+r.width/2, clientY:r.y+r.height/2, screenX:100, screenY:100};
    s.hit.dispatchEvent(new PointerEvent('pointerdown', pointer));
    s.hit.dispatchEvent(new PointerEvent('pointerup', pointer));
    s.hit.dispatchEvent(new MouseEvent('click', pointer));
  })()`);
  idleSince = Date.now();
}

async function wake() {
  await run(`sprites[0].postSleepAction('sleep')`);
  await playing('睡觉-开始');
  await finish();
  await playing('睡觉-循环');
  await waitFor(() => world.confirmedSleep, '入睡回执');
  await run(`sprites[0].postSleepAction('wake')`);
  await playing('睡觉-起来');
  await finish();
}

async function capture(name) {
  const output = process.env.SILICON_SCENE_SMOKE_CAPTURE;
  if (!output) return;
  const painted = await run(`(() => {
    const s = sprites[0], video = s.front === 0 ? s.videoA : s.videoB;
    return new Promise(resolve => {
      let frame;
      const timer = setTimeout(() => { video.cancelVideoFrameCallback(frame); resolve(false); }, 8500);
      const waitForFrame = (_now, info) => {
        if (info.mediaTime < 5) { frame = video.requestVideoFrameCallback(waitForFrame); return; }
        clearTimeout(timer);
        video.pause();
        requestAnimationFrame(() => resolve(true));
      };
      frame = video.requestVideoFrameCallback(waitForFrame);
    });
  })()`);
  assert.equal(painted, true, `未能截取 ${name} 的视频帧`);
  await delay(240);
  fs.writeFileSync(path.join(output, name + '.png'), (await win.webContents.capturePage()).toPNG());
  await run(`(() => { const s = sprites[0]; return (s.front === 0 ? s.videoA : s.videoB).play(); })()`);
}

const safety = setTimeout(() => { console.error('Desktop life scenes smoke timed out'); app.exit(1); }, 65000);

app.whenReady().then(async () => {
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  ipcMain.on('pet:input-regions', (_event, input) => { inputRegions = input; });
  ipcMain.handle('pet:drop-worksite', () => { worksiteDrops++; return {entered: false}; });
  ipcMain.handle('pet:motion-ready', () => Date.now() - idleSince >= 120000);
  ipcMain.handle('pet:desktop-idle', () => {
    const sampledAt = Date.now();
    return {seconds: Math.floor((sampledAt - idleSince) / 1000), sampledAt};
  });
  ipcMain.handle('pet:interaction', async (_event, input) => {
    if (input.kind === 'sleep') {
      sleepingReports++;
      world.confirmedSleep = world.sleeping = true;
    }
    if (input.kind === 'wake') {
      wakeReports++;
      if (holdWake) await new Promise(resolve => { releaseWake = resolve; });
      world.confirmedSleep = world.sleeping = false;
    }
    return {ok: true};
  });
  ipcMain.handle('pet:action-receipt', (_event, receipt) => {
    receipts.push(receipt);
    if (receipt.status !== 'playing') world.command = null;
    if (receipt.coinId && receipt.status === 'completed') { coins = []; tokenVersion++; }
    return {ok: true};
  });
  win = new BrowserWindow({show: false, width: 850, height: 640, frame: false, transparent: true,
    webPreferences: {preload: path.join(helper, 'preload.js'), sandbox: false, backgroundThrottling: false}});
  await win.loadFile(path.join(helper, 'index.html'), {query: {
    configUrl: `http://127.0.0.1:${server.address().port}/dsh-pet-7340/config`,
    workAreaW: '850', workAreaH: '640', fixedDesktopCanvas: '1',
  }});
  await playing('待机呼吸休闲');
  console.log('Production desktop renderer is playing.');
  // Wait for the production world poll before driving a normal menu wake.
  await waitFor(() => run('!!sprites[0].affectWorld'), '身体快照');
  await tap();
  await playing('点击回应-元气挥手');
  await finish();
  await playing('待机呼吸休闲');
  idleSince = Date.now() - 16000;
  holdWake = true;
  await wake();
  await waitFor(() => releaseWake, '醒来回执已送达');
  assert.equal((await current()).scene, 'wake');
  assert.equal((await current()).anim, '睡觉-起来');
  holdWake = false;
  releaseWake();
  await playing('超大伸懒腰');
  await capture('stretch');
  await finish();
  await playing('晨间刷牙');
  await capture('brush');
  await finish();
  await playing('待机呼吸休闲');
  console.log('Wake receipt, stretch and brushing verified.');

  await wake();
  await playing('超大伸懒腰');
  idleSince = Date.now();
  await finish();
  await playing('待机呼吸休闲');
  assert.equal(wakeReports, 2);

  await wake();
  await playing('超大伸懒腰');
  win.webContents.send('pet:life-visibility', false);
  await waitFor(() => run('sprites[0].lifeWindowVisible === false && !sprites[0].lifeScene'), '切换地点取消续段');
  win.webContents.send('pet:life-visibility', true);
  await playing('待机呼吸休闲');

  failedAsset = '超大伸懒腰.webm';
  await wake();
  await waitFor(() => wakeReports === 4, '素材失败场景的醒来回执');
  await playing('待机呼吸休闲');
  assert.equal((await current()).scene, undefined);
  failedAsset = undefined;

  world.affect = {...calm, key: 'tired', needs: {rest: 55}, idleAction: 'rest'};
  idleSince = Date.now() - 130000;
  await playing('原地小憩沉眠');
  await capture('doze');
  await tap();
  await playing('打瞌睡被惊醒');
  assert.equal(sleepingReports, 4, '小憩没有睡眠回执');
  assert.equal(wakeReports, 4, '惊醒没有醒来回执');
  world.affect = calm;
  await finish();
  await playing('待机呼吸休闲');

  for (const priorityCare of [true, false]) {
    const id = priorityCare ? 'manual-drink' : 'self-drink';
    const hasBowl = () => run("sprites[0].painStage.classList.contains('has-begging-art') && !sprites[0].riceProp?.hidden");
    if (priorityCare) {
      await run("sprites[0].showRiceProp('bowl')");
      await waitFor(hasBowl, '喝水前已显示饭碗');
    }
    world.command = {id, actionId: id, itemId: 'water', source: 'silicon-eat', priorityCare,
      index: 0, status: 'queued', surface: 'desktop', expires: Date.now() + 30000, steps: [{action: 'drink'}]};
    await playing('喝水');
    await waitFor(() => receipts.some(receipt => receipt.id === id && receipt.status === 'playing'), '喝水开始回执');
    if (!priorityCare) {
      await run("sprites[0].showInnerThought('想起了那碗白饭')");
      await waitFor(hasBowl, '喝水时收到饭碗提示');
    }
    const ending = await run(`(() => {
      const s = sprites[0], video = s.front === 0 ? s.videoA : s.videoB;
      return new Promise(resolve => {
        video.addEventListener('ended', () => resolve({anim: s.anim, seconds: video.currentTime,
          video: getComputedStyle(video).opacity, bowl: getComputedStyle(s.riceProp).visibility}), {once:true});
      });
    })()`);
    assert.deepEqual(ending, {anim: '喝水', seconds: 3.8, video: '1', bowl: 'hidden'}, `${id} 收尾帧应完整可见`);
    await waitFor(() => receipts.some(receipt => receipt.id === id && receipt.status === 'completed' && receipt.played), '喝水完成回执');
    await waitFor(() => run("getComputedStyle(sprites[0].riceProp).visibility === 'visible'"), '喝水后恢复饭碗');
    await run('sprites[0].hideRiceProp()');
    await playing('待机呼吸休闲');
  }

  world.command = {id: 'pickup', actionId: 'pickup', coinId: coin.id, source: 'tokens', index: 1, status: 'queued',
    surface: 'desktop', expires: Date.now() + 30000, coin, steps: [{action: 'walk'}, {action: 'pickup'}]};
  await playing('原地重力下蹲压缩');
  await waitFor(() => receipts.some(receipt => receipt.id === 'pickup' && receipt.status === 'playing'), '拾取开始回执');
  await finish();
  await playing('吃Token');
  assert.ok(receipts.some(receipt => receipt.id === 'pickup' && receipt.status === 'completed' && receipt.played));
  await finish();
  await playing('待机呼吸休闲');

  const issueActivity = (id, action, target) => {
    world.command = { id, actionId:id, index:0, surface:'desktop', source:'silicon-walk', status:'queued',
      expires:Date.now()+30000, steps:[{action,...(target?{target}:{})}] };
  };
  const isDazing = () => run(`sprites[0].bubbleSlot === 'daze' && sprites[0].bubble.textContent === '发呆中' &&
    sprites[0].bubble.classList.contains('is-on') && !sprites[0].bubble.classList.contains('is-clickable')`);
  issueActivity('daze-complete','daze');
  await playing('碎碎念-发呆碎碎念');
  await waitFor(isDazing,'已显示发呆气泡');
  await finish();
  await waitFor(() => receipts.some(receipt => receipt.id === 'daze-complete' &&
    receipt.status === 'completed' && receipt.dazeVisible && receipt.distance === 0), '发呆完整播放后回执');
  assert.equal(await isDazing(),false);

  issueActivity('daze-interrupt','daze');
  await playing('碎碎念-发呆碎碎念');
  await waitFor(isDazing,'打断前显示发呆气泡');
  await tap();
  await waitFor(() => receipts.some(receipt => receipt.id === 'daze-interrupt' && receipt.status === 'interrupted'), '摸头打断发呆');
  assert.equal(await isDazing(),false);

  idleSince=Date.now()-121000;
  issueActivity('warmup','run','left');
  await playing('开心小跑');
  await waitFor(() => receipts.some(receipt => receipt.id === 'warmup' && receipt.status === 'playing'), '小跑开始回执');
  await finish();
  await waitFor(() => receipts.some(receipt => receipt.id === 'warmup' &&
    receipt.status === 'completed' && receipt.activity === 'run' && receipt.distance >= 8), '小跑播放和实际位移');

  issueActivity('warmup-interrupt','run','right');
  await waitFor(() => receipts.some(receipt => receipt.id === 'warmup-interrupt' &&
    receipt.status === 'playing'), '等待第二次小跑开始');
  idleSince=Date.now();
  await waitFor(() => receipts.some(receipt => receipt.id === 'warmup-interrupt' &&
    receipt.status === 'interrupted'), '恢复操作打断小跑');
  await waitFor(() => run('!sprites[0].lifeSceneBlocked()'), '桌面处理完最后一次运动回执');
  console.log('Daze bubble, touch interruption, run distance and resumed input verified.');

  const balanceStages = config.animations.events.balance;
  for (const [index, percent] of [0, 20, 40, 60, 80, 100].entries()) {
    balancePercent = percent;
    await run(`sprites[0].showBalanceFromMenu()`);
    await playing(balanceStages[index]);
    await finish();
    await playing('待机呼吸休闲');
  }
  const workStages = config.animations.events.workStatus;
  for (const [index, state] of ['thinking', 'working', 'result', 'waiting', 'success', 'error'].entries()) {
    await run(`applyWorkStatusLeaf({data:{state:${JSON.stringify(state)}}})`);
    await playing(workStages[index]);
  }
  await run(`applyWorkStatusLeaf({data:{state:null}})`);
  await finish();
  await playing('待机呼吸休闲');

  const whispers = new Set(config.animations.events.whisper);
  for (let index = 0; index < 3; index++) {
    await run(`applySayLeaf('main',{data:{text:'本鱼在想事情',companionWhisper:true}})`);
    await waitFor(async () => {
      const state = await current();
      return whispers.has(state.anim) && !state.pending && state.playing;
    }, '碎碎念轮播');
    whispers.delete((await current()).anim);
    await finish();
    await playing('待机呼吸休闲');
  }
  assert.equal(whispers.size, 0);

  const collapseArt = () => run(`(() => {
    const pose = document.querySelector('.pet-collapse');
    const image = pose.querySelector('img');
    const sprite = sprites[0];
    return getComputedStyle(image).visibility === 'visible' && image.naturalWidth > 0 && image.getBoundingClientRect().width > 0 &&
      !sprite.sleeping && !sprite.restAction && [sprite.videoA, sprite.videoB].every(video =>
        video.paused && getComputedStyle(video).visibility === 'hidden');
  })()`);
  world.confirmedSleep = world.sleeping = true;
  await playing('睡觉-循环');
  const oldSleepReports = sleepingReports, oldWakeReports = wakeReports;
  world.unconscious = true;
  world.confirmedSleep = world.sleeping = false;
  await waitFor(collapseArt, '昏迷姿势已替换睡眠视频');
  assert.ok(await run(`document.querySelector('.pet-collapse img').getAnimations().some(animation =>
    animation.animationName === 'pet-shallow-breath')`));
  await run(`sprites[0].postSleepAction('sleep'); sprites[0].postSleepAction('wake')`);
  assert.ok(await collapseArt());
  win.webContents.debugger.attach();
  if (process.env.SILICON_COLLAPSE_CAPTURE) {
    await delay(400);
    const clip = await run(`(() => {
      const {x, y, width, height} = document.querySelector('.pet-collapse').getBoundingClientRect();
      return {x: x - 12, y: y - 12, width: width + 24, height: height + 24, scale: 1};
    })()`);
    const {data} = await win.webContents.debugger.sendCommand('Page.captureScreenshot', {clip});
    fs.writeFileSync(process.env.SILICON_COLLAPSE_CAPTURE, Buffer.from(data, 'base64'));
  }
  await waitFor(() => inputRegions?.body, '已上报侧躺姿势的命中区');
  await run(`Promise.all(document.querySelector('.pet-collapse').getAnimations().map(animation => animation.finished))`);
  const grip = await run(`(() => {
    const s = sprites[0];
    const r = document.querySelector('.pet-collapse img').getBoundingClientRect();
    const x = Math.round(r.left + r.width * .14), y = Math.round(r.top + r.height * .65);
    const target = document.elementFromPoint(x, y);
    const outsideStandingBox = x < s.winOffset.x + s.hitRect.x;
    return {x, y, hit:target === s.hit, target:target?.className, outsideStandingBox, start:s.pos};
  })()`);
  assert.ok(grip.hit && grip.outsideStandingBox, `侧躺时可抓住原站立命中区以外的头发 (${JSON.stringify(grip)})`);
  const pointer = (type, x, y, buttons) => run(`(() => {
    const target = ${type === 'pointerdown' ? `document.elementFromPoint(${grip.x}, ${grip.y})` : 'sprites[0].hit'};
    target.dispatchEvent(new PointerEvent(${JSON.stringify(type)}, {
      bubbles: true, pointerId: 4, button: 0, buttons: ${buttons},
      clientX: ${x}, clientY: ${y}, screenX: toScreen(${x}), screenY: toScreen(${y}),
    }));
  })()`);
  await pointer('pointerdown', grip.x, grip.y, 1);
  assert.ok(await run(`sprites[0].dragState.active && sprites[0].dragState.placeOnly`));
  await pointer('pointermove', grip.x - 94, grip.y - 48, 1);
  await waitFor(() => run(`sprites[0].pos.x < ${grip.start.x - 55} && sprites[0].pos.y < ${grip.start.y - 25}`), '昏迷的桌宠跟随鼠标移动');
  await pointer('pointerup', grip.x - 94, grip.y - 48, 0);
  const placement = () => run(`(() => {
    const s = sprites[0];
    return {x:s.pos.x, y:s.pos.y, active:s.dragState.active, thrown:s.throwRef !== null};
  })()`);
  const placed = await placement();
  await delay(300);
  assert.deepEqual(await placement(), placed);
  assert.equal(placed.active || placed.thrown, false);
  assert.equal(worksiteDrops, 0);
  assert.ok(await collapseArt());
  world.unconscious = false;
  await playing('待机呼吸休闲');
  assert.equal(await collapseArt(), false);
  assert.equal(inputRegions?.body, undefined);
  assert.equal(sleepingReports, oldSleepReports);
  assert.equal(wakeReports, oldWakeReports);

  await win.webContents.debugger.sendCommand('Emulation.setEmulatedMedia', {
    features: [{name: 'prefers-reduced-motion', value: 'reduce'}],
  });
  await waitFor(() => run(`matchMedia('(prefers-reduced-motion: reduce)').matches`), '减少动态效果');
  world.unconscious = true;
  await waitFor(collapseArt, '减少动态效果时仍显示昏迷姿势');
  assert.equal(await run(`document.querySelector('.pet-collapse').getAnimations({subtree:true}).length`), 0);
  world.unconscious = false;
  await playing('待机呼吸休闲');
  await wake();
  await playing('待机呼吸休闲');
  assert.equal((await current()).scene, undefined);
  win.webContents.debugger.detach();
  console.log('Desktop life scenes played real WebM in the production Electron renderer.');
}).then(() => finishRun(0)).catch(error => {
  console.error(error);
  finishRun(1);
});

function finishRun(status) {
  clearTimeout(safety);
  win?.destroy();
  server.close();
  server.closeAllConnections();
  app.exit(status);
}
