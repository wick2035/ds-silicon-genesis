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
const deadline = setTimeout(()=>{console.error('Care smoke test timed out');app.exit(1);},45000);

async function until(check) {
  for(let attempt=0;attempt<300;attempt++){
    if(await check())return;
    await wait(40);
  }
  throw Error('Care state did not settle');
}

app.whenReady().then(async()=>{
  const receipts=[];
  ipcMain.handle('pet:action-receipt',(_event,receipt)=>{receipts.push(receipt);return {ok:true};});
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
    const BASE='http://care.test', S={}, config={}, isOpenShortcut=()=>false, playClickSound=()=>{};
    const actions={eat:['吃白饭'],pet:['点击回应-挠痒咯咯笑']};
    let full=false, command=null, requestId=null, finishRequest=null, message='';
    const respond=(body,status=200)=>new Response(JSON.stringify(body),{status});
    window.fetch=async(url,options)=>{
      if(url.includes('/companion/world'))return respond({ok:true,world:{command,actions,body:{phase:'curled'}}});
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
  for(const name of ['playback.js','crying.js','input.js','rice-interaction.js','desktop-body.js']){
    await render(fs.readFileSync(path.join(helper,'sprite',name),'utf8')+'\n;void 0;');
  }
  await win.webContents.insertCSS(fs.readFileSync(path.join(helper,'sprite/rice-interaction.css'),'utf8'));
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
  win.destroy();
  clearTimeout(deadline);
  app.exit(0);
}).catch(error=>{console.error(error);clearTimeout(deadline);app.exit(1);});
