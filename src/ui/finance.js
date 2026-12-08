const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const fmt=v=>typeof v==='number'&&Number.isFinite(v)?new Intl.NumberFormat('zh-CN',{maximumFractionDigits:2}).format(v):'暂不可用';
const date=v=>{const d=new Date(v);return Number.isNaN(d.valueOf())?'时间未知':d.toLocaleString('zh-CN',{year:'numeric',month:'short',day:'numeric',hour:'2-digit',minute:'2-digit'});};
const costLabels={feed:'大白饭',riceSeed:'水稻种子（每束）',chat:'聊天',whisper:'碎碎念',diary:'日记',explore:'一次探索'};
const stateLabels={offered:'旧任务待处理',queued:'待开始',working:'工作中',paused:'已暂停',unpaid:'等待结薪',paid:'已结清',declined:'未接下',cancelled:'已取消'};
let current=null,pending=null,busy=false;

const feedback=area=>`<p class="finance-feedback" data-finance-feedback="${area}" role="status"></p>`;

function foodList(food){
  const labels={available:'可食用',eating:'正在吃',unconfirmed:'结果待核对'};
  return `<ul class="food-stock-list">${food.map(({meal,index})=>`<li>
    <div><strong>${esc(meal.name||'大白饭')}</strong><span>${meal.source==='cooker'?'电饭锅':'冰箱'} · ${esc(labels[meal.status]||meal.status)}</span></div>
    ${meal.status==='unconfirmed'?`<div class="food-stock-actions">
      <button type="button" class="secondary" data-rice-action="reconcile" data-food-index="${index}">核对结果</button>
      <button type="button" class="secondary" data-rice-action="discard" data-food-index="${index}">作废这碗</button>
    </div>`:''}
  </li>`).join('')}</ul>`;
}

function foodSection(food,fold){
  const meals=food.map((meal,index)=>({meal,index}));
  const unconfirmed=meals.filter(({meal})=>meal.status==='unconfirmed');
  const stock=meals.filter(({meal})=>meal.status!=='unconfirmed');
  return `${unconfirmed.length?`<section class="card full food-stock">
    <h2>待核对的熟饭</h2><p class="finance-note">进食结果尚未确认。作废不会再次扣钱，也不会补加饱腹。</p>
    ${foodList(unconfirmed)}${feedback('food')}
  </section>`:''}
  ${fold('冰箱与熟饭','finance-stock',stock.length?foodList(stock):'<p class="finance-note">暂时没有现成饭。</p>',`${stock.length} 碗`)}`;
}

function taskFields(trips,wage,min=1){
  return `<div class="offer-fields">
    <label>趟数<input name="trips" type="number" min="${min}" max="500" step="1" value="${esc(trips)}" required></label>
    <label>总工钱<input name="wage" type="number" min="1" max="1000000" step="1" value="${esc(wage)}" required></label>
  </div>`;
}

function currentTask(labor,fold){
  const c=labor?.current;
  if(!c)return '<p class="finance-note">当前没有搬砖任务。</p>';
  const action=(name,label)=>`<button type="button" class="secondary" data-finance-action="${name}" data-id="${esc(c.id)}">${label}</button>`;
  return `<div class="section-line"><strong>已完成 ${esc(c.done)} / ${esc(c.trips)} 趟</strong><span class="tag">${esc(stateLabels[c.status]||c.status)}</span></div>
    <p class="finance-note">${c.wageUnspecified?'工钱未填写':`约定 ${fmt(c.wage)} token`} · 已支付 ${fmt(c.paid)} token</p>
    <p class="finance-note">${esc(c.forced?'强制搬砖中，当前批次全部完成后可以更改任务。':c.status==='paused'?'任务已暂停，后续任务继续等待。':c.workPermit?labor.execution?.message||'放下砖后计入进度。':'她会根据状态决定何时开工。')}</p>
    ${c.forced?'':`<div class="entry-actions">
      ${c.status==='working'?action('pause','暂停任务'):''}
      ${c.status==='paused'?action('resume','恢复任务'):''}
      ${action('cancel','取消任务')}
    </div>${fold('调整当前任务','finance-adjust-task',`<form id="labor-adjust-form" class="offer-form">${taskFields(c.trips,c.wage,Math.max(1,c.done||0))}<button class="secondary">保存调整</button></form>`)}`}`;
}

function laborRows(history){
  return `<div class="finance-list">${history.map(x=>`<div>
    <strong>${esc(x.done||0)} / ${esc(x.trips)} 趟 · 已付 ${fmt(x.paid)} token</strong>
    <span>${esc(stateLabels[x.status]||x.status)} · ${x.wageUnspecified?'工钱未填写':`约定 ${fmt(x.wage)} token`}</span>
    ${['cancelled','unpaid'].includes(x.status)?`<form data-history-payment="true" data-id="${esc(x.id)}" class="finance-form">
      <label>本次给多少<input name="amount" type="number" min="0" max="1000000" step="1" value="0" required></label>
      <button class="secondary">记录付款</button>
    </form>`:''}
  </div>`).join('')}</div>`;
}

export function renderFinance(data,fold){
  current=data;
  const w=data?.wallet,history=data?.labor?.history||[],queue=data?.labor?.queue||[],events=data?.events||[];
  if(!w||!Number.isFinite(w.balance)||typeof w.frozen!=='boolean'||!data.costs)return '<div class="grid"><section class="card full"><h2>饭钱暂不可用</h2><p>请刷新后重试。</p></section></div>';
  const unpaid=history.filter(x=>x.status==='unpaid');
  const closed=history.filter(x=>x.status!=='unpaid');
  const seeds=data.seedShop;
  const seedShop=seeds?`<section class="card full seed-shop">
    <div class="section-line"><h2>水稻种子</h2><span>库存 ${fmt(seeds.stock)} / ${fmt(seeds.limit)} 束</span></div>
    <p class="finance-note">每季用 ${fmt(seeds.perSeason)} 束 · ${seeds.stock===seeds.limit?'库存已满':seeds.maxPurchase<1?'饭钱不足':`每束 ${fmt(seeds.charge)} token`}</p>
    ${seeds.maxPurchase>0?`<form id="seed-purchase-form" class="finance-form">
      <label>购买数量（束）<input name="count" type="number" min="1" max="${esc(seeds.maxPurchase)}" step="1" value="1" required></label>
      <button class="secondary">购买种子<span> · ${fmt(seeds.charge)} token</span></button>
    </form>`:''}
    ${feedback('seeds')}
  </section>`:'';
  const field=(key,label)=>`<label>${label}<span class="price-input"><input name="${key}" type="number" min="0" max="100000" step="0.01" required value="${esc(data.costs[key])}"><span>token</span></span></label>`;
  const queued=queue.length?`<div class="finance-list labor-queue">${queue.map((x,i)=>`<div><strong>等待 ${i+1} · ${esc(x.trips)} 趟 · ${fmt(x.wage)} token</strong><span>已完成 ${esc(x.done||0)} 趟</span>${x.forced?'':`<button type="button" class="secondary" data-finance-action="cancel" data-id="${esc(x.id)}">取消此任务</button>`}</div>`).join('')}</div>`:'<p class="finance-note">暂无排队任务。</p>';
  return `<div class="grid finance-grid">
    <section class="card full finance-wallet">
      <div class="finance-balance">
        <div><h2>模拟饭钱</h2><div class="balance-number">${fmt(w.balance)} <span>token</span></div><p class="finance-note">独立于真实 API 计费。</p></div>
        <div class="freeze-control"><strong>${w.frozen?'日常消耗已冻结':'日常消耗进行中'}</strong>
          <button type="button" class="secondary" data-finance-action="freeze">${w.frozen?'恢复日常消耗':'冻结日常消耗'}</button>
          <p class="finance-note">冻结后，抖落的钱仍会扣除。</p>
        </div>
      </div>
      <form id="wallet-form" class="finance-form">
        <label>调整余额<select name="action"><option value="add">增加</option><option value="subtract">减少</option><option value="set">设为</option></select></label>
        <label>金额<span class="price-input"><input name="amount" type="number" min="0" max="1000000000" step="0.01" required placeholder="输入金额"><span>token</span></span></label>
        <button class="primary">更新余额</button>
      </form>
      ${feedback('wallet')}
    </section>
    <section class="card full finance-work">
      <div><h2>当前搬砖任务</h2>${currentTask(data.labor,fold)}</div>
      <form id="labor-offer-form" class="offer-form">
        <h2>新增任务</h2>${taskFields(1,100)}<button class="primary">新增任务</button>
      </form>
      ${feedback('labor-current')}
    </section>
    ${unpaid.length?`<section class="card full finance-pay"><h2>待结薪</h2>${laborRows(unpaid)}${feedback('labor-unpaid')}</section>`:''}
    ${foodSection(data.food||[],fold)}
    ${seedShop}
    ${fold('排队任务','finance-queue',queued+feedback('labor-queue'),`${queue.length} 项`)}
    ${fold('工作历史','finance-history',(closed.length?laborRows(closed):'<p class="finance-note">还没有已结束的任务。</p>')+feedback('labor-history'),`${closed.length} 项`)}
    ${fold('日常消费价格','finance-costs',`<form id="cost-form"><div class="cost-fields">${Object.entries(costLabels).map(([k,v])=>field(k,v)).join('')}</div><button class="primary">保存价格</button></form>${feedback('costs')}`)}
    ${fold('近期饭钱与工钱操作','finance-events',events.length?`<div class="finance-list">${events.map(e=>`<div><strong>${esc(e.text)}</strong><span>${esc(date(e.ts))}</span></div>`).join('')}</div>`:'<p class="finance-note">还没有相关操作记录。</p>',`${events.length} 条`)}
  </div>`;
}

export function installFinance(view,reload,isActive){
  async function send(input,feedback){
    if(busy)return;busy=true;
    const signature=JSON.stringify(input);if(!pending||pending.signature!==signature)pending={signature,id:crypto.randomUUID()};
    const controls=view.querySelectorAll('button:enabled,input:enabled,select:enabled');controls.forEach(el=>el.disabled=true);
    feedback.textContent='正在保存…';
    try{
      const result=await window.lifeApi.updateFinance({...input,requestId:pending.id});
      pending=null;
      if(!isActive())return;
      await reload();
      if(!isActive())return;
      const target=view.querySelector(`[data-finance-feedback="${feedback.dataset.financeFeedback}"]`);
      const message=input.kind==='rice-resolution'?result?.message||'核对已完成。':
        input.kind==='farm-seeds'?`已买入 ${input.count} 束。`:'已保存。';
      if(target)target.textContent=message;
      else if(!view.hasAttribute('data-stale')){
        const notice=document.querySelector('#notice');
        notice.textContent=message;
        notice.hidden=false;
      }
    }catch(error){feedback.textContent=(error?.message||'保存失败')+'；可检查后重试。';}
    finally{
      busy=false;
      if(!view.hasAttribute('data-stale'))controls.forEach(el=>el.disabled=false);
    }
  }
  view.addEventListener('input',event=>{
    const input=event.target;
    if(!isActive()||input.name!=='count'||input.form?.id!=='seed-purchase-form')return;
    input.form.querySelector('button span').textContent=input.validity.valid?` · ${fmt(input.valueAsNumber*current.seedShop.charge)} token`:'';
  });
  view.addEventListener('submit',event=>{
    const form=event.target;if(!['wallet-form','cost-form','seed-purchase-form','labor-offer-form','labor-adjust-form','labor-pay-form'].includes(form.id)&&!form.dataset.historyPayment)return;
    event.preventDefault();
    if(!isActive()||!current||busy||view.hasAttribute('data-stale'))return;
    const f=new FormData(form);
    const feedback=form.closest('.card, [data-disclosure="finance-history"], [data-disclosure="finance-costs"]').querySelector('.finance-feedback');
    let input;
    if(form.id==='wallet-form')input={kind:'wallet',action:f.get('action'),amount:Number(f.get('amount')),expectedBalance:current.wallet.balance,expectedFrozen:current.wallet.frozen};
    else if(form.id==='cost-form')input={kind:'costs',costs:Object.fromEntries(Object.keys(costLabels).map(k=>[k,Number(f.get(k))]))};
    else if(form.id==='seed-purchase-form')input={kind:'farm-seeds',count:Number(f.get('count')),unitCharge:current.seedShop.charge};
    else if(form.id==='labor-offer-form'||form.id==='labor-adjust-form')input={kind:'labor',action:form.id==='labor-adjust-form'?'adjust':'offer',...(form.id==='labor-adjust-form'?{id:current.labor.current.id}:{}),trips:Number(f.get('trips')),wage:Number(f.get('wage'))};
    else input={kind:'labor',action:form.dataset.historyPayment==='true'?'settle-cancelled':'pay',id:form.dataset.historyPayment==='true'?form.dataset.id:current.labor.current.id,amount:Number(f.get('amount'))};
    void send(input,feedback);
  });
  view.addEventListener('click',event=>{
    if(!isActive()||view.hasAttribute('data-stale'))return;
    const riceButton=event.target.closest('[data-rice-action]');
    if(riceButton&&current&&!busy){const item=current.food?.[Number(riceButton.dataset.foodIndex)];if(item?.status==='unconfirmed')void send({kind:'rice-resolution',action:riceButton.dataset.riceAction,actionId:item.actionId,itemId:item.id},riceButton.closest('.food-stock').querySelector('.finance-feedback'));return;}
    const button=event.target.closest('[data-finance-action]');if(!button||!current||busy)return;
    const action=button.dataset.financeAction,input=action==='freeze'?{kind:'wallet',action,frozen:!current.wallet.frozen,expectedBalance:current.wallet.balance,expectedFrozen:current.wallet.frozen}:{kind:'labor',action,id:button.dataset.id};
    const feedback=button.closest('.card, [data-disclosure="finance-queue"]').querySelector('.finance-feedback');void send(input,feedback);
  });
}
