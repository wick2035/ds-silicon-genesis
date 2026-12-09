'use strict';
const {app,BrowserWindow}=require('electron');const assert=require('node:assert/strict');const http=require('node:http');const fs=require('node:fs/promises');const os=require('node:os');const path=require('node:path');
app.setPath('userData',require('node:fs').mkdtempSync(path.join(os.tmpdir(),'chat-stream-smoke-')));
let server;const deadline=setTimeout(()=>app.exit(1),15000);
app.whenReady().then(async()=>{
 const root=path.resolve(__dirname,'..');let finish;
 const attachment={petId:'main',id:'image:smoke',sourceEventId:'attachment:smoke'};
 const reasoningId='chat-assistant:smoke';
 const reasoning={model:'deepseek-v4.1-flash-1017',text:'先看图片，再回应爸爸。\n\n<img src=x onerror=alert(1)>'};
 const history=[{id:'old-reply',role:'assistant',text:'先前的回复。'}];
 let uploaded,chatRequest,reasoningReads=0;
 const barrier=new Promise(resolve=>{finish=resolve;});
 server=http.createServer(async(req,res)=>{
  const url=new URL(req.url,'http://localhost');
  if(url.pathname==='/api/life/attachment'){
   let bytes=0;for await(const chunk of req)bytes+=chunk.length;
   uploaded={bytes,mediaType:req.headers['content-type']};
   res.writeHead(200,{'content-type':'application/json'});res.end(JSON.stringify({ok:true,value:attachment}));return;
  }
  if(url.pathname==='/api/life/chat'){
   const chunks=[];for await(const chunk of req)chunks.push(chunk);chatRequest=JSON.parse(Buffer.concat(chunks));
   res.writeHead(200,{'content-type':'text/event-stream'});res.write('event: partial\ndata: {"text":"我在听"}\n\n');await barrier;
   history.push({id:reasoningId,role:'assistant',text:'我在听，爸爸。',reasoningId,usage:{inputTokens:1200,outputTokens:8}});
   res.write('event: partial\ndata: {"text":"我在听，爸爸。"}\n\n');
   res.end('event: done\ndata: '+JSON.stringify({ok:true,reply:'我在听，爸爸。',usage:{inputTokens:1200,outputTokens:8},reasoningId})+'\n\n');return;
  }
  if(url.pathname==='/api/life/chat-history'){
   const requested=url.searchParams.get('reasoning');
   if(requested)reasoningReads++;
   res.writeHead(200,{'content-type':'application/json'});
   res.end(JSON.stringify({ok:true,value:requested===reasoningId?reasoning:history}));return;
  }
  if(url.pathname.startsWith('/api/life/')){res.writeHead(200,{'content-type':'application/json'});res.end(JSON.stringify({ok:true,value:url.pathname.endsWith('/timeline')?[]:{sources:{},runtime:{paused:false}}}));return;}
  const file=url.pathname==='/life/'?'index.html':url.pathname.startsWith('/life/')?url.pathname.slice(6):null;
  if(!file||!['index.html','app.js','bridge.js','style.css','finance.js','companion.js','model.js','memory-graph.js','group-people.js'].includes(file)){res.writeHead(404);res.end();return;}
  res.writeHead(200,{'content-type':file.endsWith('.js')?'text/javascript':file.endsWith('.css')?'text/css':'text/html'});res.end(await fs.readFile(path.join(root,'src/ui',file)));
 });await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 const win=new BrowserWindow({show:false,width:1120,height:760,webPreferences:{backgroundThrottling:false}});
 await win.loadURL('http://127.0.0.1:'+server.address().port+'/life/');
 const poll=async(code)=>{for(let i=0;i<650;i++){if(await win.webContents.executeJavaScript(code))return;await new Promise(r=>setTimeout(r,10));}throw Error('UI condition timed out: '+code);};
 await poll('document.querySelector("#connection")?.textContent==="已连接"');await win.webContents.executeJavaScript('document.querySelector("[data-page=chat]").click()');
 await poll('Boolean(document.querySelector("#chat-text"))');
 const submitImage=size=>win.webContents.executeJavaScript(`{
  const input=document.querySelector('#chat-image'),transfer=new DataTransfer();
  transfer.items.add(new File([new Uint8Array(${size})],'test.png',{type:'image/png'}));
  input.files=transfer.files;input.dispatchEvent(new Event('change'));
  document.querySelector('#chat-text').value='看看这张图';document.querySelector('#chat-form').requestSubmit();
 }`);
 await submitImage(5_000_001);
 await poll('document.querySelector("#chat-result")?.textContent.includes("不能超过 5 MB")');
 assert.equal(uploaded,undefined);
 await submitImage(5_000_000);
 await poll('document.querySelector("[data-streaming] .chat-bubble")?.textContent==="我在听"');
 assert.deepEqual(uploaded,{bytes:5_000_000,mediaType:'image/png'});
 assert.equal(chatRequest.text,'看看这张图');
 assert.deepEqual(chatRequest.attachments,[attachment]);
 assert.equal(await win.webContents.executeJavaScript('document.querySelector("#chat-form button[type=submit]").disabled'),true);
 finish();await poll('document.querySelector("[data-reasoning-id]")?.previousElementSibling?.textContent.includes("1200")');
 assert.equal(await win.webContents.executeJavaScript('document.querySelector("[data-reasoning-id]").nextElementSibling.textContent'),'我在听，爸爸。');
 assert.equal(await win.webContents.executeJavaScript('document.querySelectorAll("[data-streaming]").length'),0);
 assert.equal(reasoningReads,0);
 const browser=win.webContents.debugger;
 browser.attach('1.3');
 await browser.sendCommand('DOM.enable');
 await browser.sendCommand('CSS.enable');
 const {root:documentRoot}=await browser.sendCommand('DOM.getDocument');
 const {nodeId}=await browser.sendCommand('DOM.querySelector',{nodeId:documentRoot.nodeId,selector:'[data-reasoning-id] summary'});
 await browser.sendCommand('CSS.forcePseudoState',{nodeId,forcedPseudoClasses:['focus-visible']});
 const design=await win.webContents.executeJavaScript(`(()=>{
  const button=document.querySelector('[data-reasoning-id] summary');
  button.focus();
  const control=button.getBoundingClientRect();
  const bubble=button.closest('article').querySelector('.chat-bubble').getBoundingClientRect();
  const contrast=(foreground,background)=>{
    const luminance=color=>color.match(/\\d+/g).slice(0,3).map(Number).map(value=>{
      const channel=value/255;return channel<=0.04045?channel/12.92:((channel+0.055)/1.055)**2.4;
    }).reduce((sum,channel,index)=>sum+channel*[0.2126,0.7152,0.0722][index],0);
    const values=[luminance(foreground),luminance(background)].sort((a,b)=>b-a);
    return (values[0]+0.05)/(values[1]+0.05);
  };
  return {
   aboveBubble:control.bottom<=bubble.top,aligned:Math.abs(control.left-bubble.left)<1,target:control.height>=30,
   contrast:contrast(getComputedStyle(button).color,getComputedStyle(button.closest('.chat-messages')).backgroundColor)>=4.5,
   focusable:document.activeElement===button,focusVisible:getComputedStyle(button).outlineStyle==='solid'
  };
 })()`);
 assert.deepEqual(design,{aboveBubble:true,aligned:true,target:true,contrast:true,focusable:true,focusVisible:true});
 await browser.sendCommand('CSS.forcePseudoState',{nodeId,forcedPseudoClasses:[]});
 await win.webContents.executeJavaScript('document.querySelector("[data-reasoning-id] summary").click()');
 await poll('Boolean(document.querySelector(".chat-reasoning-text"))');
 assert.equal(await win.webContents.executeJavaScript('document.querySelector(".chat-reasoning-text").textContent'),reasoning.text);
 assert.equal(await win.webContents.executeJavaScript('document.querySelector(".chat-reasoning-text img")===null'),true);
 history.push({id:'history-poll',role:'assistant',text:'等待同步的回复。'});
 await poll('document.querySelector("#chat-messages").textContent.includes("等待同步的回复。")');
 await poll('document.querySelector("[data-reasoning-id]")?.open===true');
 assert.equal(reasoningReads,1);
 assert.match(await win.webContents.executeJavaScript('document.querySelector(".chat-reasoning:not([data-reasoning-id])").textContent'),/没有保存思考链/);
 const saveCapture=async suffix=>{
  if(!process.env.SILICON_CHAT_CAPTURE)return;
  const image=await win.webContents.capturePage();
  await fs.writeFile(process.env.SILICON_CHAT_CAPTURE+'-'+suffix+'.png',image.toPNG());
 };
 await saveCapture('wide');
 win.setSize(430,740);
 await poll('innerWidth<460');
 await browser.sendCommand('Emulation.setTouchEmulationEnabled',{enabled:true});
 await poll('matchMedia("(pointer: coarse)").matches');
 await win.webContents.executeJavaScript('document.querySelector("[data-reasoning-id] summary").click()');
 await poll('!document.querySelector("[data-reasoning-id]").open');
 await win.webContents.executeJavaScript(`(()=>{
  const details=document.querySelector('[data-reasoning-id]'),log=details.closest('.chat-messages');
  log.scrollTop+=details.getBoundingClientRect().top-log.getBoundingClientRect().bottom+58;
  details.querySelector('summary').click();
 })()`);
 await poll(`(()=>{
  const panel=document.querySelector('.chat-reasoning-text'),log=panel.closest('.chat-messages');
  const text=panel.getBoundingClientRect(),bounds=log.getBoundingClientRect();
  return text.top>=bounds.top&&text.top+20<=bounds.bottom;
 })()`);
 assert.equal(await win.webContents.executeJavaScript('document.querySelector(".chat-reasoning-panel").scrollWidth<=document.querySelector(".chat-reasoning-panel").clientWidth'),true);
 assert.ok(await win.webContents.executeJavaScript('document.querySelector("[data-reasoning-id] summary").getBoundingClientRect().height')>=44);
 assert.equal(reasoningReads,1);
 await win.webContents.executeJavaScript('new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))');
 await saveCapture('narrow');
 console.log('PASS: attachment limit, live reply, lazy reasoning, history refresh, safe text and narrow layout');win.destroy();
}).then(()=>{clearTimeout(deadline);server?.close();app.exit(0);}).catch(error=>{console.error(error);clearTimeout(deadline);server?.close();app.exit(1);});
