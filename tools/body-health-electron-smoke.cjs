'use strict';

const assert=require('node:assert/strict');
const {createServer}=require('node:http');
const {mkdtemp,readFile,writeFile,rm}=require('node:fs/promises');
const {tmpdir}=require('node:os');
const path=require('node:path');
const {setTimeout:wait}=require('node:timers/promises');
const {app,BrowserWindow}=require('electron');

const root=path.resolve(__dirname,'..');
const minute=60_000;
const deadline=setTimeout(()=>{console.error('Body health smoke timed out');app.exit(1);},40_000);
app.on('window-all-closed',()=>{});

async function until(check) {
  for (let attempt=0;attempt<120;attempt++) {
    if(await check())return;
    await wait(50);
  }
  throw Error('Body health view did not settle');
}

async function smoke() {
  const profile=await mkdtemp(path.join(tmpdir(),'silicon-body-smoke-'));
  app.setPath('userData',profile);
  await app.whenReady();
  const [{createHumanity},{advanceBodyHealth,syncBodyExposure,resumeBodyClock},{projectBody},
    {createBodyCare},{createLifeApi},{createCompanionManagement}]=await Promise.all([
    import('../vendor/dsh-pet/src/host/humanity.mjs'), import('../dist/host/body-health.js'),
    import('../dist/host/body-projection.js'), import('../dist/host/body-care.js'),
    import('../dist/host/life-api.js'), import('../dist/host/companion-management.js')
  ]);
  let now=Date.now();
  let state={petId:'main',version:0,legacy:{
    worksite:{inside:true,forced:true,workState:'running'},
    labor:{contracts:[{status:'working',forced:true,workPermit:true,done:1,trips:2}]}
  },humanity:{...createHumanity(now),helperReady:true,restrained:false},
  life:{identity:{name:'大肥鱼',role:'桌宠'},goals:[],actions:[],events:[],relationships:[],receipts:[],memories:[],
    invalidSources:{},constraints:{paused:false,remainingBudget:0,permissions:[],capabilities:[]}}};
  resumeBodyClock(state,now);
  const uow={async applyCurrent(_petId,change){
    const draft=structuredClone(state);
    advanceBodyHealth(draft,now);
    change(draft);
    syncBodyExposure(draft,now);
    draft.version++;
    state=draft;
    return structuredClone(draft);
  }};
  const bodyCare=createBodyCare(uow,()=>{},()=>now);
  const companion=createCompanionManagement(async()=>{throw Error('Unexpected legacy request');},{},()=>{},async()=>state,bodyCare);
  const api=createLifeApi({authorize:()=>true,petId:()=>state.petId,companion,
    getState:async()=>({...state.life,version:state.version,...projectBody(state)})});
  const server=createServer(async(req,res)=>{
    try{
      const url=new URL(req.url,'http://127.0.0.1');
      if(url.pathname.startsWith('/api/life/')){
        const chunks=[];
        for await(const chunk of req)chunks.push(chunk);
        const reply=await api(new Request(url,{method:req.method,headers:req.headers,
          ...(req.method==='POST'?{body:Buffer.concat(chunks)}:{})}));
        if(reply){res.writeHead(reply.status,Object.fromEntries(reply.headers));res.end(Buffer.from(await reply.arrayBuffer()));return;}
      }
      const filename=url.pathname==='/life/'?'index.html':url.pathname.split('/').at(-1);
      if(url.pathname==='/assets/main-character.png'){
        res.writeHead(200,{'Content-Type':'image/png'});
        res.end(await readFile(path.join(root,'vendor/dsh-pet/assets/main-character.png')));
      }else if(filename && /^[a-z-]+\.(html|js|css)$/.test(filename)){
        const types={html:'text/html',js:'text/javascript',css:'text/css'};
        res.writeHead(200,{'Content-Type':types[filename.split('.').at(-1)]+'; charset=utf-8'});
        res.end(await readFile(path.join(root,'src/ui',filename)));
      }else{res.writeHead(404);res.end();}
    }catch(error){console.error(error);res.writeHead(500);res.end();}
  });
  let win;
  try{
    await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
    await uow.applyCurrent('main',draft=>{draft.humanity.health.health.heart=12;});
    await bodyCare.observe(state);
    assert.equal(state.legacy.worksite.workState,'stopped');
    assert.equal(state.legacy.worksite.inside,true);
    assert.equal(state.legacy.labor.contracts[0].done,1);
    win=new BrowserWindow({show:false,width:1160,height:780,webPreferences:{backgroundThrottling:false}});
    await win.loadURL('http://127.0.0.1:'+server.address().port+'/life/');
    const evalPage=source=>win.webContents.executeJavaScript(source);
    const status=()=>evalPage('document.querySelector("[data-body-health]")?.dataset.healthStatus');
    await until(async()=>await status()==='critical');
    assert.equal(await evalPage('document.querySelector("[data-body-operation]").textContent'),'送她去医院');

    await uow.applyCurrent('main',draft=>{draft.humanity.health.health.heart=draft.humanity.health.health.lungs=0;});
    await evalPage('document.querySelector("[data-page=companion]").click()');
    await until(async()=>/约 15 分钟后昏迷/.test(await evalPage('document.querySelector("[data-health-summary]")?.textContent')));
    now+=15*minute;
    await uow.applyCurrent('main',()=>{});
    await evalPage('document.querySelector("#refresh").click()');
    await until(async()=>await status()==='unconscious');
    assert.equal(await evalPage('document.querySelector("[data-companion=care][data-value=wake]").disabled'),true);
    assert.equal(await evalPage('document.querySelectorAll(".body-health-table li").length'),13);
    const screenshot=process.env.SILICON_BODY_SCREENSHOT;
    if(screenshot)await writeFile(screenshot,(await win.webContents.capturePage()).toPNG());
    win.setContentSize(420,780);
    await until(()=>evalPage('innerWidth < 500'));
    assert.ok(await evalPage('document.querySelector("[data-body-health]").scrollWidth <= document.querySelector("[data-body-health]").clientWidth'));
    if(screenshot)await writeFile(screenshot.replace(/\.png$/u,'-narrow.png'),(await win.webContents.capturePage()).toPNG());
    await evalPage('document.querySelector("[data-body-operation=body-rescue]").click()');
    await until(async()=>await status()==='recovering');
    assert.equal(state.humanity.health.health.heart,40);
    assert.equal(state.legacy.worksite.inside,false);
    now+=20*minute;
    await uow.applyCurrent('main',()=>{});
    await evalPage('document.querySelector("#refresh").click()');
    await until(async()=>await status()==='stable');
    assert.equal(await evalPage('document.querySelector("[data-body-operation=body-shelter]").textContent'),'出院');

    const heart=()=>evalPage('document.querySelector(\'meter[aria-label="心健康值"]\').value');
    const feedback=()=>evalPage('document.querySelector("[data-environment-feedback]")?.textContent');
    const beforeSettings=await heart();
    await evalPage(`{
      const form=document.querySelector('[data-body-environment]');
      form.elements.temperature.value=-100;
      form.elements.humidity.value=12;
      form.requestSubmit();
    }`);
    await until(async()=>await feedback()==='已保存 -100°C · 12%');
    assert.match(await evalPage('document.querySelector("[data-environment-note]").textContent'),/医院.*23°C · 50%.*出院/);
    assert.equal(await heart(),beforeSettings);
    assert.equal(state.humanity.health.settings.temperature,-100);

    await evalPage('document.querySelector("[data-body-operation=body-shelter]").click()');
    await until(async()=>await status()==='warning');
    assert.match(await evalPage('document.querySelector("[data-health-summary]").textContent'),/极寒/);
    await bodyCare.observe(state);
    assert.equal(state.humanity.health.exposure.scene,'desktop');
    assert.equal(state.life.events.at(-1).payload.kind,'help');
    assert.equal(await heart(),beforeSettings);
    now+=minute;
    await uow.applyCurrent('main',()=>{});
    await evalPage('document.dispatchEvent(new Event("visibilitychange"))');
    await until(async()=>await heart()<beforeSettings);

    await evalPage(`{
      const form=document.querySelector('[data-body-environment]');
      form.dataset.revision='0';
      form.requestSubmit();
    }`);
    await until(async()=>/环境已变化/.test(await feedback()));
    assert.equal(await evalPage('document.querySelector("[data-environment-feedback]").dataset.error'),'true');
    console.log('Body health Electron smoke passed');
  }finally{
    win?.destroy();
    server.closeAllConnections();
    if(server.listening)await new Promise(resolve=>server.close(resolve));
    if(path.dirname(path.resolve(profile))===path.resolve(tmpdir()) && path.basename(profile).startsWith('silicon-body-smoke-'))
      await rm(profile,{recursive:true,force:true}).catch(()=>{});
  }
}

smoke().then(()=>{clearTimeout(deadline);app.exit(0);},error=>{clearTimeout(deadline);console.error(error);app.exit(1);});
