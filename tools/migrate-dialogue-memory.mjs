import fs from 'node:fs/promises';
import pg from 'pg';
import {ChatArchiveReader} from '../dist/storage/chat-write.js';
import {appendDialogueCorrections} from '../dist/host/dialogue-evidence.js';

const apply=process.argv.includes('--apply');
const {connection}=JSON.parse(await fs.readFile(new URL('../data/dsh/dsh-pet/companion/postgres.json',import.meta.url),'utf8'));
const db=new pg.Client(connection);
await db.connect();
try{
  await db.query(apply?'BEGIN':'BEGIN READ ONLY');
  if(apply&&!(await db.query("SELECT pg_try_advisory_xact_lock(hashtextextended('silicon_genesis:writer',0)) AS acquired")).rows[0].acquired)
    throw Error('存档正在使用，需要先正常退出大肥鱼');
  const archive=new ChatArchiveReader();
  const {rows}=await db.query('SELECT pet_id FROM silicon_genesis.life_state_base ORDER BY pet_id');
  const results=[],changes=[];
  for(const {pet_id:id} of rows){
    const previous=await archive.read(db,id,apply);
    if(!previous)throw Error('存档在试算期间消失');
    const next={...previous,life:{...previous.life,memories:[...previous.life.memories]}};
    const added=appendDialogueCorrections(next.life);
    if(added&&apply){next.version++;changes.push({previous,next});}
    results.push({version:next.version,events:next.life.events.length,added,total:next.life.memories.filter(m=>m.valid&&m.dialogueCorrection).length});
  }
  let backup;
  if(changes.length){
    const directory=new URL('../data/backups/',import.meta.url);
    await fs.mkdir(directory,{recursive:true});
    backup='dialogue-memory-'+new Date().toISOString().replace(/[:.]/gu,'-')+'.json';
    await fs.writeFile(new URL(backup,directory),JSON.stringify({envelopes:changes.map(({previous})=>previous)}),{flag:'wx',mode:0o600,flush:true});
    for(const {previous,next} of changes){
      if(!await archive.write(db,previous.version,next))throw Error('存档版本已变化');
    }
  }
  await db.query('COMMIT');
  console.log(JSON.stringify({apply,backup,results}));
}catch(error){await db.query('ROLLBACK');throw error;}
finally{await db.end();}
