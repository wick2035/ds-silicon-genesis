export const memoryGraphMarkup=()=>`<section class="memory-graph" aria-label="记忆星图"><div class="memory-graph-heading"><div class="memory-graph-zoom"><button class="secondary" type="button" data-graph-zoom="out" aria-label="缩小星图">−</button><button class="secondary" type="button" data-graph-zoom="in" aria-label="放大星图">+</button></div></div><form id="graph-search" class="search-form"><label for="graph-query">寻找一段经历</label><div class="actions"><input id="graph-query" type="search" maxlength="500" placeholder="输入话题或一句话"><button class="secondary" type="submit">查找</button></div></form><p id="graph-status" class="card-sub" role="status">正在寻找记忆…</p><div class="memory-graph-layout"><div class="memory-graph-canvas"><svg id="graph-svg" role="img" aria-label="记忆关系图，使用旁边的列表查看详情" viewBox="0 0 800 480"></svg></div><div class="memory-graph-side"><h3>记忆列表</h3><div id="graph-list" class="memory-graph-list"></div><div id="graph-detail" class="memory-graph-detail"></div></div></div><p class="card-sub">连线表示共同来源或词项，不代表事实上的因果关系。</p></section>`;

export function setupMemoryGraph(root){
  const form=root.querySelector('#graph-search'),svg=root.querySelector('#graph-svg'),list=root.querySelector('#graph-list'),detail=root.querySelector('#graph-detail'),status=root.querySelector('#graph-status');
  if(!form||!svg)return;let data,zoom=1,request=0,poll;
  const el=(name,attrs={})=>{const node=document.createElementNS('http://www.w3.org/2000/svg',name);for(const [k,v] of Object.entries(attrs))node.setAttribute(k,String(v));return node;};
  function select(id){const node=data?.nodes.find(n=>n.id===id);if(!node)return;detail.replaceChildren();const title=document.createElement('strong');title.textContent=node.kind==='memory'?'记忆':'聊天片段';const body=document.createElement('p');body.textContent=node.content;const meta=document.createElement('p');meta.textContent='时间：'+new Date(node.at).toLocaleString('zh-CN')+' · 来源：'+node.sourceIds.length+' 条';const related=document.createElement('p');const connections=data.edges.filter(e=>e.source===id||e.target===id);related.textContent=connections.length?'联系：'+[...new Set(connections.map(e=>e.reason))].slice(0,4).join('；'):'暂无可展示的联系';detail.append(title,body,meta,related);if(node.sources?.length){const sources=document.createElement('details'),summary=document.createElement('summary');summary.textContent='查看来源';sources.append(summary);for(const source of node.sources){const p=document.createElement('p');p.textContent=[source.speaker,source.channel,source.at?new Date(source.at).toLocaleString('zh-CN'):null,source.id].filter(Boolean).join(' · ');sources.append(p)}detail.append(sources)}for(const b of list.querySelectorAll('button'))b.setAttribute('aria-pressed',String(b.dataset.node===id));}
  function draw(){svg.replaceChildren();list.replaceChildren();detail.replaceChildren();if(!data.nodes.length){status.textContent='没有找到相关记忆。可以换个词试试。';return;}const embedding=data.embedding;status.textContent=`${data.nodes.length} 段记忆 · ${data.edges.length} 条联系${embedding?.state==='indexing'?` · 正在整理记忆 ${embedding.indexed}/${embedding.total}`:embedding?.state==='degraded'?' · 语义检索暂不可用':''}${data.reranker==='ready'?'':' · 本地重排暂不可用'}`;
    const positions=new Map();data.nodes.forEach((n,i)=>{const angle=i*2.399963,r=i===0?0:30+135*Math.sqrt(i/Math.max(1,data.nodes.length-1)),x=400+Math.cos(angle)*r*1.65,y=240+Math.sin(angle)*r;positions.set(n.id,{x,y});});
    for(const edge of data.edges){const a=positions.get(edge.source),b=positions.get(edge.target);if(a&&b)svg.append(el('line',{x1:a.x,y1:a.y,x2:b.x,y2:b.y,class:edge.kind==='source'?'graph-edge source':'graph-edge'}));}
    data.nodes.forEach((n,i)=>{const p=positions.get(n.id),circle=el('circle',{cx:p.x,cy:p.y,r:i===0?9:6,class:n.kind==='memory'?'graph-node memory':'graph-node conversation'});circle.addEventListener('click',()=>select(n.id));svg.append(circle);const b=document.createElement('button');b.type='button';b.dataset.node=n.id;b.setAttribute('aria-pressed','false');b.textContent=n.content.replace(/\s+/g,' ').slice(0,60);b.addEventListener('click',()=>select(n.id));list.append(b);});select(data.nodes[0].id);
  }
  function syncPolling(){
    clearTimeout(poll);
    if(root.open&&data?.embedding?.state==='indexing'){
      poll=setTimeout(()=>{if(root.isConnected&&root.open)void load()},5000);
    }
  }
  async function load(){
    const current=++request;
    status.textContent='正在寻找记忆…';
    try{
      const result=await window.lifeApi.getMemoryGraph(form.querySelector('input').value.trim());
      if(current!==request||!root.isConnected)return;
      data=result;
      draw();
      syncPolling();
    }catch(error){
      if(current===request)status.textContent=error.message||'星图暂时不可用，请重试。';
    }
  }
  root.addEventListener('toggle',syncPolling);
  form.addEventListener('submit',event=>{event.preventDefault();void load();});root.querySelectorAll('[data-graph-zoom]').forEach(button=>button.addEventListener('click',()=>{zoom=Math.min(2,Math.max(.75,zoom*(button.dataset.graphZoom==='in'?1.2:1/1.2)));const w=800/zoom,h=480/zoom;svg.setAttribute('viewBox',`${(800-w)/2} ${(480-h)/2} ${w} ${h}`);}));void load();
}
