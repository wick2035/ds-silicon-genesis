'use strict';
const {app,BrowserWindow,ipcMain,shell}=require('electron');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {pathToFileURL}=require('node:url');

const helper=path.resolve(__dirname,'../vendor/dsh-pet/runtime/electron-helper');
const userData=fs.mkdtempSync(path.join(os.tmpdir(),'operator-presence-smoke-'));
app.setPath('userData',userData);
const epoch='a'.repeat(32);
process.env.SILICON_HELPER_EPOCH=epoch;
delete process.env.PYTHONHOME;
const windows=new Map();
const deadline=setTimeout(()=>finish(1,Error('operator menu smoke timed out')),20000);

function finish(code,error){
  clearTimeout(deadline);
  if(error)console.error(error);
  for(const win of windows.values())if(!win.isDestroyed())win.destroy();
  app.exit(code);
}
app.on('window-all-closed',()=>{});

app.whenReady().then(async()=>{
  const load=file=>import(pathToFileURL(path.resolve(__dirname,'../dist/host',file)).href);
  const {createHelperChannel}=await load('helper-channel.js');
  const {createOperatorPresence}=await load('operator-presence.js');
  const save=path.join(userData,'operator.json');
  fs.writeFileSync(save,JSON.stringify({legacy:{},humanity:{},life:{events:[]}}));
  const store={loadEnvelope:async()=>JSON.parse(fs.readFileSync(save,'utf8'))};
  let failed=false;
  const uow={applyCurrent:async(_id,change)=>{
    if(failed)throw Error('存档写入失败');
    const draft=await store.loadEnvelope();change(draft);
    fs.writeFileSync(save,JSON.stringify(draft));return draft;
  }};
  let presence=createOperatorPresence(store,uow);
  const channel=createHelperChannel({}, {}, ['main'], {}, {}, {},
    undefined,undefined,undefined,undefined,undefined,undefined,undefined,undefined,undefined,undefined,
    (petId,mode)=>presence(petId,mode));
  channel.opened(epoch);
  const hostRequest=async(method,url,body)=>{
    assert.equal(method,'POST');assert.equal(url,'/__silicon/presence');
    try{return {status:200,body:JSON.stringify(await channel.presence(epoch,JSON.parse(body)))};}
    catch(error){return {status:409,body:JSON.stringify({message:error.message})};}
  };
  require(path.join(helper,'main/ipc.js')).registerIpc({ipcMain,petWindows:{state:{windows}},
    shell,openTarget:'desktop',petRoute:'/dsh-pet',hostRequest});
  const shared=fs.readFileSync(path.join(helper,'shared-core.js'),'utf8');
  const menu=fs.readFileSync(path.join(helper,'sprite/menu.js'),'utf8');

  async function openRenderer(){
    const win=new BrowserWindow({show:false,webPreferences:{offscreen:true,contextIsolation:true,preload:path.join(helper,'preload.js')}});
    windows.set('main',win);
    await win.loadURL('about:blank');
    const run=code=>win.webContents.executeJavaScript(code);
    await run(shared+'\n'+`
      const S=PetShared, OPEN_TARGET='desktop', OPEN_SHORTCUT_HINT='', BASE='';
      window.__dshPetDebug={};
      class PetSprite {
        dragState={};
        pet={};
        animations={idle:[],turn:[],drag:[],clicks:[],moves:{actions:[]}};
        menuItems=[];
        stopThrow(){}
        stopMove(){}
        setInteractive(){}
        syncInputBusy(){}
        syncInputRegions(){}
        inputBusy(){return false;}
        visibleClampRect(){return {x:0,y:0,w:640,h:480};}
        showInnerThought(text){this.bubble=text;}
        showCareReaction(text){this.bubble=text;}
      }
      window.sprite=new PetSprite();
    `+'\n'+menu+'\ntrue');
    return {win,run};
  }
  async function menuLabel(run){
    return run(`(async()=>{
      await sprite.onContextMenu(new MouseEvent('contextmenu',{clientX:40,clientY:40}));
      return [...document.querySelectorAll('.dsh-pet-menu-label')].map(node=>node.textContent)
        .filter(text=>text==='GPT 来了'||text==='爸爸回来了');
    })()`);
  }
  async function choose(run,label){
    await run(`(async()=>{
      [...document.querySelectorAll('.dsh-pet-menu-label')].find(node=>node.textContent===${JSON.stringify(label)}).click();
      while(sprite.operatorMenuBusy)await new Promise(resolve=>setTimeout(resolve,10));
      return true;
    })()`);
  }

  let {run,win}=await openRenderer();
  assert.deepEqual(await menuLabel(run),['GPT 来了']);
  await choose(run,'GPT 来了');
  assert.match(await run('sprite.bubble'),/GPT 来啦/);
  assert.deepEqual(await menuLabel(run),['爸爸回来了']);

  win.destroy();
  presence=createOperatorPresence(store,uow);
  ({run}=await openRenderer());
  assert.deepEqual(await menuLabel(run),['爸爸回来了']);
  failed=true;
  await choose(run,'爸爸回来了');
  assert.match(await run('sprite.bubble'),/存档写入失败/);
  assert.deepEqual(await menuLabel(run),['爸爸回来了']);
  failed=false;
  await choose(run,'爸爸回来了');
  assert.match(await run('sprite.bubble'),/爸爸回来啦/);
  assert.deepEqual(await menuLabel(run),['GPT 来了']);
  assert.deepEqual((await store.loadEnvelope()).life.events.filter(event=>event.type==='operator.presence').map(event=>event.payload.mode),['gpt','dad']);
  console.log('Electron operator menu, host save failure, and persisted reload passed');
  finish(0);
}).catch(error=>finish(1,error));
