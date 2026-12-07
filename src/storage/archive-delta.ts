/** A change against the stored JSON snapshot. Array entries use zero-based indices. */
export type ArchiveDelta =
  | {set:unknown}
  | {fields:Record<string,ArchiveDelta>; remove?:string[]}
  | {items:Record<string,ArchiveDelta>; length:number};

export function archiveDelta(before:unknown,after:unknown):ArchiveDelta|undefined {
  if (before===after) return;
  if (Array.isArray(before)&&Array.isArray(after)) {
    const items:Record<string,ArchiveDelta>={};
    for (let index=0;index<after.length;index++) {
      const change=archiveDelta(index<before.length?before[index]??null:undefined,after[index]??null);
      if (change) items[index]=change;
    }
    if (before.length!==after.length||Object.keys(items).length) return {items,length:after.length};
    return;
  }
  if (isRecord(before)&&isRecord(after)) {
    const entries:[string,ArchiveDelta][]=[];
    for (const key of Object.keys(after)) {
      if (after[key]===undefined) continue;
      const change=archiveDelta(Object.hasOwn(before,key)?before[key]:undefined,after[key]);
      if (change) entries.push([key,change]);
    }
    const remove=Object.keys(before).filter(key=>before[key]!==undefined&&
      (!Object.hasOwn(after,key)||after[key]===undefined));
    if (entries.length||remove.length) return {fields:Object.fromEntries(entries),...(remove.length?{remove}:{})};
    return;
  }
  return {set:after};
}

export function applyArchiveDelta(before:unknown,change:ArchiveDelta):unknown {
  if ('set' in change) return change.set;
  if ('items' in change) {
    const result=(before as unknown[]).slice(0,change.length);
    for (const [key,item] of Object.entries(change.items)) {
      const index=Number(key);
      result[index]=applyArchiveDelta(result[index],item);
    }
    return result;
  }
  const result={...before as Record<string,unknown>};
  for (const key of change.remove??[]) delete result[key];
  for (const [key,item] of Object.entries(change.fields)) {
    const previous=Object.hasOwn(result,key)?result[key]:undefined;
    Object.defineProperty(result,key,{value:applyArchiveDelta(previous,item),enumerable:true,writable:true,configurable:true});
  }
  return result;
}

export function archiveValueAt(value:unknown,path:readonly string[],delta?:ArchiveDelta):any {
  for(const key of path){
    if(delta&&'set' in delta){value=delta.set;delta=undefined;}
    if(delta&&'items' in delta){
      if(Number(key)>=delta.length)return undefined;
      delta=ownValue(delta.items,key);
    }else if(delta){
      const change=ownValue(delta.fields,key);
      if(!change&&delta.remove?.includes(key))return undefined;
      delta=change;
    }
    value=ownValue(value,key);
  }
  return delta?applyArchiveDelta(value,delta):value;
}

function ownValue(value:unknown,key:string):any {
  return value!==null&&typeof value==='object'&&Object.hasOwn(value,key)?(value as Record<string,unknown>)[key]:undefined;
}

function isRecord(value:unknown):value is Record<string,unknown> {
  return value!==null&&typeof value==='object'&&Object.getPrototypeOf(value)===Object.prototype;
}
