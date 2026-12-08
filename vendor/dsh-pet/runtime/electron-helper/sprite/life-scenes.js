'use strict';

// Desktop scenes are presentation only. Sleep, care and pickups retain their own receipts.
const desktopLifeScenes = (() => {
  const stretch = '超大伸懒腰', brush = '晨间刷牙';
  const doze = '原地小憩沉眠', startled = '打瞌睡被惊醒', wave = '点击回应-元气挥手';
  const token = '吃Token';
  const meals = [
    { start: 6, end: 11, clip: '吃早餐' },
    { start: 11, end: 14, clip: '吃午餐' },
    { start: 17, end: 21, clip: '吃晚餐' },
  ];
  const snacks = ['大口吃零食', '偷吃零食被抓住', '吃饭团'];
  const seasons = [
    ['放风筝', '蝴蝶蜜蜂环绕头顶开花'],
    ['摇扇纳凉', '玩水枪', '吃冰淇淋融化', '吃西瓜'],
    ['被落叶淹没', '吃大闸蟹'],
    ['堆雪人', '涮火锅', '吃糖葫芦'],
  ];
  const springFestival = ['收红包', '写福字', '舞狮头', '放烟花', '吃年糕', '吃饺子'];
  const lunarFestivals = {
    '1-15': ['吃汤圆', '放孔明灯'],
    '5-5': ['吃粽子'],
    '7-7': ['穿针乞巧'],
    '7-15': ['放河灯'],
    '8-15': ['中秋赏月吃月饼'],
    '9-9': ['吃重阳糕', '插茱萸赏菊', '吃长寿面'],
    '12-8': ['吃腊八粥'],
  };
  const halloween = ['讨糖南瓜灯', '萌化小幽灵'];
  const qingming = ['吃青团'], christmas = ['装点圣诞树'];
  const reserved = new Set([
    stretch, brush, token, '吃白饭', ...meals.map(meal => meal.clip), ...snacks, ...seasons.flat(),
    ...springFestival, ...Object.values(lunarFestivals).flat(), ...halloween, ...qingming, ...christmas,
  ]);
  const timeZone = 'Asia/Hong_Kong';
  const solar = new Intl.DateTimeFormat('en', {
    timeZone, year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', hourCycle: 'h23',
  });
  const lunar = new Intl.DateTimeFormat('en-u-ca-chinese', { timeZone, month: 'numeric', day: 'numeric' });
  const parts = (clock, now) => Object.fromEntries(clock.formatToParts(now).map(({ type, value }) => [type, value]));

  function calendar(now) {
    const { year, month, day, hour } = parts(solar, now);
    const lunarDate = parts(lunar, now);
    const m = Number(month), d = Number(day), h = Number(hour);
    // Intercalary lunar months have a suffix (e.g. 6bis) and do not repeat festivals.
    const holiday = lunarDate.month === '1' && Number(lunarDate.day) <= 7 ? springFestival
      : lunarFestivals[`${lunarDate.month}-${lunarDate.day}`]
        ?? (m === 4 && d >= 4 && d <= 6 ? qingming
          : m === 10 && d === 31 ? halloween
            : m === 12 && (d === 24 || d === 25) ? christmas : []);
    const meal = meals.find(({ start, end }) => h >= start && h < end);
    return {
      day: `${year}-${month}-${day}`,
      holiday,
      meal: meal ? [meal.clip] : [],
      snack: h >= 14 && h < 17 ? snacks : [],
      season: seasons[(Math.floor(m / 3) + 3) % 4],
    };
  }

  function leisure(categories, facing) {
    return categories.flatMap(category => category.noMirror && facing === 'right'
      ? [] : category.actions.filter(name => !reserved.has(name)));
  }

  function pickUnplayed(pool, played, current) {
    const available = [...new Set(pool)].filter(name => !played.has(name));
    const other = available.filter(name => name !== current);
    const options = other.length ? other : available;
    return options[Math.floor(Math.random() * options.length)];
  }

  return { stretch, brush, doze, startled, wave, token, calendar, leisure, pickUnplayed };
})();

Object.assign(PetSprite.prototype, {
  hasLifeScenes() {
    return window.petBridge?.worksiteOnly && (this.pet.assetRoot || this.pet.id) === 'main';
  },

  reducedLifeMotion() {
    return matchMedia('(prefers-reduced-motion: reduce)').matches;
  },

  lifeSceneBlocked({ wake = false, ambient = false, finishedId } = {}) {
    const world = this.affectWorld;
    const command = world?.command;
    if (!this.hasLifeScenes() || document.hidden || this.lifeWindowVisible === false || this.ac.signal.aborted || this.sleeping || this.frozen ||
      this.unconscious || this.bodyProtected || this.bodyExecuting || this.phoneUsing || this.dragState.active ||
      this.throwRef != null || this.posFollow != null || this.menuOpen || this.operatorMenuBusy || this.chatOpen ||
      this.todoOpen || this.riceDragging || this.riceFlying || this.riceFeeding || this.tokenScene?.dragging ||
      this.playback || (!wake && world?.sleeping) || world?.chatActive || world?.activity || world?.soft?.current ||
      (world?.body?.phase && world.body.phase !== 'well') || world?.labor?.current?.status === 'working' ||
      (command && ['queued', 'running'].includes(command.status) && command.id !== finishedId) ||
      (this.workState && !['success', 'error'].includes(this.workState))) return true;
    return ambient && (!world || world.paused || world.affect?.hardRest || this.reducedLifeMotion());
  },

  async readLifeIdle() {
    const sample = await window.petBridge.sampleDesktopIdle?.().catch(() => null);
    if (!Number.isInteger(sample?.seconds) || sample.seconds < 0 || !Number.isFinite(sample.sampledAt)) return null;
    return sample;
  },

  lifeIdleSeconds(now = Date.now()) {
    const sample = this.lifeIdleSample;
    return sample && now - sample.sampledAt >= 0 && now - sample.sampledAt < 5000 ? sample.seconds : 0;
  },

  async pollLifeScenes() {
    if (!this.hasLifeScenes()) return;
    const scene = this.lifeScene;
    if (scene && this.lifeSceneBlocked(scene.gate)) {
      this.interruptLifeScene();
      return;
    }
    const sample = await this.readLifeIdle();
    if (!sample || this.ac.signal.aborted) return;
    const previous = this.lifeIdleSample;
    if (previous && sample.sampledAt <= previous.sampledAt) return;
    if (previous && sample.seconds + 1 < previous.seconds + (sample.sampledAt - previous.sampledAt) / 1000) {
      this.lifeDozed = false;
    }
    this.lifeIdleSample = sample;
    if (scene && this.lifeScene === scene && scene.quietSince !== undefined &&
      sample.sampledAt - sample.seconds * 1000 > scene.quietSince) this.interruptLifeScene();
    if (!this.lifeScene && !this.pending && this.once &&
      this.anim === this.affectWorld?.actions?.rest?.[0]) this.tryLifeDoze();
  },

  cancelLifeScene() {
    const scene = this.lifeScene;
    if (!scene) return false;
    this.lifeScene = null;
    clearTimeout(scene.timer);
    if (scene.generation && this.pending?.gen === scene.generation) this.pending = null;
    return true;
  },

  syncLifeVisibility() {
    const video = this.front === 0 ? this.videoA : this.videoB;
    if (document.hidden || this.lifeWindowVisible === false) {
      if (this.cancelLifeScene()) {
        this.lifeSceneWasHidden = true;
        video?.pause();
      }
    } else if (this.lifeSceneWasHidden || !this.frontGen || video?.ended) {
      this.lifeSceneWasHidden = false;
      if (!this.pending && !this.playback) this.playIdle();
    }
  },

  interruptLifeScene() {
    if (!this.cancelLifeScene()) return;
    if (document.hidden || this.lifeWindowVisible === false) {
      this.lifeSceneWasHidden = true;
      return;
    }
    if (!this.sleeping && !this.frozen && !this.bodyExecuting && !this.bodyProtected && !this.phoneUsing && !this.unconscious) {
      const idle = S.pick(this.animations.idle, this.anim);
      if (idle) this.playOnce(idle);
    }
  },

  playLifeClip(clip, scene) {
    this.lifeScene = scene;
    scene.generation = undefined;
    this.switchTo(clip, true, undefined, undefined, scene);
    if (this.lifeScene !== scene || !scene.generation) {
      if (this.lifeScene === scene) this.interruptLifeScene();
      return false;
    }
    const generation = scene.generation;
    scene.timer = setTimeout(() => this.failLifeClip(scene, generation), 24000);
    return true;
  },

  failLifeClip(scene, generation) {
    if (this.lifeScene === scene && scene.generation === generation) {
      scene.onFailure?.();
      this.interruptLifeScene();
    }
  },

  onLifeClipEnded(generation) {
    const scene = this.lifeScene;
    if (!scene || !generation || generation !== scene.generation) return false;
    clearTimeout(scene.timer);
    if (scene.kind === 'stretch' && !this.lifeSceneBlocked(scene.gate)) {
      scene.kind = 'breath';
      scene.generation = undefined;
      scene.timer = setTimeout(async () => {
        const sample = await this.readLifeIdle();
        if (this.lifeScene !== scene) return;
        if (!sample || sample.sampledAt - sample.seconds * 1000 > scene.stretchStarted ||
          this.lifeSceneBlocked(scene.gate)) {
          this.interruptLifeScene();
          return;
        }
        scene.kind = 'brush';
        scene.quietSince = scene.stretchStarted;
        this.playLifeClip(desktopLifeScenes.brush, scene);
      }, 650);
      return true;
    }
    scene.onEnded?.();
    this.interruptLifeScene();
    return true;
  },

  async playLifeWake(receipt, restId) {
    const gate = { wake: true, ambient: true, finishedId: restId };
    if (this.lifeSceneBlocked(gate)) { this.playIdle(); return; }
    const scene = { kind: 'wake', gate };
    this.lifeScene = scene;
    scene.timer = setTimeout(() => {
      if (this.lifeScene === scene) this.interruptLifeScene();
    }, 10000);
    const confirmed = await receipt;
    if (this.lifeScene !== scene) return;
    clearTimeout(scene.timer);
    if (!confirmed || this.lifeSceneBlocked(gate)) {
      this.interruptLifeScene();
      return;
    }
    scene.kind = 'stretch';
    scene.stretchStarted = Date.now();
    this.playLifeClip(desktopLifeScenes.stretch, scene);
  },

  tryLifeDoze() {
    const gate = { ambient: true };
    if (this.lifeScene || this.lifeDozed || this.lifeIdleSeconds() < 120 || this.lifeSceneBlocked(gate)) return false;
    const affect = this.liveAffect;
    if (affect?.key !== 'tired' && (affect?.needs?.rest ?? 0) < 50) return false;
    this.lifeDozed = true;
    return this.playLifeClip(desktopLifeScenes.doze, { kind: 'doze', gate, quietSince: Date.now() });
  },

  tryLifeIdle(generation) {
    const gate = { ambient: true };
    if (this.lifeScene || this.lifeSceneBlocked(gate) || generation !== this.frontGen ||
      !this.animations.idle.includes(this.anim)) return false;
    if (this.tryLifeDoze()) return true;
    const now = Date.now();
    if (this.lifeIdleSeconds(now) < 30 || now < (this.nextLifeIdleAt ?? 0)) return false;
    const time = desktopLifeScenes.calendar(now);
    if (this.lifeCalendar?.day !== time.day) this.lifeCalendar = { day: time.day, played: new Set() };
    this.lifeLeisure ??= new Set();
    const scheduled = [...time.holiday, ...time.meal, ...time.snack, ...time.season];
    const scheduledClip = scheduled.find(clip => !this.lifeCalendar.played.has(clip));
    if (scheduledClip) return this.playLifeIdleClip(scheduledClip, this.lifeCalendar.played, gate);

    const pool = desktopLifeScenes.leisure(this.animations.categories ?? [], this.facing);
    if (pool.every(clip => this.lifeLeisure.has(clip))) {
      for (const clip of pool) this.lifeLeisure.delete(clip);
    }
    const clip = desktopLifeScenes.pickUnplayed(pool, this.lifeLeisure, this.anim);
    return clip ? this.playLifeIdleClip(clip, this.lifeLeisure, gate) : false;
  },

  playLifeIdleClip(clip, played, gate) {
    const settled = () => { played.add(clip); this.nextLifeIdleAt = Date.now() + 20000; };
    // A broken local override can be skipped for this rotation, keeping the rest playable.
    return this.playLifeClip(clip, { kind: 'idle', gate, quietSince: Date.now(), onEnded: settled, onFailure: settled });
  },

  playLifeReaction(clip, { ambient = false, finishedId } = {}) {
    const gate = { ambient, finishedId };
    if (!clip || this.lifeSceneBlocked(gate) || this.pending) return false;
    this.stopMove();
    this.cancelLifeScene();
    return this.playLifeClip(clip, { kind: 'reaction', gate });
  },

  playLifeTap(dozing) {
    const now = performance.now();
    if (!dozing && (this.reducedLifeMotion() || now < (this.nextLifeWaveAt ?? 0) ||
      !this.animations.clicks.includes(desktopLifeScenes.wave))) return;
    if (this.playLifeReaction(dozing ? desktopLifeScenes.startled : desktopLifeScenes.wave)) {
      this.nextLifeWaveAt = now + 4000;
    }
  },

  playLifeToken(actionId) {
    return this.playLifeReaction(desktopLifeScenes.token, { ambient: true, finishedId: actionId });
  },

  playLifeWhisper() {
    if (this.lifeSceneBlocked({ ambient: true }) || this.pending) return;
    const pool = (this.animations.events?.whisper ?? []).flat();
    this.lifeWhispers ??= new Set();
    if (pool.every(clip => this.lifeWhispers.has(clip))) this.lifeWhispers.clear();
    const clip = desktopLifeScenes.pickUnplayed(pool, this.lifeWhispers, this.anim);
    if (this.playLifeReaction(clip, { ambient: true })) this.lifeWhispers.add(clip);
  },
});
