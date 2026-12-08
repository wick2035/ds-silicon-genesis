export const MODEL_INPUT_CHAR_LIMIT=32768;

/** Admit complete prompt sections in priority order, reserving room for live facts. */
export function appendPromptSections(system:string, sections:string[], limit=MODEL_INPUT_CHAR_LIMIT):string {
  for(const section of sections)if(system.length+section.length<=limit)system+=section;
  return system;
}

/** Bounded JSON for optional historical context; never cut serialized JSON. */
export function promptData(value:unknown,limit:number,options:{arrayOrder?:'first'|'last';arrayLimit?:number}={}):string {
  let stringLimit=600,arrayLimit=options.arrayLimit??8;
  const project=(v:any,key=''):any=>typeof v==='string'?(/(?:^id$|Id$|Ids$)/u.test(key)?v:v.length>stringLimit?v.slice(0,stringLimit)+'…[节选]':v):
    Array.isArray(v)?(options.arrayOrder==='first'?v.slice(0,arrayLimit):v.slice(-arrayLimit)).map(item=>project(item,key)):v&&typeof v==='object'?Object.fromEntries(Object.entries(v).map(([k,item])=>[k,project(item,k)])):v;
  for(let attempt=0;attempt<12;attempt++){
    const text=JSON.stringify(project(value))??'null';
    if(text.length<=limit)return text;
    stringLimit=Math.max(40,Math.floor(stringLimit/2));arrayLimit=Math.max(1,Math.floor(arrayLimit/2));
  }
  return JSON.stringify({omitted:true,reason:'历史资料超出本轮预算，请按话题检索'});
}
