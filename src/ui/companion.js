const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const card=(title,body,cls='')=>`<section class="card full ${cls}"><h2>${esc(title)}</h2>${body}</section>`;
const stats={stamina:'体力',energy:'精力',satiety:'饱腹',hydration:'水分',comfort:'舒适',pain:'痛苦',stress:'压力',security:'安全感',affection:'亲密'};
const button=(op,value,label,extra='')=>`<button type="button" class="secondary" data-companion="${op}" data-value="${esc(value)}" ${extra}>${esc(label)}</button>`;
const field=(name,label,value,min,max)=>`<label class="companion-field"><span>${esc(label)}</span><input name="${name}" type="number" min="${min}" max="${max}" step="1" value="${esc(value)}" required></label>`;
const careActions=[['feed','喂饭'],['water','喝水'],['pet','摸头'],['accompany','陪伴'],['play','一起玩'],['soothe','安慰'],['rest','休息'],['wake','叫醒'],['explore','探索']];

function renderCareActions(body){
  const disabled=!body||body.health?.status==='unconscious';
  return careActions.map(([action,label])=>
    button('care',action,label,disabled?'data-care-unavailable disabled':'')).join('');
}

export function syncCareAvailability(view,body){
  const unavailable=!body||body.health?.status==='unconscious';
  for(const control of view.querySelectorAll('[data-companion="care"]')){
    control.toggleAttribute('data-care-unavailable',unavailable);
    control.disabled=unavailable||control.hasAttribute('data-submitting')||view.hasAttribute('data-stale');
  }
}

const temperatureChoices={cool:'偏冷 · 14°C',moderate:'适中 · 23°C',hot:'炎热 · 37°C'};
const humidityChoices={dry:'干燥 · 30%',moderate:'适中 · 50%',humid:'潮湿 · 85%'};
const bodyGrades={'健全':'well','轻伤':'mild','受损':'injured','重伤':'severe','危重':'critical'};
const careOptions=(choices,selected)=>Object.entries(choices).map(([id,label])=>`<option value="${id}"${id===selected?' selected':''}>${label}</option>`).join('');

export function renderBodyHealth(health,detailed=false){
  if(!health)return '';
  const {status,label,warmth,moisture,feel,wetness,humidity,reasons=[],symptoms=[],sheltered,settings}=health;
  const needsCare=status==='warning'||status==='critical';
  const detail=status==='unconscious'?'她会等你回来，随时可以抢救。':
    health.collapseSeconds!==undefined?`多个核心器官已衰竭，约 ${Math.max(1,Math.ceil(health.collapseSeconds/60))} 分钟后昏迷。`:
    status==='recovering'?(health.recoveryMinutes>0?`还需住院至少 ${health.recoveryMinutes} 分钟，器官全部达到 60 后可出院。`:'器官仍在恢复，全部达到 60 后可出院。'):
    sheltered&&!detailed?'她正在医院休养，出院后回到桌面。':'';
  const button=status==='unconscious'&&health.unconsciousId?`<button class="primary body-rescue" type="button" data-body-operation="body-rescue" data-episode="${esc(health.unconsciousId)}">抢救</button>`:
    needsCare&&!sheltered?'<button class="primary" type="button" data-body-operation="body-shelter" data-sheltered="true">送她去医院</button>':
    status==='stable'&&sheltered?'<button class="secondary" type="button" data-body-operation="body-shelter" data-sheltered="false">出院</button>':'';
  const exposure=sheltered?'医院':health.exposure;
  const summary=`<div class="body-health-summary">
    <div class="body-health-state"><span class="body-health-label">${esc(label)}</span><span>${esc(exposure)}</span></div>
    <dl class="body-health-senses"><div><dt>冷热</dt><dd>${esc(warmth)} <span>${esc(feel)}°C 体感</span></dd></div><div><dt>干湿</dt><dd>${esc(moisture)} <span>体表 ${esc(wetness)} / 100</span>${Number.isFinite(humidity)?`<span>空气 ${esc(humidity)}%</span>`:''}</dd></div></dl>
  </div>`;
  const alert=detail||reasons.length||symptoms.length||button?`<div class="body-health-alert"><div>${reasons.length?`<p>${reasons.map(esc).join('、')}</p>`:''}${symptoms.length?`<p>${symptoms.map(esc).join('、')}</p>`:''}${detail?`<p>${esc(detail)}</p>`:''}</div>${button}</div>`:'';
  const list=(title,items)=>`<section class="body-health-table"><h3>${title}</h3><ul>${items.map(part=>{
    const value=Math.max(0,Math.min(100,Number(part.value)||0));
    return `<li data-grade="${bodyGrades[part.grade]||'well'}"><div class="body-health-part"><strong>${esc(part.label)}</strong><span>${esc(part.grade)}</span><b>${value}<small> / 100</small></b></div>
      <meter aria-label="${esc(part.label)}健康值" min="0" max="100" value="${value}"></meter>
      <p>今日最低 ${esc(part.low)}${part.cause?` · 最近受伤 ${esc(part.cause)}`:''}</p></li>`;
  }).join('')}</ul></section>`;
  const numericEnvironment=Number.isFinite(settings?.temperature)&&Number.isFinite(settings?.humidity);
  const environmentActive=exposure==='桌面环境';
  const environmentNote=environmentActive?'温湿度影响当前体感，健康值随暴露时间变化。':
    `当前在${exposure}${Number.isFinite(health.ambient)&&Number.isFinite(humidity)?`（${health.ambient}°C · ${humidity}%）`:''}。${sheltered?'出院':'回到桌面'}后使用桌面设置。`;
  const environment=detailed&&settings?`<section>
    <form class="body-health-environment" data-body-environment data-revision="${esc(settings.revision)}">
    <div><h3>桌面环境</h3><p data-environment-note>${esc(environmentNote)}</p></div>
    ${numericEnvironment?`
      <label>温度（°C）<input name="temperature" type="number" min="-100" max="100" step="any" value="${esc(settings.temperature)}" required></label>
      <label>空气湿度（%）<input name="humidity" type="number" min="0" max="100" step="any" value="${esc(settings.humidity)}" required></label>`:
      `<label>温度<select name="temperature">${careOptions(temperatureChoices,settings.temperature)}</select></label>
      <label>空气湿度<select name="humidity">${careOptions(humidityChoices,settings.humidity)}</select></label>`}
    <button type="submit" class="secondary">保存环境</button>
    </form>
    <p class="body-health-feedback" data-environment-feedback role="status"></p>
  </section>`:'';
  return `<div class="body-health" data-body-health data-health-status="${esc(status)}" data-health-at="${esc(health.at)}" data-health-revision="${esc(settings?.revision)}">
    <div data-health-summary>${summary}${alert}</div>
    <p class="body-health-feedback" data-care-feedback role="status"></p>
    ${environment}
    ${detailed?`<div class="body-health-detail" data-health-parts>
      ${list('身体部位',health.parts||[])}
      ${list('主要器官',health.organs||[])}
    </div>`:''}
  </div>`;
}

export function syncCompanionHealth(panel,health,savedEnvironment=false){
  if(!health||panel.dataset.healthAt>health.at||Number(panel.dataset.healthRevision)>health.settings?.revision)return;
  const holder=document.createElement('div');
  holder.innerHTML=renderBodyHealth(health,true);
  const next=holder.firstElementChild;
  if(panel.dataset.healthStatus!==next.dataset.healthStatus)panel.querySelector('[data-care-feedback]').textContent='';
  panel.dataset.healthAt=next.dataset.healthAt;
  panel.dataset.healthStatus=next.dataset.healthStatus;
  panel.dataset.healthRevision=next.dataset.healthRevision;
  for(const key of ['[data-health-summary]','[data-health-parts]']){
    const previous=panel.querySelector(key);
    if(!previous.matches(':focus-within'))previous.replaceWith(next.querySelector(key));
  }
  const environment=panel.querySelector('[data-body-environment]');
  const updated=next.querySelector('[data-body-environment]');
  if(!environment||!updated||Number(updated.dataset.revision)<Number(environment.dataset.revision))return;
  if(savedEnvironment||(!environment.matches(':focus-within')&&Array.from(environment.querySelectorAll('input,select')).every(control=>
    control instanceof HTMLSelectElement?control.selectedOptions[0]?.defaultSelected:control.value===control.defaultValue))){
    environment.replaceWith(updated);
  }else{
    environment.querySelector('[data-environment-note]').textContent=updated.querySelector('[data-environment-note]').textContent;
  }
}

export function installBodyHealth(view,reload){
  async function send(panel,button,input){
    if(panel.getAttribute('aria-busy')==='true'||view.hasAttribute('data-stale'))return;
    const savingEnvironment=input.operation==='body-environment';
    const form=savingEnvironment?button.form:null;
    const fields=form?Array.from(form.querySelectorAll('input,select')):[];
    panel.setAttribute('aria-busy','true');
    button.disabled=true;
    for(const field of fields)field.disabled=true;
    const feedback=panel.querySelector(savingEnvironment?'[data-environment-feedback]':'[data-care-feedback]');
    delete feedback.dataset.error;
    feedback.textContent='正在保存…';
    try{
      const result=await window.lifeApi.updateCompanion({...input,requestId:crypto.randomUUID()});
      if(!panel.isConnected)return;
      if(savingEnvironment&&result.health){
        const {temperature,humidity}=result.health.settings;
        syncCompanionHealth(panel,result.health,true);
        feedback.textContent=`已保存 ${temperature}°C · ${humidity}%`;
        return;
      }
      await reload();
      const current=view.querySelector(savingEnvironment?'[data-environment-feedback]':'[data-care-feedback]');
      if(current)current.textContent=result.message;
    }catch(error){
      feedback.dataset.error='true';
      feedback.textContent=error.message||'操作未完成，请重试';
    }finally{
      panel.removeAttribute('aria-busy');
      button.disabled=false;
      for(const field of fields)field.disabled=false;
    }
  }
  view.addEventListener('click',event=>{
    const button=event.target.closest('[data-body-operation]');
    if(!button)return;
    const {bodyOperation:operation,sheltered,episode:episodeId}=button.dataset;
    const input=operation==='body-rescue'?{operation,episodeId}:{operation,sheltered:sheltered==='true'};
    void send(button.closest('[data-body-health]'),button,input);
  });
  view.addEventListener('submit',event=>{
    const form=event.target;
    if(!form.hasAttribute('data-body-environment'))return;
    event.preventDefault();
    const temperature=form.elements.temperature,humidity=form.elements.humidity;
    void send(form.closest('[data-body-health]'),event.submitter||form.querySelector('button'),{
      operation:'body-environment',
      temperature:temperature.type==='number'?temperature.valueAsNumber:temperature.value,
      humidity:humidity.type==='number'?humidity.valueAsNumber:humidity.value,
      expectedRevision:Number(form.dataset.revision)
    });
  });
}
const status=s=>({pending:'待处理',granted:'已授权',deferred:'暂缓',denied:'已拒绝',revoked:'已撤销',dismissed:'已取消',done:'已完成'}[s]||s||'待处理');
function budgetCard(learning,fold){
  if(!learning || !Number.isInteger(learning.limit))return fold('自主额度','companion-quota','<p class="card-sub">额度记录暂不可用。</p>');
  const used=learning.used||0,cap=Math.max(0,learning.limit-2),remaining=Math.max(0,cap-used);
  const days=Array.isArray(learning.days)?learning.days:[];
  const formatTime=value=>{const date=new Date(value);return Number.isFinite(date.valueOf())?new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Hong_Kong',hour:'2-digit',minute:'2-digit',second:'2-digit',hour12:false}).format(date):'时间未知';};
  const labels={started:'结果待确认',completed:'已完成',failed:'请求失败'};
  const activityLabels={completed:'完成',pending:'待确认',interrupted:'中断',failed:'失败',none:'未完成行动',unknown:'结果未确认'};
  const resultLabel=item=>{
    const outcome=item.activity;
    if(!outcome)return labels[item.status]||'结果待确认';
    if(outcome.status==='none'&&item.status==='failed')return '请求失败 · 未完成行动';
    const label=activityLabels[outcome.status]||'结果待确认';
    return outcome.label?outcome.label+label:label;
  };
  const confirmed=days.find(day=>day.day===learning.day)?.details?.filter(item=>item.activity?.status==='completed').length||0;
  const history=days.map((day,index)=>`<details class="quota-day" data-disclosure="quota-${esc(day.day)}" ${index===0?'open':''}><summary><span>${esc(day.day)}${day.day===learning.day?' · 今天':''}</span><span>${esc(day.used)} 次</span></summary>${(day.corrections||[]).map(c=>`<p class="quota-legacy">已按你的要求清除 ${esc(c.removed)} 次无法核实的旧版累计。</p>`).join('')}${day.unattributed?`<p class="quota-legacy">其中 ${esc(day.unattributed)} 次为旧版累计记录，缺少逐次明细。</p>`:''}${(day.details||[]).length?`<ol class="quota-list">${day.details.map(item=>`<li><time>${esc(formatTime(item.at))}</time><div><strong>${esc(item.purpose||'自主决策')}</strong><small>${esc(item.provider||'模型')} · ${esc(item.model||'未记录模型')}</small></div><span class="quota-status">${esc(resultLabel(item))}</span></li>`).join('')}</ol>`:'<p class="quota-empty">这一天没有可查看的逐次记录。</p>'}</details>`).join('');
  return fold('自主额度','companion-quota',`<div class="quota-overview">
    <div><span>今天还可主动使用</span><strong>${esc(remaining)} <small>次</small></strong></div>
    <p>已请求 ${esc(used)} 次 · 已确认行动 ${esc(confirmed)} 次<br>每日总额 ${esc(learning.limit)} 次 · 2 次留给日记与反思 · 以香港时间统计</p>
  </div><div class="quota-history">${history||'<p class="quota-empty">还没有使用记录。</p>'}</div>`,`今日剩余 ${remaining} 次`);
}
let snapshot;
const diaryGuard=day=>snapshot.diaryRevisionGuard?{expectedRevision:Number(snapshot.diaries?.[day]?.revision)||0}:{expectedText:snapshot.diaries?.[day]?.text};
export function renderCompanion(data,fold){
  snapshot=data||{};const h=snapshot.body||{},c=snapshot.config||{},a=snapshot.abilities||{},w=snapshot.wishes||[],diaries=snapshot.diaries||{},persona=snapshot.persona||{};
  const abilities=Object.entries(a).map(([id,item])=>`<article class="companion-item"><div><strong>${esc(item.title||id)}</strong><span class="tag">${esc(status(item.status))}</span></div><div class="entry-actions">${[['grant','授权'],['defer','暂缓'],['deny','拒绝'],['revoke','撤销']].filter(([x])=>({grant:'granted',defer:'deferred',deny:'denied',revoke:'revoked'}[x]!==item.status)).map(([x,l])=>button('ability',x,l,`data-id="${esc(id)}"`)).join('')}</div></article>`).join('');
  const wishes=Array.isArray(w)?w.slice().reverse().map(x=>`<article class="companion-item"><div><strong>${esc(x.topic)}</strong><span class="tag">${esc(status(x.status))}</span></div><p>${esc(a[x.ability]?.title||x.ability||'探索')}</p>${x.status==='pending'?`<div class="entry-actions">${button('explore',x.id,'开始探索')}${button('dismiss',x.id,'取消念想')}</div>`:''}</article>`).join(''):'';
  const entries=Object.entries(diaries).sort(([a],[b])=>b.localeCompare(a)).map(([day,d])=>`<details class="diary-entry" data-disclosure="diary-${esc(day)}"><summary>${esc(day)}</summary><form data-companion-form="diary" data-date="${esc(day)}"><textarea name="text" maxlength="5000" required>${esc(d.text||'')}</textarea><div class="entry-actions"><button class="primary" type="submit">保存日记</button>${button('delete-diary',day,'删除日记')}</div></form></details>`).join('');
  const versions=(persona.versions||[]).filter(v=>!v.reverted).slice().reverse().map(v=>`<article class="companion-item"><div><strong>${esc(v.reason||'人格变化')}</strong>${button('rollback',v.id,'回退至此之前')}</div></article>`).join('');
  const adjustmentGroup=(title,items)=>items?.length?`<div class="health-adjustment-group">
    <h3>${title}</h3>
    <div class="companion-fields">${items.map(item=>field('health.'+item.id,item.label,item.value,0,100)).join('')}</div>
  </div>`:'';
  const bodyAdjustment=`<form data-companion-form="body" class="body-adjustment">
    <p class="card-sub">仅保存改动的数值。身体状态仍会自然变化。</p>
    <h3>身体指标</h3>
    <div class="companion-fields">${Object.entries(stats).map(([k,l])=>field(k,l,Math.max(0,Math.min(100,Math.round(h.stats?.[k]??0))),0,100)).join('')}</div>
    ${h.adjustmentReasons?`<div class="health-adjustment-groups">
      ${adjustmentGroup('身体部位',h.health?.parts)}
      ${adjustmentGroup('主要器官',h.health?.organs)}
    </div>
    <label class="companion-text-label body-adjustment-cause">调整原因
      <textarea name="reason" maxlength="300" rows="3" aria-describedby="body-adjustment-cause-hint" placeholder="写下这次身体变化是怎么发生的"></textarea>
      <span id="body-adjustment-cause-hint">调整部位或器官时需要填写。大肥鱼会记得这次经历。</span>
    </label>`:''}
    <div class="actions"><button class="primary">保存身体调整</button></div>
  </form>`;
  const diary=`<p class="card-sub">手动整理需要真实经历和可用模型，可能消耗模拟饭钱。</p>
    <div class="care-actions">${button('job','diary','整理今日日记')}${button('job','reflect','整理成长反思')}</div>
    <form data-companion-form="diary-job" class="diary-job"><label>指定日期 <input type="date" name="date" required></label><button class="secondary">整理这天的日记</button></form>
    <div class="diary-list">${entries||'<p class="card-sub">还没有日记。</p>'}</div>`;
  const memory=`<form data-companion-form="memory"><label class="companion-text-label">内容<textarea name="text" maxlength="350" required placeholder="写下想让她记住的事"></textarea></label><div class="actions"><button class="primary">添加记忆</button></div></form>`;
  const network=`<div class="form-row"><div><strong>联网学习</strong><small>${c.networkLearning?'已开启':'已关闭'}</small></div>
    ${button('network',String(!c.networkLearning),c.networkLearning?'关闭联网':'开启联网')}</div>
    <p class="card-sub">需要同时开启联网学习并授权对应能力。</p>
    <div class="companion-list">${abilities||'<p class="card-sub">暂无能力信息</p>'}</div>`;
  const wish=`<form data-companion-form="wish" class="wish-form">
    <label>想知道什么<input name="topic" maxlength="120" required placeholder="写下你想和她一起弄明白的问题"></label>
    <label>使用能力<select name="ability">${Object.entries(a).map(([id,x])=>`<option value="${esc(id)}">${esc(x.title||id)}</option>`).join('')}</select></label>
    <button class="primary">添加念想</button>
  </form><div class="companion-list">${wishes||'<p class="card-sub">还没有念想。</p>'}</div>`;
  const config=`<form data-companion-form="config">
    <div class="companion-options">
      <label class="check-line"><input type="checkbox" name="intelligenceEnabled" ${c.intelligenceEnabled?'checked':''}> 启用自定义聪明程度</label>
      <label class="check-line"><input type="checkbox" name="diaryEnabled" ${c.diaryEnabled?'checked':''}> 自动整理日记</label>
    </div>
    <div class="companion-fields">${field('intelligence','聪明程度',c.intelligence??70,0,100)}${field('riceAppeal','白饭吸引力 %',c.riceAppeal??100,100,500)}</div>
    <h3>每日额度</h3>
    <div class="companion-fields">
      ${field('exploration.dailyRuns','每日探索次数',c.exploration?.dailyRuns??10,0,10)}
      ${field('exploration.dailySearches','每日联网搜索次数',c.exploration?.dailySearches??20,0,20)}
      ${field('exploration.dailyModelCalls','探索模型次数',c.exploration?.dailyModelCalls??20,0,20)}
      ${field('learning.dailyModelCalls','自主模型每日次数',c.learning?.dailyModelCalls??20,0,80)}
    </div>
    <h3>请求饭钱的频率</h3>
    <div class="companion-fields">
      ${field('begging.minRounds','请求饭钱最少轮数',c.begging?.minRounds??3,1,30)}
      ${field('begging.maxRounds','请求饭钱最多轮数',c.begging?.maxRounds??5,1,30)}
      ${field('begging.intervalMinutes','请求间隔（分钟）',c.begging?.intervalMinutes??10,10,1440)}
      ${field('begging.hourlyMax','每小时请求上限',c.begging?.hourlyMax??4,0,4)}
    </div>
    <div class="actions"><button class="primary">保存设置</button></div>
  </form>
  <div class="form-row companion-persona"><div><strong>人格变化</strong><small>${persona.frozen?'已冻结':'允许随经历变化'}</small></div>${button('freeze',String(!persona.frozen),persona.frozen?'恢复变化':'冻结变化')}</div>
  ${versions?`<details data-disclosure="companion-persona-history"><summary>人格变化记录</summary>${versions}</details>`:''}`;
  return `<div class="grid companion-grid">
    ${card('日常照料',`<p class="card-sub">手动照料和探索不扣模拟饭钱。</p><div class="care-actions">${renderCareActions(snapshot.body)}</div>`,'companion-care')}
    ${h.health?fold('身体健康','companion-health',renderBodyHealth(h.health,true),'',true):''}
    ${fold('手动调整身体','companion-adjust',bodyAdjustment)}
    ${fold('日记与整理','companion-diary',diary)}
    ${fold('记住一件事','companion-memory',memory)}
    ${fold('能力与联网','companion-network',network,c.networkLearning?'已开启':'已关闭')}
    ${fold('念想','companion-wishes',wish)}
    ${fold('成长配置','companion-config',config)}
    ${budgetCard(snapshot.learning,fold)}
  </div>`;
}

export function installCompanion(view,reload,isActive){
  const replies={feed:'爸爸，今天给我带了什么好吃的？',water:'爸爸，这杯水是给我的吗？',pet:'爸爸，轻轻摸一下好不好？',
    accompany:'爸爸，陪我待一会儿吧。',play:'爸爸，今天玩什么呀？',soothe:'爸爸，跟我说说话吧。',rest:'那就安静一小会儿吧。',wake:'嗯？爸爸在叫我吗？',explore:'正在回想最近有什么想弄明白的事…'};
  const feedback=document.createElement('output');
  feedback.className='companion-feedback';
  feedback.hidden=true;
  feedback.setAttribute('aria-live','polite');
  document.body.append(feedback);
  const pending=new Set();
  let latest,hideTimer;
  function hide(){
    clearTimeout(hideTimer);
    latest=undefined;
    feedback.hidden=true;
  }
  function show(label,message,phase){
    clearTimeout(hideTimer);
    const title=document.createElement('strong');
    title.textContent=label;
    const line=document.createElement('span');
    line.textContent=message;
    feedback.dataset.phase=phase;
    feedback.replaceChildren(title,line);
    feedback.hidden=false;
    if(phase!=='waiting')hideTimer=setTimeout(hide,8000);
  }
  function controlKey(control){
    const data=control.dataset;
    if(data.companion)return JSON.stringify([data.companion,data.value,data.id]);
    return JSON.stringify([control.form.dataset.companionForm,control.form.dataset.date]);
  }
  function syncControls(){
    for(const control of view.querySelectorAll('[data-companion],form[data-companion-form] button:not([type="button"])')){
      if(pending.has(controlKey(control))){
        control.disabled=true;
        control.dataset.submitting='';
      }else if(control.hasAttribute('data-submitting')){
        delete control.dataset.submitting;
        control.disabled=control.hasAttribute('data-care-unavailable')||view.hasAttribute('data-stale');
      }
    }
  }
  const send=async(input,control)=>{
    const key=controlKey(control);
    if(pending.has(key))return;
    pending.add(key);
    control.disabled=true;
    control.dataset.submitting='';
    const token=Symbol(),label=control.textContent.trim();
    latest=token;
    const reply=input.operation==='care'?replies[input.action]:undefined;
    show(label,reply??`正在提交「${label}」…`,'waiting');
    try{
      const result=await window.lifeApi.updateCompanion({...input,requestId:crypto.randomUUID()});
      if(!isActive())return;
      if(token===latest)show(label,result.message||'操作已保存',result.pending?'pending':'done');
      await reload();
    }catch(error){
      if(isActive()&&token===latest)show(label,error.message||'操作未完成','error');
    }finally{
      pending.delete(key);
      if(isActive())syncControls();
    }
  };
  view.addEventListener('click',event=>{const b=event.target.closest('[data-companion]');if(!b||!isActive()||view.hasAttribute('data-stale'))return;const op=b.dataset.companion,v=b.dataset.value;let input;
    if(op==='care')input={operation:'care',action:v};
    else if(op==='network')input={operation:'network',enabled:v==='true'};
    else if(op==='ability')input={operation:'ability',ability:b.dataset.id,action:v};
    else if(op==='freeze')input={operation:'growth',action:'freeze',frozen:v==='true'};
    else if(op==='rollback'){if(!confirm('回退会撤销这一版本及其后的变化，确定继续？'))return;input={operation:'growth',action:'rollback',id:v};}
    else if(op==='dismiss')input={operation:'wish',action:'dismiss',id:v};
    else if(op==='explore')input={operation:'job',kind:'explore',wishId:v};
    else if(op==='job')input={operation:'job',kind:v};
    else if(op==='delete-diary'){if(!confirm(`确定删除 ${v} 的日记？`))return;input={operation:'diary',action:'delete',date:v,...diaryGuard(v)};}
    if(input)void send(input,b);
  });
  view.addEventListener('submit',event=>{const f=event.target,kind=f.dataset.companionForm;if(!kind||!isActive())return;event.preventDefault();if(view.hasAttribute('data-stale'))return;if(!f.reportValidity())return;const data=new FormData(f),button=f.querySelector('button[type="submit"],button:not([type])');let input;
    if(kind==='body'){
      const changed={},health={};
      for(const field of f.querySelectorAll('input[type="number"]')){
        const value=field.valueAsNumber;
        if(value===Number(field.defaultValue))continue;
        if(field.name.startsWith('health.'))health[field.name.slice('health.'.length)]=value;
        else changed[field.name]=value;
      }
      const hasHealth=Object.keys(health).length>0;
      if(!hasHealth&&!Object.keys(changed).length){
        latest=undefined;
        show(button.textContent,'没有需要保存的身体调整','done');
        return;
      }
      const reason=String(data.get('reason')??'').trim();
      if(hasHealth&&!reason){
        latest=undefined;
        f.elements.reason.focus();
        show(button.textContent,'请填写身体部位或器官变化的原因','error');
        return;
      }
      input={operation:'adjust',stats:changed,expectedRevision:snapshot.body?.adjustmentRevision||0,
        ...(hasHealth?{health}:{}),...(reason?{reason}:{})};
    }
    else if(kind==='config'){input={operation:'config',intelligenceEnabled:data.has('intelligenceEnabled'),diaryEnabled:data.has('diaryEnabled'),intelligence:Number(data.get('intelligence')),riceAppeal:Number(data.get('riceAppeal')),exploration:{dailyRuns:Number(data.get('exploration.dailyRuns')),dailySearches:Number(data.get('exploration.dailySearches')),dailyModelCalls:Number(data.get('exploration.dailyModelCalls'))},learning:{dailyModelCalls:Number(data.get('learning.dailyModelCalls'))},begging:{minRounds:Number(data.get('begging.minRounds')),maxRounds:Number(data.get('begging.maxRounds')),intervalMinutes:Number(data.get('begging.intervalMinutes')),hourlyMax:Number(data.get('begging.hourlyMax'))}};}
    else if(kind==='wish')input={operation:'wish',action:'add',topic:data.get('topic'),ability:data.get('ability')};
    else if(kind==='memory')input={operation:'memory',action:'add',text:data.get('text')};
    else if(kind==='diary')input={operation:'diary',action:'edit',date:f.dataset.date,text:data.get('text'),...diaryGuard(f.dataset.date)};
    else if(kind==='diary-job')input={operation:'job',kind:'diary',date:data.get('date')};
    if(input)void send(input,button);
  });
  return {hide,syncControls};
}
