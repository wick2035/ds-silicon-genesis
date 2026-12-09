'use strict';
const { app, BrowserWindow, desktopCapturer, screen, powerMonitor } = require('electron');
const { decideWindowIgnore } = require('../pointer-target.js');
/**
 * 渲染端到主进程的 ipc：窗口跟随、飞行状态、碰撞转发、穿透翻转、输入租约与菜单首项（打开软件 / 打开 AI 设置）。
 *
 * 唯一的窗口状态入口是 windows 模块导出的方法与 state；本模块不自己存任何状态。
 * @module dsh-pet/runtime/electron-helper/main/ipc
 */

/**
 * 注册全部 ipc 处理器。
 *
 * @param deps.ipcMain - Electron ipcMain。
 * @param deps.petWindows - 窗口能力（state 与方法）。
 * @param deps.shell - Electron shell（打开站点）。
 * @param deps.openTarget - 菜单首项的去向：desktop 唤起桌面应用；其余形态交给默认浏览器打开已鉴权地址。
 * @param deps.petRoute - 宠物路由前缀。
 */
function registerIpc({ ipcMain, petWindows, shell, openTarget, petRoute, hostRequest, dpi }) {
  require('./worksite.js').register({ipcMain,petWindows,hostRequest,BrowserWindow,screen,app});
  const epoch = process.env.SILICON_HELPER_EPOCH || '';
  const mealJournal=process.env.SILICON_GENESIS_DATA?require('./meal-receipts.js').createMealReceiptJournal(require('node:path').join(process.env.SILICON_GENESIS_DATA,'meal-receipts')):null;
  if (epoch) {
    require('./rice-cooker.js').register({ ipcMain, BrowserWindow, screen, petWindows, hostRequest, dpi });
    require('./token-space.js').registerTokenSpace({ app, ipcMain, petWindows });
  }
  const restraint = new Map();
  // Only elapsed system input inactivity is observed; no keys or pointer positions are collected.
  const idleTimer=setInterval(()=>{
    let seconds;try{seconds=powerMonitor.getSystemIdleTime();}catch{return;}
    const observedAt=Date.now();
    for(const [petId,current] of restraint){if(current.failed || current.sequence<1)continue;
      void current.chain.then(()=>hostRequest('POST','/__silicon/interaction',JSON.stringify({epoch:current.windowEpoch,petId,eventId:require('node:crypto').randomUUID(),kind:'idle',detail:{seconds,observedAt}}))).catch(()=>{});
    }
  },10000);idleTimer.unref?.();
  ipcMain.handle('pet:operator-presence',async(event,mode)=>{
    const sender=BrowserWindow.fromWebContents(event.sender);
    const petId=[...petWindows.state.windows].find(([,win])=>win===sender)?.[0];
    if(!petId||!epoch)throw Error('桌宠身份通道不可用');
    const response=await hostRequest('POST','/__silicon/presence',JSON.stringify({petId,mode}));
    const body=JSON.parse(response.body||'{}');
    if(response.status!==200||body.ok!==true)throw Error(body.message||'身份状态未保存');
    return mode===undefined?body.mode:{mode:body.mode,reply:body.reply};
  });
  ipcMain.handle('pet:interaction', async(event,input) => {
    const sender=BrowserWindow.fromWebContents(event.sender);
    const petId=[...petWindows.state.windows].find(([,win])=>win===sender)?.[0], current=restraint.get(petId);
    if(!petId||!current||current.sender!==event.sender||current.failed||!['semantic','labor-disturb','tokens','space','pet','feed','collision','impact','knock','utensil','sleep','wake'].includes(input?.kind))throw Error('桌宠互动来源无效');
    // A measured contact or coin collection needs a verified window, but
    // does not depend on queued grip/release acknowledgements.
    if(['knock','collision'].includes(input.kind)||input.kind==='wake'&&input.detail?.reason==='throw'||input.kind==='tokens'&&['collect','batch'].includes(input.detail?.action))await current.ready;
    else await current.chain;
    const latest=restraint.get(petId);
    if(latest?.windowEpoch!==current.windowEpoch||latest.failed)throw Error('桌宠互动窗口已断开');
    const payload={epoch:current.windowEpoch,petId,eventId:require('node:crypto').randomUUID(),kind:input.kind,detail:input.detail};
    const response=await hostRequest('POST','/__silicon/interaction',JSON.stringify(payload));
    if(response.status!==200)throw Error('桌宠互动未保存');return JSON.parse(response.body||'{}');
  });
  ipcMain.handle('pet:motion-ready', event => {
    const sender=BrowserWindow.fromWebContents(event.sender);
    const petId=[...petWindows.state.windows].find(([,win])=>win===sender)?.[0];
    if(!petId || !restraint.get(petId) || !sender.isVisible())return false;
    try{return powerMonitor.getSystemIdleTime()>=120;}catch{return false;}
  });
  ipcMain.handle('pet:desktop-idle', event => {
    const sender = BrowserWindow.fromWebContents(event.sender);
    const petId = [...petWindows.state.windows].find(([, win]) => win === sender)?.[0];
    const current = restraint.get(petId);
    if (!epoch || !current || current.sender !== event.sender || current.failed ||
      !sender.isVisible() || sender.isMinimized()) return null;
    try {
      return { seconds: powerMonitor.getSystemIdleTime(), sampledAt: Date.now() };
    } catch { return null; }
  });
  ipcMain.handle('pet:action-receipt', async (event, receipt) => {
    const sender=BrowserWindow.fromWebContents(event.sender);
    const petId=[...petWindows.state.windows].find(([,win])=>win===sender)?.[0];
    if(!petId || !/^[a-f0-9]{32}$/.test(epoch) || !receipt || typeof receipt!=='object' ||
       !['playing','completed','interrupted'].includes(receipt.status) || typeof receipt.id!=='string' ||
       !Number.isSafeInteger(receipt.index) || receipt.index<0 || receipt.surface!=='desktop' ||
       (receipt.actionId!==undefined && (typeof receipt.actionId!=='string' || receipt.actionId!==receipt.id || (typeof receipt.itemId!=='string' && typeof receipt.coinId!=='string' && receipt.motion!=='walk' && !['sleep','wake'].includes(receipt.restKind)) || (receipt.coinId===undefined && receipt.index!==0) || receipt.index>1))) throw Error('桌宠回执无效');
    if(mealJournal&&typeof receipt.itemId==='string'&&!['parent','water','pet','play','soothe','accompany'].includes(receipt.itemId)&&['completed','interrupted'].includes(receipt.status))mealJournal.save(petId,receipt,epoch);
    const response=await hostRequest('POST','/__silicon/action-receipt',JSON.stringify({...receipt,petId,processEpoch:epoch}));
    if(response.status!==200)throw Error('桌宠回执未保存');
    return JSON.parse(response.body || '{}');
  });
  ipcMain.on('pet:restraint', (event, input) => {
    const sender = BrowserWindow.fromWebContents(event.sender);
    const petId = [...petWindows.state.windows].find(([, win]) => win === sender)?.[0];
    if (!petId || !/^[a-f0-9]{32}$/.test(epoch) || !input || typeof input.restrained !== 'boolean' ||
        !['ready','grip','release'].includes(input.kind) ||
        (input.kind === 'grip' && !input.restrained) || (input.kind === 'release' && input.restrained)) return;
    let previous = restraint.get(petId);
    if(input.kind==='ready' && (!previous || previous.sender!==event.sender || previous.failed)) {
      previous={sequence:0,chain:Promise.resolve(),sender:event.sender,windowEpoch:require('node:crypto').randomUUID(),failed:false};
      const windowEpoch=previous.windowEpoch;
      sender.once('closed', () => {
        const current=restraint.get(petId);if(!current || current.windowEpoch!==windowEpoch)return;
        restraint.delete(petId);
        void hostRequest('POST','/__silicon/helper-observation',JSON.stringify({epoch:windowEpoch,petId,kind:'closed',eventId:require('node:crypto').randomUUID(),observedAt:Date.now()})).catch(()=>{});
      });
    }
    if(!previous || previous.sender!==event.sender || previous.failed)return;
    if ((previous.sequence === 0) !== (input.kind === 'ready')) return;
    const sequence=previous.sequence+1;
    const observation={epoch:previous.windowEpoch,petId,sequence,kind:input.kind,restrained:input.restrained,
      eventId:require('node:crypto').randomUUID(),observedAt:Date.now()};
    const chain=previous.chain.then(() => hostRequest('POST','/__silicon/helper-observation',JSON.stringify(observation))).then(response => {
      if(response.status!==200) throw Error('可信观察未保存');
    });
    // A missing observation must not be followed by later state claims.
    const entry={...previous,sequence,chain,ready:previous.ready??chain};
    chain.catch(() => {entry.failed=true;if(!sender.isDestroyed())sender.webContents.send('pet:restraint-retry');});
    restraint.set(petId,entry);
  });
  // One dedicated, sandboxed care window per pet. Derive the route from trusted host config.
  const humanityWindows = new Map();
  ipcMain.on('pet:open-humanity', (event) => {
    const sender = BrowserWindow.fromWebContents(event.sender);
    const petId = [...petWindows.state.windows].find(([, win]) => win === sender)?.[0];
    if (!petId) return;
    const old = humanityWindows.get(petId);
    if (old && !old.isDestroyed()) { old.show(); old.focus(); return; }
    const target = process.env.DSH_PET_BRIDGE === '1'
      ? new URL('dsh-pet-bridge://dsh-pet/' + petRoute.replace(/^\/+|\/+$/g, '') + '/humanity')
      : new URL('humanity', process.env.DSH_PET_CONFIG_URL || 'http://127.0.0.1:3080/dsh-pet-7340/config');
    target.searchParams.set('pet', petId);
    const care = new BrowserWindow({ width: 1060, height: 850, minWidth: 390, minHeight: 600,
      title: '大肥鱼 · 身心小记', autoHideMenuBar: true, backgroundColor: '#f2f6fd', show: false,
      webPreferences: { nodeIntegration: false, contextIsolation: true, sandbox: true } });
    humanityWindows.set(petId, care);
    care.webContents.setWindowOpenHandler(({url}) => { try { const u=new URL(url); if (['http:', 'https:'].includes(u.protocol) && !u.username && !u.password) void shell.openExternal(u.href); } catch {} return { action: 'deny' }; });
    care.webContents.on('will-navigate', (event, url) => { const to = new URL(url); if (to.protocol !== target.protocol || to.host !== target.host) event.preventDefault(); });
    care.on('closed', () => humanityWindows.delete(petId));
    care.once('ready-to-show', () => care.show());
    care.loadURL(target.href).catch((error) => { console.error('[dsh-pet] 身心小记打开失败', error); care.close(); });
  });

  // 宠物窗口跟随：renderer 逐帧上报窗口内容区位置/尺寸
  ipcMain.on('pet:set-bounds', (event, bounds) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    if (!win || win.isDestroyed()) return;
    const x = Number(bounds?.x);
    const y = Number(bounds?.y);
    const width = Number(bounds?.width);
    const height = Number(bounds?.height);
    if (![x, y, width, height].every(Number.isFinite)) return;
    // 去重必须比较我们上一次请求的值，绝不能拿 win.getContentBounds() 的回读值来比：
    // 跨缩放屏的 DIP↔物理往返有向外取整与原点舍入，读回值永远不等于设定值，去重就永远不生效。
    const rect = { x: Math.round(x), y: Math.round(y), width: Math.round(width), height: Math.round(height) };
    const key = rect.x + ',' + rect.y + ',' + rect.width + ',' + rect.height;
    if (petWindows.state.lastRequestedBounds.get(win.id) !== key) {
      petWindows.state.lastRequestedBounds.set(win.id, key);
      win.setContentBounds(rect, false);
    }
    // 窗口原点到本体原点的距离（左/上）：命中区判定的依据。它不再恒等于余量——窗口被系统钳回
    // 工作区后本体在窗口内的偏移变大，右侧只剩「窗口宽 − 本体宽 − 左偏移」，一并算出并记下。
    const ml = Number(bounds?.marginL);
    const mt = Number(bounds?.marginT);
    const bodyWidth = Number(bounds?.size);
    if (Number.isFinite(ml) && Number.isFinite(mt) && Number.isFinite(bodyWidth)) {
      petWindows.state.winMargins.set(win.id, { l: ml, t: mt, r: rect.width - ml - bodyWidth });
    }
    // 碰撞站场的位置必须用包围盒左上角（渲染端显式上报 boxX/boxY）：窗口坐标 = 包围盒 − margin，
    // 直接拿窗口坐标会让跨窗检测整体错位。
    const petId = [...petWindows.state.windows.keys()].find((id) => petWindows.state.windows.get(id) === win);
    if (petId) {
      const bx = Number(bounds?.boxX);
      const by = Number(bounds?.boxY);
      const size = Number(bounds?.size);
      const bottomPad = Number(bounds?.bottomPad);
      const vx = Number(bounds?.vx);
      const vy = Number(bounds?.vy);
      // 位置 + 尺寸 + 速度一并登记：set-bounds 每次位置变化都会触发，带上尺寸静止宠物才能被
      // 跨窗碰撞检测看见；速度取渲染端上报值（飞行中实时、静止/拖拽 = 0），落地后不残留旧速度。
      petWindows.updatePetState(petId, {
        x: Number.isFinite(bx) ? bx : x,
        y: Number.isFinite(by) ? by : y,
        size: Number.isFinite(size) && size > 0 ? size : petWindows.state.petStates.get(petId)?.size || 0,
        bottomPad:
          Number.isFinite(bottomPad) && bottomPad > 0
            ? bottomPad
            : petWindows.state.petStates.get(petId)?.bottomPad || 0,
        vx: Number.isFinite(vx) ? vx : 0,
        vy: Number.isFinite(vy) ? vy : 0,
      });
    }
  });

  // 碰撞结果转发：飞行方窗口检测到撞到 targetId → 把动量结果（目标新初速）转发给目标窗口
  ipcMain.on('pet:collide-result', (event, payload) => {
    const targetId = payload && typeof payload === 'object' ? String(payload.targetId || '') : '';
    const vx = Number(payload?.vx);
    const vy = Number(payload?.vy);
    if (!targetId || !Number.isFinite(vx) || !Number.isFinite(vy)) return;
    const targetWin = petWindows.state.windows.get(targetId);
    if (targetWin && !targetWin.isDestroyed()) {
      targetWin.webContents.send('pet:hit', { vx, vy });
    }
  });

  // 点击穿透翻转：渲染端在光标进出身体命中区时上报；穿透期间仍保留 forward。
  // 兜底轮询也走同一个出口 setWindowIgnore，两条通道共享同一份镜像状态。
  ipcMain.on('pet:set-interactive', (event, interactive) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    if (!win || win.isDestroyed()) return;
    const input = petWindows.state.inputRegions.get(win.id);
    // 渲染端的旧 menuOpen/chatOpen 守卫会请求整窗可交互；这里按真实光标和控件矩形裁定。
    const ignoring =
      interactive && input && petWindows.state.inputBusy.get(win.id)
        ? decideWindowIgnore(
            win.getContentBounds(),
            screen.getCursorScreenPoint(),
            false,
            true,
            0,
            input,
            petWindows.state.winMargins.get(win.id),
          )
        : !interactive;
    petWindows.setWindowIgnore(win, ignoring);
  });

  // 拖拽持有完整输入租约；菜单/对话则由 petWindows.state.inputRegions 把交互限制在实际控件矩形内。
  // 这里只存标记、不直接翻窗口——唯一出口仍是 setWindowIgnore，否则两条通道会抢着翻同一个窗口。
  ipcMain.on('pet:input-busy', (event, busy) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    if (!win || win.isDestroyed()) return;
    petWindows.state.inputBusy.set(win.id, !!busy);
  });

  ipcMain.on('pet:input-regions', (event, input) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    if (!win || win.isDestroyed() || !input || !Array.isArray(input.rects)) return;
    const validRect = (r) => r && [r.x, r.y, r.width, r.height].every(Number.isFinite) && r.width > 0 && r.height > 0;
    const rects = input.rects.filter(validRect);
    const body = validRect(input.body) ? input.body : undefined;
    petWindows.state.inputRegions.set(win.id, { dragging: input.dragging === true, rects, body });
  });

  // 文本输入框拿到 DOM 焦点不等于窗口拿到键盘焦点：窗口是 showInactive 显示的，从不主动请求焦点，
  // 于是光标在闪、按键却落到上一个窗口（Linux/X11 上必现）。这里补一次激活请求；
  // 已聚焦或已销毁时跳过，避免把焦点从别的应用抢过来。
  ipcMain.on('pet:request-keyboard-focus', (event) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    if (!win || win.isDestroyed() || win.isFocused()) return;
    win.focus();
    win.webContents.focus();
  });

  // 右键菜单首项（打开软件 / 打开 AI 设置 / 打开网站）：交给系统默认浏览器（等效网页里 Ctrl+点击链接），不建专属窗口——
  // 宠物窗口是透明小窗，不该承载常规网页浏览。URL 由渲染端从 configUrl 推导。
  const openSite = (url) => {
    // 宿主注入的已鉴权站点 URL（含本进程启动令牌）：DSH 只在 GET / 接受它并换发浏览器 Cookie，
    // 裸 origin 在默认浏览器里必然 401。令牌等价登录态，只在与目标同 origin 时启用，
    // 绝不让它被带去别的站点；取不到该变量时行为与以前一致。
    let target = url;
    const authed = process.env.DSH_PET_SITE_URL || '';
    if (/^https?:[/][/]/.test(authed)) {
      try {
        if (new URL(authed).origin === new URL(url).origin) target = authed;
      } catch {
        /* 形状不对：保持裸地址（原行为） */
      }
    }
    shell.openExternal(target).catch((error) => {
      console.error('[dsh-pet-desktop-helper] openExternal failed:', error);
    });
  };

  // 应用自注册的 dsh:// 协议：已运行时把主窗口提到前台，未运行则直接把应用拉起来。
  // 只有 desktop 形态能发——协议是系统级注册的，dsh web 形态下发它会把桌面版 DSH 拉起来。
  const focusDesktopApp = () => shell.openExternal('dsh://open');

  // 去向由宿主形态决定：desktop 把主窗口叫回前台，比 spawn 宿主 exe 干净；site 则是原行为：
  // 系统默认浏览器打开站点。
  ipcMain.on('pet:open-site', (event, payload) => {
    const url = payload && typeof payload === 'object' ? String(payload.url || '') : '';
    if (!/^https?:[/][/]/.test(url)) return;
    if (openTarget === 'desktop') {
      // 协议未注册（绿色版 / 注册表被清）时回落成打开站点，至少不是"点了没反应"
      focusDesktopApp().catch((error) => {
        console.error('[dsh-pet-desktop-helper] open dsh:// failed, falling back to site:', error);
        openSite(url);
      });
      return;
    }
    openSite(url);
  });

  // 只叫窗口、不改去向：被别的窗口挡住时把主窗口提到前台。
  ipcMain.on('pet:focus-host', () => {
    if (openTarget !== 'desktop') return;
    focusDesktopApp().catch((error) => {
      console.warn('[dsh-pet-desktop-helper] focus host failed:', error && error.message);
    });
  });

  /**
   * 截一帧桌面：只取宠物所在那块屏，按物理像素请求缩略图，回一次 JPEG base64。
   * 不做流、不落盘；渲染端拿到后与上传图片走同一条预算编码。
   */
  ipcMain.handle('pet:capture-screen', async (event) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    const display = win ? screen.getDisplayMatching(win.getBounds()) : screen.getPrimaryDisplay();
    const scale = display.scaleFactor || 1;
    const size = {
      width: Math.max(1, Math.min(4096, Math.round(display.size.width * scale))),
      height: Math.max(1, Math.min(4096, Math.round(display.size.height * scale))),
    };
    const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: size });
    // display_id 是字符串；取不到对应屏时退回第一块，总比"点了没反应"好
    const source = sources.find((item) => String(item.display_id) === String(display.id)) ?? sources[0];
    if (!source || source.thumbnail.isEmpty()) return null;
    const thumbnail = source.thumbnail;
    const { width, height } = thumbnail.getSize();
    const data = thumbnail.toJPEG(85).toString('base64');
    return { mediaType: 'image/jpeg', data, width, height, bytes: Math.floor((data.length * 3) / 4) };
  });
}

module.exports = { registerIpc };
