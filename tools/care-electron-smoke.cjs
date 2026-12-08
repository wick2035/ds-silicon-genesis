'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {pathToFileURL} = require('node:url');
const {setTimeout:wait} = require('node:timers/promises');
const {app,BrowserWindow,ipcMain} = require('electron');

const root = path.resolve(__dirname,'..');
const helper = path.join(root,'vendor/dsh-pet/runtime/electron-helper');
const profile = fs.mkdtempSync(path.join(os.tmpdir(),'silicon-care-smoke-'));
const page = path.join(profile,'test.html');
app.setPath('userData',profile);
fs.writeFileSync(page,'<!doctype html><style>.pet-stage{position:relative;width:240px;height:240px}.pet-video{position:absolute;opacity:0}.pet-video.is-front{opacity:1}</style>');
fs.mkdirSync(path.join(profile,'humanity'));
for(const [name,asset] of [['cry.png','humanity-cry.png'],['curled.png','body-curled.png']]){
  fs.copyFileSync(path.join(root,'vendor/dsh-pet/assets',asset),path.join(profile,'humanity',name));
}
const deadline = setTimeout(()=>{console.error('Care smoke test timed out');app.exit(1);},60000);

async function until(check) {
  for(let attempt=0;attempt<300;attempt++){
    if(await check())return;
    await wait(40);
  }
  throw Error('Care state did not settle');
}

app.whenReady().then(async()=>{
  const receipts=[],interactions=[];
  let confirmWake;
  ipcMain.handle('pet:action-receipt',(_event,receipt)=>{receipts.push(receipt);return {ok:true};});
  ipcMain.handle('pet:interaction',(_event,input)=>{
    interactions.push(input);
    if(input.kind==='wake')return new Promise(resolve=>{confirmWake=()=>resolve({ok:true,state:{sleeping:false}});});
    return {ok:true,state:{body:{phase:'guarded'},cryingUntil:Date.now()+8000}};
  });
  const win=new BrowserWindow({show:false,webPreferences:{
    preload:path.join(helper,'preload.js'),backgroundThrottling:false,
  }});
  win.webContents.on('console-message',event=>{if(event.level==='error')console.error(event.message);});
  await win.loadFile(page);
  const render=source=>win.webContents.executeJavaScript(source).catch(error=>{
    throw Error('Care fixture failed at '+source.trim().slice(0,100),{cause:error});
  });
  const assetBase=pathToFileURL(path.join(root,'vendor/dsh-pet/assets/webm')+path.sep).href;
  await render(`
    const BASE=${JSON.stringify(pathToFileURL(profile).href)}, S={}, config={}, isOpenShortcut=()=>false, playClickSound=()=>{};
    const actions={eat:['吃白饭'],pet:['点击回应-挠痒咯咯笑']};
    let full=false, command=null, confirmedSleep, requestId=null, finishRequest=null, message='';
    const respond=(body,status=200)=>new Response(JSON.stringify(body),{status});
    window.fetch=async(url,options)=>{
      if(url.includes('/companion/world'))return respond({ok:true,world:{command,confirmedSleep,actions,body:{phase:'curled'}}});
      const {action,requestId:id}=JSON.parse(options.body);
      requestId=id;
      if(full)return respond({ok:false,message:'已经吃饱啦，留着下一顿'},400);
      command={id,actionId:id,index:0,source:'silicon-eat',surface:'desktop',status:'queued',
        expires:Date.now()+30000,priorityCare:true,itemId:action==='feed'?'parent':'pet',
        steps:[{action:action==='feed'?'eat':'pet'}]};
      setTimeout(()=>void sprite.pollBody());
      return new Promise(resolve=>{finishRequest=()=>resolve(respond({ok:true,state:sprite.humanity}));});
    };
    class PetSprite {
      pet={id:'main'};ac=new AbortController();front=0;gen=0;pos={x:0,y:0};
      dragState={active:false};hit=document.createElement('div');assetBase=${JSON.stringify(assetBase)};
      painStage=document.createElement('div');videoA=document.createElement('video');videoB=document.createElement('video');
      animations={idle:[],sleep:[]};humanity={body:{phase:'curled'},cryingUntil:0};
      constructor(){
        this.painStage.className='pet-stage';document.body.append(this.painStage);
        this.videoA.className='pet-video is-front';this.videoB.className='pet-video';
        this.painStage.append(this.videoA,this.videoB);
      }
      syncInputBusy=()=>{};syncInputRegions=()=>{};
      stopMove(){} stopThrow(){} stopDragFollow(){} paintSoft(){}
      renderBubble(){} showWhisper(text){message=text;} dispose(){this.ac.abort();}
    }
    void 0;
  `);
  for(const name of ['playback.js','motion.js','crying.js','input.js','rice-interaction.js','desktop-body.js']){
    await render(fs.readFileSync(path.join(helper,'sprite',name),'utf8')+'\n;void 0;');
  }
  await win.webContents.insertCSS(fs.readFileSync(path.join(helper,'sprite/rice-interaction.css'),'utf8'));
  await win.webContents.insertCSS(fs.readFileSync(path.join(helper,'sprite/crying.css'),'utf8'));
  await render(`
    const sprite=new PetSprite();
    sprite.painStage.classList.add('has-begging-art');
    sprite.beggingArt=document.createElement('img');
    sprite.sleeping=true;sprite.frozen=true;sprite.bodyProtected=true;sprite.phoneUsing=true;
  `);

  for(const [index,kind] of ['bowl','basin','pet'].entries()){
    await render(kind==='pet'?"void sprite.requestCare('pet')":`{
      sprite.showRiceProp(${JSON.stringify(kind)});
      const prop=sprite.riceProp;
      prop.setPointerCapture=()=>{};
      prop.dispatchEvent(new PointerEvent('pointerdown',{button:0,clientX:120,clientY:120,pointerId:1}));
      prop.dispatchEvent(new PointerEvent('pointerup',{button:0,clientX:120,clientY:120,pointerId:1}));
    }`);
    await until(()=>receipts.length===index*2+1);
    assert.equal(receipts.at(-1).status,'playing');
    assert.equal(await render(`
      sprite.switchTo('待机呼吸休闲',true);
      sprite.applyFreeze(false);sprite.applyFreeze(true);
      sprite.setSleep({sleeping:true});
      sprite.showPainReaction(1400);
      sprite.priorityCare && getComputedStyle(sprite.front===0?sprite.videoA:sprite.videoB).opacity==='1' &&
        sprite.anim===${JSON.stringify(kind==='pet'?'点击回应-挠痒咯咯笑':'吃白饭')}
    `),true);
    await until(()=>receipts.length===index*2+2);
    assert.equal(receipts.at(-1).status,'completed');
    assert.equal(receipts.at(-1).played,true);
    assert.equal(receipts.at(-1).id,await render('requestId'));
    await render('command=null;finishRequest()');
    if(kind!=='pet')await until(()=>render('sprite.riceProp.hidden&&!sprite.riceFeeding'));
    console.log(kind+' animation completed');
  }
  await render("full=true;sprite.showRiceProp('basin');sprite.riceProp.click()");
  await until(()=>render("message.includes('吃饱')&&!sprite.riceFeeding"));
  assert.equal(receipts.length,6);
  assert.equal(await render('sprite.riceProp.hidden'),false);
  console.log('full pet refused before playback');

  await render(`
    Object.defineProperty(document,'hidden',{get:()=>false});
    sprite.sleeping=false;sprite.frozen=false;sprite.phoneUsing=false;
    sprite.initPainVisual(sprite.painStage);
  `);
  await until(()=>render("sprite.painStage.classList.contains('has-cry-art')&&sprite.painStage.classList.contains('has-pain-art')"));
  await render(`sprite.throwRef=1;sprite.reportBoundaryPain({edge:'left',speed:1450},'user-throw');`);
  await until(()=>render(`sprite.painStage.dataset.impactStage==='rebound'&&getComputedStyle(sprite.painStage.querySelector('.pet-cry-portrait')).display==='block'`));
  await render('sprite.throwRef=null;sprite.finishBoundaryPain();');
  assert.equal(await render(`sprite.painStage.dataset.bodyPhase==='curled'&&getComputedStyle(sprite.painStage.querySelector('.pet-cry-portrait')).display==='none'&&getComputedStyle(sprite.painStage.querySelector('.pet-pain-portrait')).display==='block'`),true);
  console.log('original crying pose during rebound, curled pose after landing');

  await render(`
    sprite.animations.sleep=[{start:['睡觉-开始'],loop:['睡觉-循环'],end:['睡觉-起来']}];
    command={id:'exhausted-sleep',source:'silicon-rest',restKind:'sleep'};
    void sprite.pollBody();
  `);
  await until(()=>render(`sprite.sleepPhase==='loop'&&sprite.anim==='睡觉-循环'&&!sprite.pending&&!(sprite.front===0?sprite.videoA:sprite.videoB).paused`));
  await until(()=>receipts.at(-1)?.id==='exhausted-sleep');
  assert.equal(receipts.at(-1).id,'exhausted-sleep');
  assert.equal(receipts.at(-1).played,true);
  assert.equal(await render("sprite.painStage.classList.contains('is-crying')"),false);
  console.log('sleep animation played from the curled pose');

  await render(`
    const VIEW={w:400,h:400};
    window.__dshPetDebug={};
    S.pick=list=>list[0];S.throwSubsteps=()=>1;
    let land=false;
    S.throwStepRegion=state=>({...state,screen:0,atRest:land,hit:land?null:{edge:'left',speed:1450}});
    Object.assign(sprite,{throwRef:null,throwToken:0,physics:{},halfW:120,halfH:120,
      throwSpaceOf:()=>({bounds:[{maxY:350}]}),sendBounds(){}});
    sprite.animations.idle=['待机呼吸休闲'];
    command=null;confirmedSleep=true;
  `);
  assert.equal(await render(`
    sprite.startThrow(0,0,-1450,0,'user-throw');
    !sprite.sleeping&&sprite.sleepPhase===null&&sprite.anim==='待机呼吸休闲'&&sprite.throwRef!==null
  `),true);
  await until(()=>typeof confirmWake==='function');
  assert.deepEqual(interactions.find(event=>event.kind==='wake').detail,{reason:'throw',origin:'user-throw'});
  await render('void sprite.pollBody()');
  await until(()=>render(`!sprite.sleeping&&sprite.painStage.dataset.impactStage==='rebound'&&getComputedStyle(sprite.painStage.querySelector('.pet-cry-portrait')).display==='block'`));
  await render('land=true;');
  await until(()=>render(`!sprite.sleeping&&sprite.throwRef===null&&sprite.painStage.dataset.impactStage==='settled'&&getComputedStyle(sprite.painStage.querySelector('.pet-pain-portrait')).display==='block'`));
  await render('sprite.pollBody()');
  assert.equal(await render('sprite.sleeping'),false);
  confirmWake();
  await render('confirmedSleep=false;');
  await until(()=>render('!sprite.sleepReportPending'));
  assert.equal(interactions.filter(event=>event.kind==='wake').length,1);
  console.log('throw woke the sleeping sprite immediately and kept both impact poses while the host confirmed wake');
  win.destroy();
  clearTimeout(deadline);
  app.exit(0);
}).catch(error=>{console.error(error);clearTimeout(deadline);app.exit(1);});
