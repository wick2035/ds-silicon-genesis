// Read the original evidence locally. The regression model supplies the old
// draft to the repaired publisher. No archive payload or identifiers are logged.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import pg from 'pg';
import {CanonicalChat} from '../dist/host/chat-service.js';
import {appendDialogueCorrections,replyFocus,identityQuestion,conversationEvidence} from '../dist/host/dialogue-evidence.js';
import {operatorModeAt} from '../dist/kernel/operator-presence.js';
import {createInitialState} from '../dist/kernel/index.js';
import {CompanionStore} from '../vendor/pet-plugins/behavior/core.mjs';
const connection=JSON.parse(await fs.readFile(new URL('../data/dsh/dsh-pet/companion/postgres.json',import.meta.url),'utf8')).connection;
const db=new pg.Client({...connection,options:'-c default_transaction_read_only=on'});
await db.connect();
try{
  const source=(await db.query("SELECT payload->'life' AS life FROM silicon_genesis.life_state WHERE pet_id=$1",['main'])).rows[0].life;
  const time=e=>Date.parse(e.receivedAt??e.occurredAt);
  const start=Date.parse('2026-12-08T19:19:00+08:00'),end=Date.parse('2026-12-08T19:38:00+08:00');
  const night=Date.parse('2026-12-08T00:00:00+08:00');
  const turns=source.events.filter(e=>e.type==='conversation.user'&&(time(e)>=start&&time(e)<end||
    e.source==='qq-c2c'&&time(e)>=night&&time(e)<night+6*3600000));
  const counts={desktop:0,'qq-c2c':0,'qq-group':0},checks={identity:0,responsibility:0,amendment:0,followup:0};
  const gate={run:(_id,fn)=>fn(),signal:new AbortController().signal};
  for(const [index,request] of turns.entries()){
    const then=time(request),events=source.events.filter(e=>time(e)<=then&&e!==request);
    const ids=new Set(events.map(e=>e.eventId));
    const receipts=source.receipts.filter(r=>Date.parse(r.occurredAt)<=then&&events.some(e=>e.causationId===r.receiptId));
    const confirmed=new Set(receipts.map(r=>r.actionId));
    const actions=source.actions.filter(a=>confirmed.has(a.id));
    const memories=source.memories.filter(m=>!m.dialogueCorrection&&Date.parse(m.createdAt)<=then&&m.sourceIds.every(id=>ids.has(id)));
    const old=Object.create(CompanionStore.prototype);
    Object.assign(old,{data:{version:2,pets:{}},loaded:true,clock:Date.now,save(){},load(){}});
    const legacy=old.read('main');legacy.wallet.balance=1000;
    const mode=operatorModeAt({legacy:{},life:{events}},then);legacy.operatorMode=mode;
    const seed=createInitialState('main',new Date(then).toISOString());
    let snap={petId:'main',version:0,legacy,humanity:{},life:{...seed,legacyContext:{personaDescription:'大肥鱼'},events,actions,receipts,memories,invalidSources:source.invalidSources}};
    appendDialogueCorrections(snap.life);
    const anchor=replyFocus(request,new Map([...events,request].map(e=>[e.eventId,e])));
    const oldDraft=source.events.find(e=>e.type==='conversation.assistant'&&e.causationId===request.eventId)?.payload?.text??'<qq-silent/>';
    const reader={loadEnvelope:async()=>snap,load:async()=>snap.life};
    const chat=new CanonicalChat(reader,gate,{apply:async(_id,v,fn)=>{assert.equal(v,snap.version);const draft={...snap,legacy:structuredClone(snap.legacy),life:{...snap.life,memories:[...snap.life.memories],events:[...snap.life.events]}};fn(draft);draft.version++;snap=draft;}},
      {runAs:(_id,_kind,fn)=>fn()},{agentDefaultModel:{currentSelection:()=>({provider:'replay',model:'old-draft'})},llm:{async *stream(){yield {type:'text',text:oldDraft};}}},async()=>[]);
    const raw=(request.payload.sourceIds??[]).map(id=>events.find(e=>e.eventId===id)).filter(e=>e?.type==='social.message');
    const result=request.source==='desktop'?await chat.turn({requestId:'replay'+index,petId:'main',actorId:'dad',channel:'desktop',text:request.payload.text},gate.signal):
      await chat.qqTurn({petId:'main',scene:request.source==='qq-group'?'group':'c2c',messages:raw.map(e=>({eventId:e.eventId,text:e.payload.text,isOwner:e.actorId==='dad'}))},gate.signal);
    counts[request.source]++;
    const selected=anchor?.payload.text??request.payload.text;
    if(identityQuestion(selected)){assert.match(result,mode==='gpt'?/GPT/:/爸爸/);checks.identity++;}
    if(selected==='我干的？'){assert.doesNotMatch(result,/你干的/);checks.responsibility++;}
    if(/本鱼记错了/u.test(oldDraft)){assert.match(result,/记错/);checks.amendment++;}
    if(selected==='认了就行'){assert.doesNotMatch(result,/没认错/);assert.match(result,/记错|怪错/u);checks.followup++;}
    if(request.source==='qq-c2c'){assert.ok(raw.length);assert.equal(raw.at(-1).actorId,'dad');assert.equal(typeof result,'string');}
  }
  assert.ok(Object.values(checks).every(n=>n>0));assert.ok(Object.values(counts).every(n=>n>0));
  const clone={...source,memories:source.memories.filter(m=>!m.dialogueCorrection)};
  assert.ok(appendDialogueCorrections(clone)>0);assert.equal(appendDialogueCorrections(clone),0);
  for(const m of clone.memories.filter(m=>m.dialogueCorrection)){
    const answer=clone.events.find(e=>m.id==='dialogue-correction:'+e.eventId);
    assert.ok(conversationEvidence(clone).evidence(answer));
  }
  console.log(JSON.stringify({turns:counts,checks}));
}finally{await db.end();}
