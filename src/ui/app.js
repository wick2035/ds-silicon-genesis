import {renderFinance,installFinance} from './finance.js';
import {renderCompanion,installCompanion,syncCareAvailability,renderBodyHealth,installBodyHealth,syncCompanionHealth} from './companion.js';
import {renderModel,installModel} from './model.js';
import {memoryGraphMarkup,setupMemoryGraph} from './memory-graph.js';
import {renderGroupPeople,installGroupPeople} from './group-people.js';
const pages={
  current:['当前','此刻的大肥鱼'],chat:['聊天','聊天'],companion:['照料','照料'],
  finance:['饭钱','饭钱与工钱'],goals:['目标','目标'],timeline:['轨迹','生命轨迹'],
  growth:['成长','成长档案'],relationships:['关系','关系'],settings:['设置','设置']
};
const view=document.querySelector('#view'),notice=document.querySelector('#notice');
let page='current',requestId=0,currentVersion=null,paused=null,pendingCommand=null;
let growthSection='moments',chatMoment='';
const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const head=p=>`<div class="page-head"><h1>${esc(p[1])}</h1></div>`;
const fold=(title,key,body,summary='',open=false)=>`<details class="disclosure full" data-disclosure="${key}"${open?' open':''}>
  <summary><span>${esc(title)}</span>${summary?`<small>${esc(summary)}</small>`:''}</summary>
  <div class="disclosure-body">${body}</div>
</details>`;
const empty=(text='还没有记录。')=>`<div class="empty">${esc(text)}</div>`;
const card=(name,content,cls='',sub='')=>`<section class="card ${cls}"><h2>${esc(name)}</h2>${sub?`<div class="card-sub">${esc(sub)}</div>`:''}${content}</section>`;
const recordClock=new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Hong_Kong',year:'numeric',month:'short',day:'numeric',hour:'2-digit',minute:'2-digit'});
const date=v=>{if(!v)return '时间未知';const d=new Date(v);return Number.isNaN(d.valueOf())?String(v):recordClock.format(d)};
const status=v=>({active:'进行中',paused:'已暂停',deferred:'已延期',completed:'已完成',failed:'未完成',abandoned:'已放弃',PROPOSED:'已提出',VALIDATED:'已验证',PENDING:'等待执行',DISPATCHED:'执行中',COMPLETED:'已完成',FAILED:'未完成',CANCELLED:'已取消',UNKNOWN:'结果待确认',pending:'待开始',in_progress:'进行中',awaiting_receipt:'结果待确认'}[v]||v||'状态未知');
const evidence=v=>({observed:'观察所得',verified:'已验证',reported:'他人报告',inferred:'推测',fictional:'虚构'}[v]||'来源未标注');
const kind=v=>({episodic:'经历',semantic:'知识',procedural:'经验',autobiographical:'个人历程',social:'社交',commitment:'承诺'}[v]||v||'未分类');
const num=v=>typeof v==='number'&&Number.isFinite(v)?String(Math.round(v*100)/100):'暂无';
const readable=v=>({'dad':'爸爸','network':'联网学习','self-directed':'自主目标','explore':'探索','service.requested':'生活请求','attachment.shared':'分享图片','conversation.user':'对话','conversation.assistant':'对话回应','action.receipt':'行动结果','canonical-legacy':'以往记录','user':'用户'}[v]||v||'未分类');
const sourceDetails=(ids,sources)=>Array.isArray(ids)&&ids.length?`<details class="source-detail"><summary>查看 ${ids.length} 条来源</summary>${ids.map(id=>`<p>${esc(sources?.[id]?.text||'原始记录暂不可显示')} · ${esc(date(sources?.[id]?.at))}</p>`).join('')}</details>`:'';
const countSources=v=>Array.isArray(v)?`${v.length} 条来源`:'来源未标注';
const rows=(arr,render,msg='还没有记录。')=>Array.isArray(arr)?arr.length?`<div class="list">${arr.map(render).join('')}</div>`:empty(msg):empty('数据暂不可用。');
const line=(name,detail,right='')=>`<article class="row"><div><strong>${esc(name)}</strong>${detail?`<p>${detail}</p>`:''}</div>${right?`<span class="tag">${esc(right)}</span>`:''}</article>`;
const metricBar=value=>Number.isFinite(value)?
  `<div class="bar" aria-hidden="true"><i style="width:${Math.max(0,Math.min(100,value))}%"></i></div>`:'';
const metric=(label,value)=>`<div class="measure"><div class="metric-label"><span>${esc(label)}</span><b>${esc(num(value))}</b></div>${metricBar(value)}</div>`;
function goalsList(goals,editable=false,sources={},plans=[]){
  const titles=new Map((goals??[]).map(goal=>[goal.id,goal.title]));
  return rows(goals,goal=>{
    const options=goal.status==='active'?[['paused','暂停'],['abandoned','放弃']]:
      ['paused','deferred'].includes(goal.status)?[['active','恢复'],['abandoned','放弃']]:[];
    const history=plans.filter(plan=>plan.goalId===goal.id).slice().reverse();
    const current=history.find(plan=>plan.status==='active')??history[0];
    const step=current?.steps.find(item=>['pending','in_progress','awaiting_receipt'].includes(item.status));
    const awaiting=step?.status==='awaiting_receipt';
    const summary=goal.status==='deferred'&&goal.review
      ? `<p>${esc(goal.review.reason)} · ${esc(date(goal.review.at))}复核</p>`
      : goal.status==='active'&&step&&current.status==='active'
        ? `<p><strong>${awaiting?'等待确认':'接下来'}</strong> · ${esc(step.description)}</p>`
        : goal.status==='active'&&current?.reviewReason?`<p>${esc(current.reviewReason)}</p>`:'';
    const stages=history.length?`<details class="source-detail"><summary>查看计划与回执</summary>${history.map(plan=>
      `<ol class="goal-steps">${plan.steps.map(item=>`<li><div class="goal-step-label">${esc(item.description)} <span>${esc(status(item.status))}</span></div>
      ${item.receiptEventId?sourceDetails([item.receiptEventId],sources):''}</li>`).join('')}</ol>`).join('')}</details>`:'';
    return `<article class="row goal-row"><div><strong>${esc(goal.title||'未命名目标')}</strong>
      ${goal.parentId&&titles.has(goal.parentId)?`<p>阶段目标 · ${esc(titles.get(goal.parentId))}</p>`:''}
      ${summary}${editable?stages:''}${sourceDetails(goal.sourceIds,sources)}
      ${editable&&options.length?`<div class="entry-actions">${options.map(([value,label])=>
        `<button class="secondary" data-command="goal" data-id="${esc(goal.id)}" data-value="${value}" data-expected="${esc(goal.status)}">${label}</button>`).join('')}</div>`:''}
      </div><span class="tag">${esc(status(goal.status))}</span></article>`;
  },'有了她想继续的事，就会在这里看到下一步。');
}
function growthEvidence(data){
  const habitNames={'work:rest':'先恢复再搬','work:continue':'接着搬下一趟'};
  const facts=(data.worldModel?.facts??[]).filter(record=>record.valid).slice(-8).reverse();
  const personal=[...(data.selfModel?.habits??[]),...(data.selfModel?.autobiography??[])].filter(record=>record.valid).slice(-8).reverse();
  const renderRecord=(record,title)=>`<article class="row goal-row"><div><strong>${esc(title)}</strong>
    <p>${esc(record.value)}</p>${sourceDetails(record.sourceIds,data.sources)}</div></article>`;
  return fold('她记住的稻田','growth-farm',rows(facts,record=>renderRecord(record,
    ({'farm.weather':'天气','farm.tended':'农活','farm.settled':'日结'}[record.topic]||record.label)+' · '+(record.day||'')),
    '还没有稻田记录。'))+
    fold('习惯与历程','growth-habits',rows(personal,record=>renderRecord(record,habitNames[record.label]||record.label),
    '还没有相关记录。'));
}
function actionList(actions,sources){return rows(actions,a=>`<article class="row"><div><strong>${esc(({'service.buy-rice':'准备饭菜','service.eat-rice':'吃饭','care.feed':'接受喂饭','labor.step':'工作','learning.observe':'查阅资料','image.observe':'观察图片','body.sleep':'休息','body.wake':'醒来','token.pickup':'捡起零花钱'}[a.actionType]||'处理生活事务'))}</strong><p>更新于 ${esc(date(a.updatedAt))}</p>${sourceDetails(a.sourceIds,sources)}</div><span class="tag">${esc(status(a.status))}</span></article>`,'此刻没有待执行的行动。')}
function currentHealth(body){
  if(!body)return empty('身体状态暂不可用。');
  const flags=[];
  if(body.sleeping)flags.push('正在睡觉');
  if(body.restrained)flags.push('身体被抓住或桌宠连接未确认');
  if(body.injured)flags.push('需要恢复，部分活动暂缓');
  return `${renderBodyHealth(body.health)}${flags.length?`<p class="current-flags">${flags.join(' · ')}</p>`:''}`;
}

function bodyMetrics(body){
  if(!body)return empty('身体状态暂不可用。');
  const labels={energy:'精力',stamina:'体力',hunger:'饥饿',hydration:'水分',comfort:'舒适',pain:'痛苦'};
  const items=Object.entries(labels).map(([key,label])=>metric(label,body[key]));
  return `<div class="metrics body-metrics">${items.join('')}</div>`;
}

function emotionList(emotions){
  if(!emotions)return empty('情绪状态暂不可用。');
  const labels={joy:'喜悦',sadness:'悲伤',anger:'愤怒',fear:'害怕',love:'爱',aversion:'厌恶',longing:'思念',curiosity:'好奇',loneliness:'孤独'};
  return `<dl class="emotion-list">${Object.entries(labels).map(([key,label])=>
    `<div><dt>${esc(label)}</dt><dd>${esc(num(emotions[key]))}</dd></div>`
  ).join('')}</dl>`;
}

function availableLinks(links){
  if(!links||typeof links!=='object')return '';
  const choices=[['chat','打开外部聊天'],['play','打开桌宠玩法']];
  const valid=choices.flatMap(([key,label])=>{
    try{
      if(typeof links[key]!=='string')return [];
      const url=new URL(links[key],location.origin);
      if(url.origin!==location.origin||!['http:','https:'].includes(url.protocol))return [];
      return [`<a class="secondary link-button" href="${esc(url.href)}">${esc(label)}</a>`];
    }catch{return []}
  });
  return valid.length?`<div class="actions">${valid.join('')}</div>`:'';
}

function spiritControls(s){
  if(!s)return empty('精神状态尚未同步。');
  const mode={awake:'醒着',sleep:'睡眠恢复中',nap:'打盹中'}[s.mode]||'状态待确认';
  const elapsed=s.sleepStartedAt?Math.max(0,(Date.now()-s.sleepStartedAt)/3600000):0;
  const description=s.mode==='sleep'?`已睡 ${num(elapsed)} 小时。${s.sleepRecoveryAt?'从调整后的精神力继续恢复。':`睡满 ${num(s.config.sleepHours)} 小时回满。`}`:
    s.mode==='nap'?'正在小憩，慢慢恢复精神。':`连续睡满 ${num(s.config.sleepHours)} 小时回满。`;
  return `<div class="section-line"><h2>精神力与休息</h2><span>${mode} · ${num(s.value)} / 100</span></div>
    ${metricBar(s.value)}
    <p class="state-note">${description}</p>
    <div class="actions spirit-actions">
      <button class="secondary" data-spirit="/休息" ${s.mode!=='awake'?'disabled':''}>睡一觉</button>
      <button class="secondary" data-spirit="/打盹" ${s.mode!=='awake'?'disabled':''}>打盹 20 分钟</button>
      <button class="secondary" data-spirit="/醒来" ${s.mode==='awake'?'disabled':''}>叫醒她</button>
      <button class="secondary" data-spirit="/甜食" ${s.mode!=='awake'?'disabled':''}>吃点甜食</button>
    </div>
    <p class="state-note">甜食花费四分之一碗饭的钱，补充少量精神，也会更饿。每 ${num(s.config.sweetCooldownHours)} 小时一次。</p>`;
}

function spiritAdjustment(s){
  if(!s)return '';
  return fold('手动调整精神力','current-spirit',`<form id="spirit-adjust-form" class="spirit-adjust">
    <div class="spirit-adjust-copy"><label for="spirit-value">精神力</label><p>调高时，她会记得吃了一个金色 token。调低时，她会感觉发生了一些变故。</p></div>
    <div class="spirit-adjust-controls"><input id="spirit-value" type="number" min="0" max="100" step="0.01" value="${esc(num(s.value))}" required aria-describedby="spirit-adjust-result"><button class="primary" type="submit">应用调整</button></div>
    <p id="spirit-adjust-result" role="status"></p>
  </form>`);
}

function currentActivity(d){
  const waits=[];
  if(d.runtime?.remainingBudget===0)waits.push('今日自主模型额度已用完');
  if(Array.isArray(d.runtime?.permissions)&&!d.runtime.permissions.includes('network'))waits.push('联网学习尚未授权');
  if((d.actions||[]).some(a=>a.status==='UNKNOWN'&&Date.now()-Date.parse(a.updatedAt)<300000))waits.push('最近有行动结果待确认');
  return `${waits.length?`<p class="state-note">${waits.join(' · ')}</p>`:''}
    <div class="current-activity">
      <section><h3>正在惦记</h3>${goalsList(d.activeGoals,false,d.sources)}</section>
      <section><h3>此刻的行动</h3>${actionList(d.actions,d.sources)}</section>
    </div>`;
}

function current(d={}){
  const runtime=d.runtime?.paused===true?'自主行为已暂停':d.runtime?.paused===false?'自主行为运行中':'运行状态暂不可用';
  return `<div class="grid current-grid">
    <section class="card full current-overview" aria-labelledby="current-title">
      <div class="current-intro">
        <div><h1 id="current-title">此刻的${esc(d.identity?.name||'大肥鱼')}</h1><p data-current-live="runtime">${runtime}</p></div>
        <img src="/assets/main-character.png" alt="" onerror="this.hidden=true">
      </div>
      <div data-current-live="health">${currentHealth(d.body)}</div>
      <div class="current-metrics">
        <section class="current-metric-group" aria-labelledby="current-body-title">
          <h2 id="current-body-title">身体指标</h2>
          <div data-current-live="metrics">${bodyMetrics(d.body)}</div>
        </section>
        <section class="current-metric-group" aria-labelledby="current-emotion-title">
          <h2 id="current-emotion-title">情绪</h2>
          <div data-current-live="emotions">${emotionList(d.emotions)}</div>
        </section>
      </div>
    </section>
    <section class="card full current-rest" data-current-live="spirit">${spiritControls(d.spirit)}</section>
    ${spiritAdjustment(d.spirit)}
    ${fold('目标与行动','current-activity',`<div data-current-live="activity">${currentActivity(d)}</div>`)}
    ${fold('分享图片','current-image',`<form id="image-form"><label for="image-file">选择图片</label> <input id="image-file" type="file" accept="image/png,image/jpeg,image/webp,image/gif" required><div class="actions"><button type="submit" class="secondary">分享图片</button></div><p id="image-result" role="status"></p></form>`)}
    ${availableLinks(d.links)?`<div class="full">${availableLinks(d.links)}</div>`:''}
  </div>`;
}
const recordCalendar=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Hong_Kong',year:'numeric',month:'2-digit',day:'2-digit'});
function recordDay(value){const stamp=new Date(value);return value!=null&&Number.isFinite(stamp.getTime())?recordCalendar.format(stamp):null;}
const momentClock=new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Hong_Kong',hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
const momentDayLabel=new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Hong_Kong',dateStyle:'long'});
function momentsFeed(moments){
  const today=recordDay(new Date().toISOString()),groups=new Map([[today,[]]]);
  for(const post of Array.isArray(moments)?moments:[]){
    const day=recordDay(post.at);
    if(!day)continue;
    if(!groups.has(day))groups.set(day,[]);
    groups.get(day).push(post);
  }
  return `<div class="moments-feed">${[...groups].map(([day,posts],index)=>`
    <section class="moments-day" aria-labelledby="moments-day-${index}">
      <h2 id="moments-day-${index}">${day===today?'今天':esc(momentDayLabel.format(new Date(day+'T04:00:00Z')))}</h2>
      ${posts.length?posts.map(post=>`
        <article class="moment-post">
          <div class="moment-avatar"><img src="/assets/main-character.png" alt="" loading="lazy"></div>
          <div class="moment-content">
            <div class="moment-byline"><strong>大肥鱼</strong><time datetime="${esc(post.at)}">${esc(momentClock.format(new Date(post.at)))}</time></div>
            <p class="moment-text">${esc(post.text)}</p>
            <div class="moment-actions">
              <button type="button" class="moment-chat" data-moment-id="${esc(post.id)}">聊聊这条</button>
              <details class="moment-source"><summary>发生了什么</summary><p>${esc(post.context)}</p></details>
            </div>
          </div>
        </article>`).join(''):'<p class="moments-empty">今天她还没发说说。</p>'}
    </section>`).join('')}</div>`;
}
function renderGrowth(data,placeholder){
  const tabs=[['moments','说说'],['archive','成长档案']];
  const showMoments=growthSection==='moments';
  return `<div class="growth-heading${showMoments?' is-moments':''}">
    <h1>成长</h1>
    <div class="growth-switch" role="group" aria-label="成长内容">${tabs.map(([id,label])=>`<button type="button" data-growth-section="${id}" aria-pressed="${growthSection===id}">${label}</button>`).join('')}</div>
  </div>${placeholder??(showMoments?momentsFeed(data?.moments):growth(data||{},fold('记忆星图','growth-graph',memoryGraphMarkup())))}`;
}
const deferredDayRecords=new Map();
function dailyRows(items,renderDay,timestamp,label){
  if(!Array.isArray(items))return empty('数据暂不可用。');
  const today=recordDay(new Date()),groups=new Map([[today,[]]]);
  for(const item of items){const time=Date.parse(item[timestamp]),day=recordDay(time);if(!day)continue;if(!groups.has(day))groups.set(day,[]);groups.get(day).push({item,time});}
  const earliest=[...groups.keys()].sort()[0];
  for(let day=today;day>earliest;){const previous=new Date(day+'T00:00:00Z');previous.setUTCDate(previous.getUTCDate()-1);day=previous.toISOString().slice(0,10);if(!groups.has(day))groups.set(day,[]);}
  const days=[...groups].sort(([a],[b])=>b.localeCompare(a)).map(([day,entries],index)=>{
    const content=()=>entries.length?renderDay(entries.sort((a,b)=>b.time-a.time).map(({item})=>item)):empty(day===today?'今天还没有'+label+'记录。新记录会在这里显示。':'这一天没有'+label+'记录。');
    if(index!==0)deferredDayRecords.set(day,content);
    return `<details class="record-day" data-record-day="${day}" data-disclosure="record-${label}-${day}"${index===0?' open':''}><summary><span>${day===today?'今天 · ':''}<time datetime="${day}">${day}</time></span><span class="record-count">${entries.length} 条${label}</span></summary>${index===0?content():''}</details>`;
  });
  if(label!=='记忆'||days.length<=3)return `<div class="daily-records">${days.join('')}</div>`;
  return `<div class="daily-records">
    ${days.slice(0,3).join('')}
    <details class="record-day older-records" data-disclosure="growth-older-days">
      <summary><span>更早的记录</span><span class="record-count">${days.length-3} 天</span></summary>
      <div class="daily-records">${days.slice(3).join('')}</div>
    </details>
  </div>`;
}
view.addEventListener('toggle',event=>{
  const details=event.target,day=details.dataset?.recordDay;
  const content=details.open&&details.isConnected&&deferredDayRecords.get(day);
  if(!content)return;
  details.insertAdjacentHTML('beforeend',content());
  deferredDayRecords.delete(day);
  if(view.hasAttribute('data-stale'))details.querySelectorAll('button').forEach(button=>{button.disabled=true});
},true);
const timelineClock=new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Hong_Kong',hour:'2-digit',minute:'2-digit',second:'2-digit'});
function timelineDay(events){
  const groups=[];
  for(const event of events){
    const title=event.description||event.type||'未命名事件';
    const detail=`${esc(date(event.occurredAt))} · ${esc(evidence(event.evidenceLevel))}${event.source?' · 来源：'+esc(event.source):''}${event.actorId?' · 参与者：'+esc(event.actorId):''}`;
    const key=JSON.stringify([event.type,title,detail,event.qqStatus]);
    const previous=groups.at(-1);
    if(previous?.key===key)previous.times.push(event.occurredAt);
    else groups.push({key,title,detail,qqStatus:event.qqStatus,times:[event.occurredAt]});
  }
  return rows(groups,({title,detail,qqStatus,times})=>times.length===1?line(title,detail,qqStatus):`
    <details class="row timeline-repeat">
      <summary>
        <span class="timeline-repeat-text"><strong>${esc(title)}</strong><span>${detail}</span></span>
        ${qqStatus?`<span class="tag">${esc(qqStatus)}</span>`:''}
        <span class="record-count">共 ${times.length} 条</span>
      </summary>
      <ol class="timeline-repeat-times">${times.map(at=>`<li><time datetime="${esc(at)}">${esc(timelineClock.format(new Date(at)))}</time></li>`).join('')}</ol>
    </details>`);
}
function timeline(data){return dailyRows(data,timelineDay,'occurredAt','轨迹')}
function relations(data){const names=new Map((data?.people||[]).map(p=>[p.actorId,p.displayName]));return rows(data?.items??data,r=>line(names.get(r.personId)||readable(r.personId)||'未命名人物',`熟悉度 ${esc(num(r.familiarity))} · 信任度 ${esc(num(r.trust))} · ${esc(countSources(r.sourceIds))}`),'还没有关系记录。')}
function growth(d,graph=''){
  const diaryDates=new Map(Object.entries(d.diaryDates||{}));
  const memories=Array.isArray(d.memories)?d.memories.map(m=>({...m,diaryDate:diaryDates.get(m.id),
    recordedAt:diaryDates.has(m.id)?diaryDates.get(m.id)+'T04:00:00Z':m.createdAt})):d.memories;
  const history=dailyRows(memories,entries=>rows(entries,m=>`<article class="row">
    <div><strong>${esc(m.content||'未填写内容')}</strong>
      <p>${m.diaryDate?'日记 · '+esc(m.diaryDate)+' · 整理于 ':esc(kind(m.kind))+' · '}${esc(date(m.createdAt))}${m.evidenceLevel?' · '+esc(evidence(m.evidenceLevel)):''} · ${esc(countSources(m.sourceIds))}</p>
      ${m.valid?`<div class="entry-actions">
        <button class="secondary" data-command="memory-correct" data-id="${esc(m.id)}" data-expected="${esc(m.content)}">纠正</button>
        <button class="secondary" data-command="memory-delete" data-id="${esc(m.id)}" data-expected="${esc(m.content)}">删除</button>
      </div>`:''}</div>
    ${m.valid===false?'<span class="tag">已失效</span>':''}
  </article>`),'recordedAt','记忆');
  const interests=rows(d.selfModel?.interests,i=>line(i.label||'兴趣',`${esc(i.value||'')} · ${esc(countSources(i.sourceIds))}`,i.valid===false?'已失效':''),'还没有经过证据支持的兴趣。');
  const plans=rows(d.plans,p=>`<article class="row"><div><strong>${esc(p.steps?.[0]?.description||'生活计划')}</strong>
    <p>${esc(status(p.status))}${p.reason?' · '+esc(p.reason):''}</p>${sourceDetails(p.sourceIds,d.sources)}
    <div class="plan-steps">${(p.steps||[]).map((step,i)=>`<p>${i+1}. ${esc(step.description)} · ${esc(status(step.status))}</p>`).join('')}</div>
  </div></article>`,'还没有计划记录。');
  const beliefs=rows(d.beliefs,b=>line(b.subject||'未命名认知',`${esc(b.value||'暂无内容')} · 可信度 ${esc(num(b.confidence))} · ${esc(countSources(b.sourceIds))}`,b.valid===false?'已失效':''),'还没有认知记录。');
  const strategies=rows(d.observations,o=>line(o.strategy||'未命名策略',`${esc(o.context||'情境未记录')} · ${esc(countSources(o.sourceIds))}`,o.valid===false?'已失效':o.success?'有成功记录':'未成功'),'还没有策略经验记录。');
  return `<div class="grid archive-grid">
    ${card('查找记忆','<form id="memory-search" class="search-form"><label class="visually-hidden" for="memory-query">输入记忆关键词</label><div class="actions"><input id="memory-query" maxlength="500" type="search" placeholder="输入话题或关键词" required><button class="primary" type="submit">搜索</button></div></form><div id="memory-results" aria-live="polite"></div>','full archive-search')}
    ${card('每日记忆',history,'full')}
    ${graph}
    ${growthEvidence(d)}
    ${fold('兴趣','growth-interests',interests)}
    ${fold('计划进展','growth-plans',plans)}
    ${fold('认知','growth-beliefs',beliefs)}
    ${fold('策略经验','growth-strategies',strategies)}
  </div>`;
}

function groupChatControl(d){
  const blocked=d.groupChatBlocked===true,available=typeof d.groupChatBlocked==='boolean';
  return card('QQ 群聊',`<div class="form-row group-chat-control">
    <div><strong>${available?(blocked?'已禁止':'已开启'):'状态暂不可用'}</strong>
    <p class="card-sub" id="group-chat-description">${blocked?'恢复后只接收新群消息。':'禁止后，她将收不到新群消息，私聊照常。'}</p></div>
    <button type="button" class="secondary" data-command="group-chat" data-value="${!blocked}" aria-describedby="group-chat-description" ${available?'':'disabled'}>${blocked?'恢复群聊':'禁止群聊'}</button>
  </div>`,'full settings-quick');
}

function farmWeatherControl(){
  return fold('稻田天气','settings-weather',`<form id="farm-weather-form" class="form-row">
    <div><label for="farm-weather">天气</label>
      <select id="farm-weather" name="weather" required>
        <option value="">选择天气</option><option value="sunny">晴天</option><option value="light-rain">小雨</option><option value="heavy-rain">大雨</option>
        <option value="light-hail">轻度冰雹</option><option value="heavy-hail">重度冰雹</option>
        <option value="light-typhoon">轻度台风</option><option value="heavy-typhoon">重度台风</option>
      </select><p class="card-sub" id="farm-weather-result" role="status">冰雹和台风期间暂停进田，并可能减产。</p>
    </div><button class="secondary" type="submit">应用天气</button>
  </form>`,'手动设置');
}

function settings(d){
  if(typeof d?.paused!=='boolean')return `<div class="grid">${card('自主行为',empty('设置暂不可用。'),'full')}</div>`;
  const permissions=Array.isArray(d.permissions)?d.permissions:[];
  return `<div class="grid settings-grid">
    ${card('自主行为',`<div class="form-row"><div><strong>${d.paused?'已暂停':'运行中'}</strong>
      <p class="card-sub">暂停后，她不会发起新的自主行动。</p></div>
      <button class="secondary" data-command="pause" data-value="${!d.paused}">${d.paused?'恢复自主行为':'暂停自主行为'}</button>
    </div>`,'full settings-quick')}
    ${groupChatControl(d)}
    ${renderModel(d.model,fold)}
    ${fold('权限','settings-permissions',rows(permissions,p=>`<article class="row"><strong>${esc(readable(p))}</strong>
      <button class="secondary" data-command="revoke" data-id="${esc(p)}">撤销权限</button>
    </article>`,'当前没有已授权的权限。'),`已授权 ${permissions.length} 项`)}
    ${farmWeatherControl()}
  </div>`;
}
let chatDraft='',chatFile=null,chatSending=false,chatFeedback='',pendingChat=null,chatSyncedSignature='',chatSyncing=false;
function chatMessageMarkup(items){return items.map(m=>`<article class="chat-message ${m.role==='user'?'is-user':'is-assistant'}"><div class="chat-meta">${m.role==='user'?'我':'大肥鱼'}${m.at?' · '+esc(date(m.at)):''}${m.usage?.inputTokens?' · 输入 '+esc(m.usage.inputTokens)+' / 输出 '+esc(m.usage.outputTokens)+' tokens':''}</div>${m.role==='assistant'?chatReasoningMarkup(m.reasoningId):''}<div class="chat-bubble">${esc(m.text)}${m.role==='assistant'&&typeof m.meme==='string'&&m.meme.length<=120&&!/[\/\\:\x00-\x1f]/u.test(m.meme)?`<img class="chat-meme" src="/dsh-pet-7340/pic/memes/${encodeURIComponent(m.meme)}.png" alt="${esc(m.meme)}" loading="lazy" onerror="this.hidden=true">`:''}</div></article>`).join('');}
function chatReasoningMarkup(id){
  return `<details class="chat-reasoning"${id?` data-reasoning-id="${esc(id)}"`:''}>
    <summary>思考链</summary>
    <div class="chat-reasoning-panel"><p class="chat-reasoning-status" role="status">${id?'正在读取思考链…':'这条回复没有保存思考链。'}</p></div>
  </details>`;
}
async function openChatReasoning(event){
  const details=event.target;
  if(!details.matches?.('.chat-reasoning')||!details.open)return;
  if(!details.dataset.reasoningId||details.dataset.loaded==='ready'){revealChatReasoning(details);return;}
  if(details.dataset.loaded==='pending')return;
  const status=details.querySelector('.chat-reasoning-status');
  details.dataset.loaded='pending';
  status.textContent='正在读取思考链…';
  try{
    const record=await window.lifeApi.getChatReasoning(details.dataset.reasoningId);
    const panel=details.querySelector('.chat-reasoning-panel');
    const model=document.createElement('p'),trace=document.createElement('p');
    model.className='chat-reasoning-model';
    model.textContent=[record.model,record.replyAdjusted?'最终回复经过应用调整':'',record.truncated?'记录已截断':''].filter(Boolean).join(' · ');
    trace.className='chat-reasoning-text';
    trace.textContent=record.text;
    panel.replaceChildren(model,trace);
    details.dataset.loaded='ready';
    revealChatReasoning(details);
  }catch(error){
    status.textContent=(error.message||'思考链读取失败。')+' 收起后可重新打开。';
    delete details.dataset.loaded;
  }
}
function revealChatReasoning(details){
  const log=details.closest('.chat-messages');
  if(!details.open||!log)return;
  const bounds=log.getBoundingClientRect(),row=details.getBoundingClientRect();
  if(row.top>=bounds.top&&row.top<bounds.bottom){
    log.scrollTop+=Math.max(0,Math.min(row.bottom-bounds.bottom,row.top-bounds.top));
  }
}
function chatPanel(data){
  const messages=Array.isArray(data)?data:[];chatSyncedSignature=JSON.stringify(messages);
  const items=messages;
  const pendingVisible=pendingChat&&!messages.some(m=>m.role==='user'&&m.text===pendingChat.text&&Date.parse(m.at)>=pendingChat.startedAt-1000);
  return `<section class="chat-panel" aria-label="聊天面板"><div class="chat-heading"><h1>与大肥鱼聊天</h1></div><div class="chat-messages" id="chat-messages" role="log" aria-label="聊天记录">${items.length||pendingVisible?chatMessageMarkup(items):'<p class="chat-empty">还没有聊天记录。</p>'}${pendingVisible?`<article class="chat-message is-user" data-pending-user><div class="chat-meta">我 · 发送中</div><div class="chat-bubble">${esc(pendingChat.text)}</div></article>`:''}${chatSending?'<p class="chat-pending" role="status">正在等待大肥鱼回复…</p>':''}</div><form id="chat-form" class="chat-composer"><div id="chat-quote">${chatQuoteMarkup()}</div><label class="visually-hidden" for="chat-text">消息</label><textarea id="chat-text" maxlength="${6000-momentReplyPrefix(chatMoment).length}" placeholder="写下想说的话…" required>${esc(chatDraft)}</textarea><div class="chat-tools"><div><label for="chat-image" class="chat-attach">附上图片</label><input id="chat-image" type="file" accept="image/png,image/jpeg,image/webp,image/gif"><span id="chat-file-name">${chatFile?esc(chatFile.name):'图片最大 5 MB'}</span></div><button class="primary" type="submit" ${chatSending?'disabled':''}>${chatSending?'等待回复…':'发送消息'}</button></div><p id="chat-result" role="status">${esc(chatFeedback)}</p></form></section>`;
}
const momentReplyPrefix=text=>text?`关于你这条说说「${text}」，\n`:'';
function chatQuoteMarkup(){
  if(!chatMoment)return '';
  return `<div class="chat-moment">
    <div><strong>聊聊这条说说</strong><p>${esc(chatMoment)}</p></div>
    <button class="secondary" type="button" data-remove-chat-moment>移除引用</button>
  </div>`;
}
function updateChatQuote(form){
  form.querySelector('#chat-quote').innerHTML=chatQuoteMarkup();
  form.querySelector('#chat-text').maxLength=6000-momentReplyPrefix(chatMoment).length;
}
function setupChat(){const input=view.querySelector('#chat-text'),file=view.querySelector('#chat-image'),messages=view.querySelector('#chat-messages');if(messages)messages.scrollTop=messages.scrollHeight;input?.addEventListener('input',()=>{chatDraft=input.value});input?.addEventListener('keydown',event=>{if(event.key==='Enter'&&!event.shiftKey&&!event.isComposing&&event.keyCode!==229){event.preventDefault();input.form.requestSubmit()}});file?.addEventListener('change',()=>{chatFile=file.files[0]||null;view.querySelector('#chat-file-name').textContent=chatFile?.name||'图片最大 5 MB'});}
view.addEventListener('toggle',openChatReasoning,true);
function appendChatMessage(container,role,text,meta,meme){const article=document.createElement('article');article.className='chat-message '+(role==='user'?'is-user':'is-assistant');const label=document.createElement('div');label.className='chat-meta';label.textContent=meta;const bubble=document.createElement('div');bubble.className='chat-bubble';bubble.textContent=text;if(role==='assistant'&&typeof meme==='string'&&meme.length<=120&&!/[\/\\:\x00-\x1f]/u.test(meme)){const image=document.createElement('img');image.className='chat-meme';image.src='/dsh-pet-7340/pic/memes/'+encodeURIComponent(meme)+'.png';image.alt=meme;image.addEventListener('error',()=>{image.hidden=true;});bubble.append(image);}article.append(label,bubble);container.append(article);return article;}
async function sendChat(form){
  const input=form.querySelector('#chat-text'),message=input.value.trim(),quoted=chatMoment;
  if(!message||chatSending)return;
  const text=momentReplyPrefix(quoted)+message;
  if(text.length>6000){
    chatFeedback=`这条消息最多可写 ${6000-momentReplyPrefix(quoted).length} 字，请缩短后再发送。`;
    form.querySelector('#chat-result').textContent=chatFeedback;
    return;
  }
  if(chatFile&&chatFile.size>5000000){chatFeedback='图片不能超过 5 MB，请重新选择。';form.querySelector('#chat-result').textContent=chatFeedback;return}
  const file=chatFile;pendingChat={text,startedAt:Date.now()};chatDraft='';chatMoment='';chatFile=null;chatSending=true;chatFeedback='';input.value='';updateChatQuote(form);form.querySelector('#chat-image').value='';form.querySelector('#chat-file-name').textContent='图片最大 5 MB';form.querySelector('#chat-result').textContent='';const button=form.querySelector('button[type="submit"]');button.disabled=true;button.textContent='等待回复…';
  const messages=view.querySelector('#chat-messages');messages.querySelector('.chat-empty')?.remove();appendChatMessage(messages,'user',text,'我 · 发送中').dataset.pendingUser='';const pending=document.createElement('p');pending.className='chat-pending';pending.setAttribute('role','status');pending.textContent='正在等待大肥鱼回复…';messages.append(pending);messages.scrollTop=messages.scrollHeight;input.focus();
  try{let usage,meme,reasoningId;const attachment=file?await window.lifeApi.uploadImage(file):null;const reply=await window.lifeApi.chat(text,crypto.randomUUID(),attachment?[attachment]:[],partial=>{
    if(page!=='chat')return;if(!partial){view.querySelector('[data-streaming]')?.remove();return;}const current=view.querySelector('#chat-messages');if(!current)return;
    current.querySelector('.chat-pending')?.remove();let bubble=current.querySelector('[data-streaming]');
    if(!bubble){bubble=appendChatMessage(current,'assistant',partial,'大肥鱼');bubble.dataset.streaming='';}else bubble.querySelector('.chat-bubble').textContent=partial;
    current.scrollTop=current.scrollHeight;
  },value=>{usage=value;},value=>{meme=value;},value=>{reasoningId=value;});pendingChat=null;chatSending=false;if(page==='chat'){const current=view.querySelector('#chat-messages');current?.querySelector('[data-pending-user] .chat-meta')?.replaceChildren('我');current?.querySelector('.chat-pending')?.remove();if(current){current.querySelector('[data-streaming]')?.remove();const assistant=appendChatMessage(current,'assistant',reply,usage?`大肥鱼 · 输入 ${usage.inputTokens} / 输出 ${usage.outputTokens} tokens`:'大肥鱼',meme);assistant.querySelector('.chat-bubble').insertAdjacentHTML('beforebegin',chatReasoningMarkup(reasoningId));current.scrollTop=current.scrollHeight}const b=view.querySelector('#chat-form button[type="submit"]');if(b){b.disabled=false;b.textContent='发送消息'}}}
  catch(error){pendingChat=null;chatSending=false;chatFeedback=error.message||'发送失败，请检查连接后重试。';if(!chatDraft){chatDraft=message;if(!chatMoment)chatMoment=quoted;if(page==='chat'&&view.querySelector('#chat-text')){view.querySelector('#chat-text').value=message;updateChatQuote(view.querySelector('#chat-form'))}}if(!chatFile&&file){chatFile=file;if(page==='chat'&&view.querySelector('#chat-file-name'))view.querySelector('#chat-file-name').textContent=file.name}if(page==='chat'){const current=view.querySelector('#chat-messages');const failed=current?.querySelector('[data-pending-user]');failed?.removeAttribute('data-pending-user');failed?.querySelector('.chat-meta')?.replaceChildren('我 · 未完成');current?.querySelector('.chat-pending')?.remove();current?.querySelector('[data-streaming]')?.remove();const result=view.querySelector('#chat-result'),b=view.querySelector('#chat-form button[type="submit"]');if(result)result.textContent=chatFeedback;if(b){b.disabled=false;b.textContent='发送消息'}}}
}
function render(data){
  if(page==='chat')return chatPanel(data);
  if(page==='current')return current(data||{});
  if(page==='growth')return renderGrowth(data);
  const heading=head(pages[page]);
  if(page==='settings')return heading+settings(data);
  if(page==='finance')return heading+renderFinance(data,fold);
  if(page==='companion')return heading+renderCompanion(data,fold);
  if(page==='goals')return heading+`<div class="grid">${card('全部目标',goalsList(data?.items,true,data?.sources,data?.plans),'full')}</div>`;
  if(page==='timeline')return heading+`<div class="grid">${card('按日浏览',timeline(data),'full')}</div>`;
  return heading+`<div class="grid">${renderGroupPeople(data?.people)}${fold('关系记录','relationships-records',relations(data))}</div>`;
}
const pageCache=new Map();
installGroupPeople(view,{api:()=>window.lifeApi,version:()=>currentVersion,onSaved:()=>pageCache.delete('relationships')});
const refresh=document.querySelector('#refresh'),updated=document.querySelector('#updated');
let pageRequest;
const pageKey=()=>page==='growth'?'growth:'+growthSection:page;
const pageLoaders={
  chat:(api,signal)=>api.getChatHistory(signal),current:(api,signal)=>api.getSnapshot(signal),goals:(api,signal)=>api.getGoals(signal),
  timeline:(api,signal)=>api.getTimeline(signal),relationships:(api,signal)=>api.getRelationships(signal),growth:(api,signal,section)=>api.getGrowth(section,signal),
  settings:async (api,signal)=>{const [settings,model]=await Promise.all([api.getSettings(signal),api.getModel(signal)]);return {...settings,model}},
  finance:(api,signal)=>api.getFinance(signal),companion:(api,signal)=>api.getCompanion(signal)
};
const disclosures=new Map();
function setupOpenGraph(details=view.querySelector('[data-disclosure="growth-graph"]')){
  if(!details?.open||details.dataset.ready||view.hasAttribute('data-stale'))return;
  details.dataset.ready='true';
  setupMemoryGraph(details);
}
view.addEventListener('toggle',event=>{
  const details=event.target,key=details.dataset?.disclosure;
  if(!key||!details.isConnected)return;
  disclosures.set(key,details.open);
  if(key==='growth-graph')setupOpenGraph(details);
},true);

function replaceView(html){
  const active=document.activeElement;
  const activeSection=active?.dataset.growthSection;
  const focusedSummary=active?.matches('summary')&&active.parentElement.dataset.disclosure;
  for(const details of view.querySelectorAll('[data-disclosure]'))disclosures.set(details.dataset.disclosure,details.open);
  view.innerHTML=html;
  for(const details of view.querySelectorAll('[data-disclosure]')){
    const key=details.dataset.disclosure;
    if(disclosures.has(key))details.open=disclosures.get(key);
    if(key===focusedSummary)details.querySelector('summary')?.focus({preventScroll:true});
  }
  if(activeSection)view.querySelector('[aria-pressed="true"][data-growth-section]')?.focus({preventScroll:true});
}

function markStale(stale){
  view.toggleAttribute('data-stale',stale);
  if(stale)view.querySelectorAll('button:not([data-growth-section]),input,select,textarea').forEach(control=>{control.disabled=true});
}

function showPlaceholder(title,message){
  deferredDayRecords.clear();
  delete view.dataset.pageKey;
  markStale(false);
  const content=`<div class="grid">${card(title,empty(message),'full')}</div>`;
  replaceView(page==='growth'?renderGrowth(undefined,content):head(pages[page])+content);
}

function showPage(data,{stale=false}={}){
  currentVersion=stale?null:(Number.isSafeInteger(data?.version)?data.version:null);
  deferredDayRecords.clear();
  replaceView(render(data));
  view.dataset.pageKey=pageKey();
  markStale(stale);
  if(page==='companion')companionFeedback.syncControls();
  if(page==='chat')setupChat();
  if(page==='growth'&&growthSection==='archive')setupOpenGraph();
}
async function load(mode){
  const requestedPage=page,section=growthSection,key=pageKey(),id=++requestId,cached=mode==='navigate'?pageCache.get(key):undefined;
  const keepView=view.dataset.pageKey===key;
  pageRequest?.abort();
  const controller=pageRequest=new AbortController();
  currentVersion=null;refresh.disabled=true;notice.hidden=true;
  if(cached){showPage(cached,{stale:true});updated.textContent='显示上次同步 · 正在更新';}
  else{if(!keepView)showPlaceholder('正在同步','正在读取生命状态…');updated.textContent='正在同步';}
  try{
    const data=await pageLoaders[requestedPage](window.lifeApi,controller.signal,section);
    if(id!==requestId||requestedPage!==page)return;
    pageCache.set(key,data);
    if(page==='current'&&typeof data?.runtime?.paused==='boolean')setPaused(data.runtime.paused);
    if(page==='settings'&&typeof data?.paused==='boolean')setPaused(data.paused);
    showPage(data);
    document.querySelector('#connection').textContent='已连接';document.querySelector('#connection-detail').textContent='生命状态可用';document.querySelector('.status-dot').classList.add('online');updated.textContent='已同步 '+new Date().toLocaleTimeString('zh-CN',{hour:'2-digit',minute:'2-digit'});
  }catch(err){
    if(id!==requestId||requestedPage!==page)return;
    document.querySelector('#connection').textContent='连接不可用';document.querySelector('#connection-detail').textContent='请检查生命系统';document.querySelector('.status-dot').classList.remove('online');
    if(cached||keepView){markStale(true);updated.textContent='更新失败 · 显示上次同步';}
    else{showPlaceholder('无法读取','当前数据不可用，请检查连接后刷新。');updated.textContent='同步失败';}
    notice.textContent=(cached||keepView?'显示的是上次同步内容，请刷新后操作。':'')+(err?.message||String(err));notice.hidden=false;
  }finally{
    if(id===requestId){pageRequest=undefined;refresh.disabled=false;}
  }
}
view.addEventListener('submit',async event=>{if(event.target.id==='spirit-adjust-form'){event.preventDefault();const form=event.target,input=form.querySelector('#spirit-value'),result=form.querySelector('#spirit-adjust-result'),button=form.querySelector('button');if(!input.reportValidity())return;button.disabled=true;button.textContent='保存中…';try{await window.lifeApi.manage({kind:'spirit',value:Number(input.value),requestId:crypto.randomUUID(),reason:'主动调整精神力',version:currentVersion});await load();notice.textContent='精神力已调整';notice.hidden=false}catch(error){result.textContent=error.message||'调整未完成，请刷新后重试。'}finally{if(button.isConnected){button.disabled=false;button.textContent='应用调整'}}return}if(event.target.id==='image-form'){event.preventDefault();const file=event.target.querySelector('#image-file').files[0],result=event.target.querySelector('#image-result'),button=event.target.querySelector('button');if(!file)return;if(file.size>5000000){result.textContent='图片不能超过 5 MB';return}button.disabled=true;button.textContent='分享中…';try{await window.lifeApi.uploadImage(file);result.textContent='图片已分享，可用于观察。';event.target.reset()}catch(error){result.textContent=error.message||'分享失败'}finally{button.disabled=false;button.textContent='分享图片'}return}if(event.target.id==='chat-form'){event.preventDefault();void sendChat(event.target);return}if(event.target.id!=='memory-search')return;event.preventDefault();const target=document.querySelector('#memory-results'),query=document.querySelector('#memory-query').value.trim(),button=event.target.querySelector('button');if(!query)return;button.disabled=true;try{const results=await window.lifeApi.searchMemories(query);target.innerHTML=rows(results,m=>line(m.content||'未填写内容',`${m.diaryDate?'日记 · '+esc(m.diaryDate)+' · 整理于 ':esc(kind(m.kind))+' · '}${esc(date(m.createdAt))} · ${esc(evidence(m.evidenceLevel))}`),'没有找到匹配的记忆。')}catch(error){target.textContent=error?.message||'搜索不可用，请稍后重试。'}finally{button.disabled=false}});
view.addEventListener('submit',async event=>{
  const form=event.target;
  if(form.id!=='farm-weather-form')return;
  event.preventDefault();
  const weather=form.elements.weather.value,button=form.querySelector('button'),result=form.querySelector('[role="status"]');
  if(!weather||button.disabled)return;
  button.disabled=true;
  try {
    const response=await window.lifeApi.setFarmWeather(weather);
    const field=response.field;
    const care=(field.operations??[field.operation]).map(operation=>({water:'浇水',fertilize:'施肥'})[operation]).filter(Boolean);
    const detail=field.weatherBlocked?' · 暂停进田':care.length?` · 现在可以${care.join('或')}`:'';
    result.textContent=`稻田天气已改为${field.weatherLabel}${detail}`;
  } catch(error) {
    result.textContent=error.message||'天气暂时无法更新，请重试。';
  } finally {button.disabled=false;}
});
installFinance(view,()=>load(),()=>page==='finance');
const companionFeedback=installCompanion(view,()=>load(),()=>page==='companion');
installBodyHealth(view,()=>load());
installModel(view,()=>load(),()=>page==='settings');
const dialog=document.querySelector('#edit-dialog'),form=document.querySelector('#edit-form'),save=document.querySelector('#edit-save');
document.querySelector('#open-worksite').addEventListener('click',async event=>{const button=event.currentTarget;button.disabled=true;button.textContent='正在打开…';try{await window.lifeApi.openWorksite();notice.textContent='搬砖工地已打开';notice.hidden=false;}catch(error){notice.textContent=error?.message||'工地窗口暂时无法打开';notice.hidden=false;}finally{button.disabled=false;button.textContent='打开搬砖工地';}});
document.querySelector('#open-farm').addEventListener('click',async event=>{
  const button=event.currentTarget;
  button.disabled=true;
  try {await window.lifeApi.openFarm();}
  catch(error){notice.textContent=error.message||'稻田窗口暂时无法打开';notice.hidden=false;}
  finally {button.disabled=false;}
});
const operatorButton=document.querySelector('#operator-presence');
let operatorRequest=0,operatorSaving=false;
function showOperatorMode(mode){
  operatorButton.dataset.mode=mode;
  operatorButton.textContent=mode==='gpt'?'爸爸回来了':'GPT 来了';
}
async function syncOperatorMode(){
  if(operatorSaving)return;
  const request=++operatorRequest;
  try{
    const {mode}=await window.lifeApi.getOperatorPresence();
    if(request!==operatorRequest)return;
    showOperatorMode(mode);
    operatorButton.disabled=false;
    operatorButton.removeAttribute('title');
  }catch{
    if(request===operatorRequest)operatorButton.title='暂时无法刷新身份状态';
  }
}
operatorButton.addEventListener('click',async()=>{
  if(operatorSaving||operatorButton.disabled)return;
  const next=operatorButton.dataset.mode==='gpt'?'dad':'gpt';
  ++operatorRequest;
  operatorSaving=true;
  operatorButton.disabled=true;
  operatorButton.textContent='保存中…';
  try{
    const {mode,reply}=await window.lifeApi.setOperatorPresence(next);
    showOperatorMode(mode);
    notice.textContent=reply??(mode==='gpt'?'爸爸不在，GPT 在操作。':'爸爸回来了。');
  }catch(error){
    showOperatorMode(operatorButton.dataset.mode);
    notice.textContent=error.message||'身份状态未保存，请刷新后重试。';
  }finally{
    operatorSaving=false;
    operatorButton.disabled=false;
    notice.hidden=false;
  }
});
function setPaused(value){paused=value;const b=document.querySelector('#global-pause');b.disabled=false;b.textContent=value?'恢复自主行为':'暂停自主行为';}
async function submitCommand(command){await window.lifeApi.manage(command);await load();notice.textContent='操作已保存';notice.hidden=false;}
function commandFrom(button,reason,content){const type=button.dataset.command,base={version:currentVersion,reason};return type==='group-chat'?{...base,kind:'group-chat',blocked:button.dataset.value==='true'}:type==='goal'?{...base,kind:'goal',id:button.dataset.id,status:button.dataset.value,expectedStatus:button.dataset.expected}:type==='revoke'?{...base,kind:'revoke',permission:button.dataset.id}:type==='pause'?{...base,kind:'pause',paused:button.dataset.value==='true'}:{...base,kind:'memory',id:button.dataset.id,expectedContent:button.dataset.expected,action:type==='memory-correct'?'correct':'delete',...(content!==undefined?{content}: {})};}
async function chooseCommand(button){if(!Number.isSafeInteger(currentVersion)&&button.dataset.command==='pause')await refreshHeader();if(!Number.isSafeInteger(currentVersion)){notice.textContent='状态版本不可用，请刷新后重试';notice.hidden=false;return}if(button.dataset.command==='group-chat'){button.disabled=true;const label=button.textContent;button.textContent='正在保存…';try{await submitCommand(commandFrom(button,button.dataset.value==='true'?'爸爸暂时禁止群聊':'爸爸恢复群聊'));notice.textContent=button.dataset.value==='true'?'已禁止群聊':'已恢复群聊';}catch(err){notice.textContent=err.message;notice.hidden=false;}finally{button.disabled=false;button.textContent=label;}return;}if(button.dataset.command==='pause'){button.disabled=true;try{await submitCommand(commandFrom(button,'用户调整自主状态'));setPaused(button.dataset.value==='true')}catch(err){notice.textContent=err.message;notice.hidden=false}finally{button.disabled=false}return;}pendingCommand=button;form.reset();document.querySelector('#dialog-error').textContent='';document.querySelector('#content-label').hidden=button.dataset.command!=='memory-correct';document.querySelector('#edit-content').required=button.dataset.command==='memory-correct';document.querySelector('#dialog-title').textContent=button.dataset.command==='memory-correct'?'纠正记忆':'说明这次操作';dialog.showModal();}
view.addEventListener('click',event=>{const b=event.target.closest('[data-command]');if(b)void chooseCommand(b)});
document.querySelector('#global-pause').addEventListener('click',()=>{const b=document.querySelector('#global-pause');b.dataset.command='pause';b.dataset.value=String(!paused);void chooseCommand(b)});
document.querySelector('#edit-cancel').addEventListener('click',()=>dialog.close());
form.addEventListener('submit',async event=>{event.preventDefault();if(!pendingCommand)return;const reason=document.querySelector('#edit-reason').value.trim(),content=document.querySelector('#edit-content').value.trim();if(!reason||(!document.querySelector('#content-label').hidden&&!content)){document.querySelector('#dialog-error').textContent='请填写完整内容';return}save.disabled=true;save.textContent='保存中…';try{await submitCommand(commandFrom(pendingCommand,reason,document.querySelector('#content-label').hidden?undefined:content));dialog.close()}catch(error){document.querySelector('#dialog-error').textContent=error.message||'保存失败，请重试'}finally{save.disabled=false;save.textContent='保存'}});
function syncCurrent(data){
  const holder=document.createElement('div');
  holder.innerHTML=current(data);
  for(const next of holder.querySelectorAll('[data-current-live]')){
    const target=view.querySelector(`[data-current-live="${next.dataset.currentLive}"]`);
    if(!target||target.matches(':focus-within')||target.querySelector('[aria-busy="true"], details[open]'))continue;
    const previousHealth=target.querySelector('[data-body-health]'),nextHealth=next.querySelector('[data-body-health]');
    if(previousHealth&&nextHealth?.dataset.healthStatus===previousHealth.dataset.healthStatus){
      nextHealth.querySelector('[data-care-feedback]').replaceWith(previousHealth.querySelector('[data-care-feedback]'));
    }
    target.replaceWith(next);
  }
  const spiritValue=view.querySelector('#spirit-value');
  if(spiritValue&&data.spirit&&spiritValue!==document.activeElement&&spiritValue.value===spiritValue.defaultValue){
    spiritValue.defaultValue=num(data.spirit.value);
  }
}

async function refreshHeader(){
  const revision=requestId,onCurrent=page==='current';
  try{
    const data=await (onCurrent?window.lifeApi.getSnapshot():window.lifeApi.getSettings());
    if(revision!==requestId)return;
    const nextPaused=onCurrent?data.runtime?.paused:data.paused;
    if(typeof nextPaused==='boolean')setPaused(nextPaused);
    if(Number.isSafeInteger(data.version))currentVersion=data.version;
    if(onCurrent&&!view.hasAttribute('data-stale')&&view.dataset.pageKey==='current'){
      pageCache.set('current',data);
      syncCurrent(data);
    }
  }catch{}
}

async function pollCompanionHealth(){
  const revision=requestId,panel=view.querySelector('[data-body-health]');
  if(page!=='companion'||view.hasAttribute('data-stale'))return;
  try{
    const data=await window.lifeApi.getCompanion();
    if(page!=='companion'||revision!==requestId)return;
    if(panel?.matches('[aria-busy="true"]'))return;
    syncCareAvailability(view,data.body);
    if(!panel?.isConnected)return;
    syncCompanionHealth(panel,data.body?.health);
  }catch{/* The next poll retries. */}
}
function pollHeader(){
  if(document.hidden)return;
  void syncOperatorMode();
  if(!refresh.disabled){void refreshHeader();void pollCompanionHealth();}
}
document.addEventListener('visibilitychange',pollHeader);
setInterval(pollHeader,30000);
async function syncOpenChat(){
  if(document.hidden||page!=='chat'||chatSending||chatSyncing||refresh.disabled)return;
  const revision=requestId;chatSyncing=true;
  try{const data=await window.lifeApi.getChatHistory();
    if(document.hidden||page!=='chat'||chatSending||revision!==requestId)return;
    const items=Array.isArray(data)?data:[],signature=JSON.stringify(items),messages=view.querySelector('#chat-messages');
    pageCache.set('chat',items);
    if(!messages||signature===chatSyncedSignature)return;
    const atBottom=messages.scrollHeight-messages.scrollTop-messages.clientHeight<80;
    const previous=new Map(Array.from(messages.querySelectorAll('[data-reasoning-id]'),details=>[details.dataset.reasoningId,details]));
    const active=document.activeElement;
    messages.innerHTML=items.length?chatMessageMarkup(items):'<p class="chat-empty">还没有聊天记录。</p>';
    for(const details of messages.querySelectorAll('[data-reasoning-id]')){
      const old=previous.get(details.dataset.reasoningId);
      if(old){details.replaceWith(old);if(old.contains(active))active.focus({preventScroll:true});}
    }
    chatSyncedSignature=signature;if(atBottom)messages.scrollTop=messages.scrollHeight;
  }catch{}finally{chatSyncing=false;}
}
setInterval(()=>{void syncOpenChat()},5000);

const closeDialog=document.querySelector('#close-dialog'),closeConfirm=document.querySelector('#close-confirm');
document.querySelector('#close-life').addEventListener('click',()=>{document.querySelector('#close-error').textContent='';closeDialog.showModal()});
document.querySelector('#close-cancel').addEventListener('click',()=>closeDialog.close());
closeConfirm.addEventListener('click',async()=>{closeConfirm.disabled=true;closeConfirm.textContent='正在关闭…';try{await window.lifeApi.shutdown();closeDialog.close();document.querySelector('#connection').textContent='正在关闭';document.querySelector('#connection-detail').textContent='新版实例正在退出';notice.textContent='已收到关闭请求。';notice.hidden=false;document.querySelector('#close-life').disabled=true}catch(error){document.querySelector('#close-error').textContent=error.message||'关闭请求未完成，请重试。'}finally{closeConfirm.disabled=false;closeConfirm.textContent='确认关闭'}});
function navigate(nextPage){
  if(nextPage!=='companion')companionFeedback.hide();
  page=nextPage;
  document.querySelectorAll('.life-nav button[data-page]').forEach(button=>{
    const active=button.dataset.page===page;
    button.classList.toggle('active',active);
    if(active)button.setAttribute('aria-current','page');
    else button.removeAttribute('aria-current');
  });
  document.querySelector('#crumb').textContent=pages[page][0];
  window.scrollTo(0,0);
  return load('navigate');
}
view.addEventListener('click',async event=>{
  const section=event.target.closest('[data-growth-section]');
  if(section&&section.dataset.growthSection!==growthSection){
    growthSection=section.dataset.growthSection;
    window.scrollTo(0,0);
    void load('navigate');
    return;
  }
  const postButton=event.target.closest('[data-moment-id]');
  if(postButton){
    const post=pageCache.get('growth:moments')?.moments?.find(item=>item.id===postButton.dataset.momentId);
    if(!post)return;
    chatMoment=post.text;
    await navigate('chat');
    if(page==='chat')view.querySelector('#chat-text:not(:disabled)')?.focus();
    return;
  }
  if(event.target.closest('[data-remove-chat-moment]')){
    chatMoment='';
    const form=view.querySelector('#chat-form');
    updateChatQuote(form);
    form.querySelector('#chat-text').focus();
  }
});
document.querySelectorAll('.life-nav button[data-page]').forEach(button=>button.addEventListener('click',()=>void navigate(button.dataset.page)));
window.addEventListener('focus',()=>{void syncOperatorMode();});
refresh.addEventListener('click',()=>{void syncOperatorMode();return load();});
void syncOperatorMode();
void navigate('current');

view.addEventListener('click',async event=>{const button=event.target.closest('[data-spirit]');if(!button)return;const command=button.dataset.spirit;button.disabled=true;button.setAttribute('aria-busy','true');try{const reply=await window.lifeApi.chat(command,crypto.randomUUID());await load();notice.textContent=reply;notice.hidden=false;}catch(error){notice.textContent=error.message||'暂时没能完成，请稍后再试。';notice.hidden=false;}finally{if(button.isConnected){button.disabled=false;button.removeAttribute('aria-busy');}}});
