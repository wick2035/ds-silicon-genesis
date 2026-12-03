'use strict';
const {app,BrowserWindow}=require('electron');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const http=require('node:http');
const os=require('node:os');
const path=require('node:path');

const profile=fs.mkdtempSync(path.join(os.tmpdir(),'dafei-growth-ui-'));
app.setPath('userData',profile);
const directory=path.resolve(__dirname,'../src/ui');
const assets=new Set(['index.html','app.js','bridge.js','style.css','finance.js','companion.js','model.js','memory-graph.js','group-people.js']);
const stamp='2026-11-19T06:00:00Z';
const sources={weather:{text:'下过一场大雨',at:stamp},receipt:{text:'读到了研究资料',at:stamp}};
const goals={items:[
  {id:'research',title:'了解鲸类怎样用歌声交流',kind:'self-directed',status:'active',sourceIds:['weather']},
  {id:'wait',title:'等水稻长好再看看',kind:'explore',status:'deferred',sourceIds:['weather'],
    review:{at:stamp,reason:'田里的水已经够了'}}
],plans:[{id:'reading',goalId:'research',status:'active',steps:[
  {description:'查找鲸鱼歌声的资料',status:'completed',receiptEventId:'receipt'},
  {description:'结合资料想想怎么交流',status:'awaiting_receipt',receiptEventId:'receipt'}
]}],sources};
const growth={sources,worldModel:{facts:[{topic:'farm.weather',value:'雨水补足了两次浇水。',day:'2026-11-19',valid:true,sourceIds:['weather']}]},
  selfModel:{habits:[{label:'work:rest',value:'休息之后再去搬完。',valid:true,sourceIds:['receipt']}]},memories:[],plans:[],observations:[],beliefs:[]};
let server,empty=false,holdSnapshot=false,currentCancelled=false;
let holdCompanion=false,companionRefresh;
const writes=new Map();
let replyToDesktopCare;
const requests=[];
const deadline=setTimeout(()=>app.exit(1),20000);
app.whenReady().then(async()=>{
  server=http.createServer((req,res)=>{
    const route=new URL(req.url,'http://localhost');
    if(route.pathname==='/humanity/care'){
      replyToDesktopCare=()=>res.end(JSON.stringify({ok:true,text:'喝水已完成。'}));
      return;
    }
    const desktopAsset={'/humanity':'humanity.html','/humanity/panel.js':'humanity-panel.js','/humanity/style.css':'humanity.css'}[route.pathname];
    if(desktopAsset){
      const type=desktopAsset.endsWith('.js')?'text/javascript':desktopAsset.endsWith('.css')?'text/css':'text/html';
      res.writeHead(200,{'content-type':type+'; charset=utf-8'});
      fs.createReadStream(path.join(__dirname,'../vendor/dsh-pet/assets',desktopAsset)).pipe(res);
      return;
    }
    if(route.pathname.startsWith('/api/life/')){
      const endpoint=route.pathname.split('/').at(-1);
      const section=route.searchParams.get('view');
      requests.push(section?endpoint+':'+section:endpoint);
      if(endpoint==='companion'&&req.method==='POST'){
        let body='';req.on('data',chunk=>body+=chunk);
        req.on('end',()=>{
          const input=JSON.parse(body),key=input.action??input.kind;
          assert.ok(!writes.has(key),'重复提交 '+key);
          writes.set(key,(ok,message)=>{
            res.writeHead(ok?200:409,{'content-type':'application/json'});
            res.end(JSON.stringify(ok?{ok,value:{message}}:{ok,error:message}));
            writes.delete(key);
          });
        });
        return;
      }
      if(endpoint==='companion'&&holdCompanion){
        companionRefresh=()=>res.end(JSON.stringify({ok:true,value:{}}));
        return;
      }
      if(endpoint==='snapshot'&&holdSnapshot){
        res.once('close',()=>{currentCancelled=true;});
        return;
      }
      const archive=empty?{...growth,worldModel:{facts:[]},selfModel:{habits:[]}}:growth;
      const data={goals:empty?{items:[],plans:[],sources}:goals,growth:section==='moments'?{moments:[]}:archive,
        snapshot:{sources,runtime:{paused:false}},'memory-graph':{nodes:[],edges:[]},
        timeline:[{description:'昨天的轨迹',occurredAt:new Date(Date.now()-86_400_000).toISOString(),evidenceLevel:'observed'}],
        'chat-history':[{id:'message',role:'user',text:'在这里聊天'}],relationships:[],
        finance:{wallet:{balance:100,frozen:false},costs:{}},
        settings:{paused:false,permissions:[],groupChatBlocked:false}};
      res.writeHead(200,{'content-type':'application/json'});res.end(JSON.stringify({ok:true,value:data[endpoint]??{sources}}));return;
    }
    const name=route.pathname==='/life/'?'index.html':route.pathname.split('/').at(-1);
    if(!assets.has(name)){res.writeHead(404);res.end();return;}
    const format=name.endsWith('.js')?'javascript':name.endsWith('.css')?'css':'html';
    res.writeHead(200,{'content-type':`text/${format}; charset=utf-8`});
    fs.createReadStream(path.join(directory,name)).pipe(res);
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const win=new BrowserWindow({show:false,width:1180,height:820,webPreferences:{offscreen:true,backgroundThrottling:false}});
  const evaluate=code=>win.webContents.executeJavaScript(code);
  const waitFor=async code=>{
    for(let attempt=0;attempt<120;attempt++){
      if(await evaluate(code))return;
      await new Promise(resolve=>setTimeout(resolve,30));
    }
    throw Error('页面状态超时 '+code+' · '+await evaluate("document.querySelector('#notice').textContent+' '+document.querySelector('#view').innerText.slice(0,180)"));
  };
  const open=async(page,expected)=>{
    await evaluate(`document.querySelector('[data-page="${page}"]').click()`);
    await waitFor(`document.querySelector('#view').textContent.includes(${JSON.stringify(expected)})`);
  };
  const noOverflow=()=>evaluate('document.documentElement.scrollWidth <= window.innerWidth+1');
  const url='http://127.0.0.1:'+server.address().port+'/life/';
  holdSnapshot=true;
  await win.loadURL(url);
  for(let attempt=0;attempt<120&&!requests.includes('snapshot');attempt++)await new Promise(resolve=>setTimeout(resolve,30));
  assert.ok(requests.includes('snapshot'));
  await open('chat','在这里聊天');
  await waitFor("document.querySelector('#connection').textContent==='已连接'");
  for(let attempt=0;attempt<120&&!currentCancelled;attempt++)await new Promise(resolve=>setTimeout(resolve,30));
  assert.equal(currentCancelled,true);
  assert.deepEqual(requests,['snapshot','chat-history']);
  holdSnapshot=false;
  await open('current','身体状态');
  await open('companion','照料与成长');
  await waitFor("document.querySelector('#view').textContent.includes('好好照顾她')");
  const clickToReply=selector=>evaluate(`(async()=>{
    const button=document.querySelector(${JSON.stringify(selector)});
    button.scrollIntoView({block:'center'});
    const started=performance.now();
    button.click();button.click();
    await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
    const reply=document.querySelector('.companion-feedback'),rect=reply.getBoundingClientRect();
    return {ms:performance.now()-started,text:reply.innerText,label:button.textContent,
      visible:rect.height>0&&rect.top>=0&&rect.bottom<=innerHeight,disabled:button.disabled};
  })()`);
  const timings=[],actions=['feed','water','pet','accompany','play','soothe','rest','wake','explore'];
  for(const action of [...actions,'diary']){
    const result=await clickToReply(action==='diary'?'[data-companion="job"][data-value="diary"]':`[data-companion="care"][data-value="${action}"]`);
    assert.ok(result.disabled&&result.visible&&result.ms<2000,JSON.stringify(result));
    assert.ok(result.text.includes(result.label)&&result.text.trim().length>result.label.length);
    timings.push(Math.ceil(result.ms));
    while(!writes.has(action))await new Promise(resolve=>setTimeout(resolve,10));
    if(action==='feed'){
      assert.match(result.text,/好吃的/);
      await new Promise(resolve=>setTimeout(resolve,2100));
      assert.ok(await evaluate("document.querySelector('.companion-feedback').innerText.includes('好吃的')"));
    }
    if(action!=='feed'&&action!=='diary'){
      writes.get(action)(false,'这次照料被打断');
      await waitFor("document.querySelector('.companion-feedback').innerText.includes('这次照料被打断')");
    }
  }
  writes.get('diary')(false,'今天已经整理过了');
  await waitFor("document.querySelector('.companion-feedback').innerText.includes('今天已经整理过了')");
  const reflect=await clickToReply('[data-companion="job"][data-value="reflect"]');
  assert.ok(reflect.visible&&reflect.ms<2000);
  while(!writes.has('reflect'))await new Promise(resolve=>setTimeout(resolve,10));
  holdCompanion=true;
  writes.get('reflect')(true,'成长反思已保存');
  await waitFor("document.querySelector('.companion-feedback').innerText.includes('成长反思已保存')");
  while(!companionRefresh)await new Promise(resolve=>setTimeout(resolve,10));
  holdCompanion=false;companionRefresh();
  await waitFor("!document.querySelector('#refresh').disabled");
  assert.ok(await evaluate("document.querySelector('[data-companion=care]').disabled"));
  console.log('点击到可见首条回复（毫秒） '+JSON.stringify(Object.fromEntries([...actions,'diary'].map((name,i)=>[name,timings[i]]))));
  await open('timeline','生命轨迹');
  for(const release of [...writes.values()])release(false,'迟到的回执');
  assert.ok(await evaluate("document.querySelector('.companion-feedback').hidden"));
  await waitFor("document.querySelectorAll('.record-day').length>1");
  assert.equal(await evaluate("document.querySelector('#view').textContent.includes('昨天的轨迹')"),false);
  await evaluate("document.querySelector('.record-day:not([open]) summary').click()");
  await waitFor("document.querySelector('#view').textContent.includes('昨天的轨迹')");
  assert.ok(requests.includes('timeline:page'));
  await open('relationships','还没有关系记录');
  await open('finance','模拟饭钱余额');
  await open('settings','可以看群消息');
  await open('growth','大肥鱼的说说');
  await waitFor("document.querySelector('.moments-empty')");
  assert.ok(requests.includes('growth:moments'));
  assert.ok(!requests.includes('growth:archive'));
  for(const width of [1180,390]){
    win.setSize(width,720);
    await open('goals','等待确认');
    assert.ok(await evaluate("document.querySelector('#view').textContent.includes('田里的水已经够了')"));
    await evaluate("document.querySelector('.goal-row summary').click();document.querySelector('.goal-steps summary').click()");
    assert.ok(await evaluate("document.querySelector('.goal-steps details[open]').innerText.includes('读到了研究资料')"));
    assert.equal(await noOverflow(),true);
    await open('growth','成长档案');
    await evaluate("(()=>{const archive=document.querySelector('[data-growth-section=archive]');if(archive.getAttribute('aria-pressed')!=='true')archive.click()})()");
    await waitFor("!document.querySelector('#refresh').disabled&&document.querySelector('#view').textContent.includes('她记住的稻田')");
    assert.ok(await evaluate("document.querySelector('#view').textContent.includes('先恢复再搬')"));
    assert.equal(await noOverflow(),true);
    await evaluate('window.scrollTo(0,0)');
    await waitFor("document.querySelector('[data-growth-section=archive]')?.getAttribute('aria-pressed')==='true'");
    await evaluate('new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))');
    await fs.promises.writeFile(path.join(profile,`growth-${width}.png`),(await win.webContents.capturePage()).toPNG());
  }
  empty=true;
  await win.loadURL(url);
  await waitFor("document.querySelector('#connection').textContent==='已连接'");
  await open('goals','有了她想继续的事');
  await open('growth','成长档案');
  await evaluate("document.querySelector('[data-growth-section=archive]').click()");
  await waitFor("document.querySelector('#view').textContent.includes('这里会积累她能用上的经验')");
  await win.loadURL(new URL('/humanity',url).href);
  const desktopTiming=await evaluate(`(async()=>{
    const button=document.querySelector('[data-action=water]');
    button.scrollIntoView({block:'center'});
    const started=performance.now();button.click();
    await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
    const feedback=document.querySelector('#feedback'),rect=feedback.getBoundingClientRect();
    return {ms:performance.now()-started,text:feedback.innerText,visible:rect.height>0&&rect.top>=0&&rect.bottom<=innerHeight};
  })()`);
  assert.ok(desktopTiming.visible&&desktopTiming.ms<2000,JSON.stringify(desktopTiming));
  assert.match(desktopTiming.text,/这杯水/);
  while(!replyToDesktopCare)await new Promise(resolve=>setTimeout(resolve,10));
  replyToDesktopCare();
  await waitFor("document.querySelector('#feedback').textContent==='喝水已完成。'");
  console.log('身心小记喝水首条回复 '+Math.ceil(desktopTiming.ms)+' 毫秒');
  win.destroy();
  console.log('侧栏切换、请求取消、按需展开与 1180px / 390px 渲染检查通过，截图目录 '+profile);
}).then(()=>{clearTimeout(deadline);server?.close();app.exit(0);}).catch(error=>{console.error(error);clearTimeout(deadline);server?.close();app.exit(1);});
