import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import pg from 'pg';
import {writeChatEnvelope,ChatArchiveReader} from '../dist/storage/chat-write.js';

const file=new URL('../data/dsh/dsh-pet/companion/postgres.json',import.meta.url);
let config;
try{config=JSON.parse(await readFile(file,'utf8')).connection;}catch(error){if(error.code!=='ENOENT')throw error;}
test('chat deltas survive rereads, roll back atomically and fold into a normal write',{skip:!config},async()=>{
  const client=new pg.Client(config);
  await client.connect();
  try{
    await client.query('CREATE TEMP TABLE chat_test_anchor(id int)');
    const db={query:(sql,args)=>client.query(sql.replaceAll('silicon_genesis.','pg_temp.'),args)};
    const schema=(await readFile(new URL('../src/storage/schema.sql',import.meta.url),'utf8'))
      .replace('CREATE SCHEMA IF NOT EXISTS silicon_genesis;','');
    await db.query(schema);
    await db.query(schema);
    let expected={version:0,petId:'main',legacy:{usage:{count:0},other:42,chatTurns:{old:{status:'completed'}}},humanity:{},life:{events:[],memories:[],invalidSources:{}}};
    await db.query('INSERT INTO silicon_genesis.life_state(pet_id,version,payload) VALUES ($1,0,$2)', ['main',expected]);
    const reader=new ChatArchiveReader();
    async function reserve(rollback=false){
      await db.query('BEGIN');
      const before=await reader.read(db,'main',true),after=structuredClone(before);
      assert.deepEqual(before,expected);
      after.version++;after.legacy.usage.count++;after.legacy.chatTurns['t'+after.version]={status:'running'};after.life.events.push({id:'chat-'+after.version});
      after.life.memories.push({id:'memory-'+after.version});
      await writeChatEnvelope(db,before,after);
      await db.query(rollback?'ROLLBACK':'COMMIT');
      if(!rollback)expected=after;
      assert.deepEqual((await db.query('SELECT payload FROM silicon_genesis.life_state')).rows[0].payload,expected);
      assert.deepEqual(await new ChatArchiveReader().read(db,'main'),expected);
    }
    await reserve();await reserve(true);await reserve();
    assert.equal((await db.query('SELECT version::text FROM silicon_genesis.life_state_base')).rows[0].version,'0');
    expected.version++;delete expected.legacy.other;
    await db.query('UPDATE silicon_genesis.life_state SET version=$1,payload=$2 WHERE pet_id=$3 AND version=$4',[expected.version,expected,'main',expected.version-1]);
    assert.deepEqual(await reader.read(db,'main'),expected);
    assert.equal((await db.query('SELECT chat_patch FROM silicon_genesis.life_state_base')).rows[0].chat_patch,null);
    const previous=structuredClone(expected);expected.version++;expected.life.events.shift();
    await writeChatEnvelope(db,previous,expected);
    assert.deepEqual(await reader.read(db,'main'),expected);
    await db.query('DELETE FROM silicon_genesis.life_state WHERE pet_id=$1',['main']);
    assert.equal(await reader.read(db,'main'),null);
  }finally{await client.end();}
});
