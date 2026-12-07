import {readFile} from 'node:fs/promises';
import {recoverBodyObservations} from '../storage/impact-journal.js';
import {ChatArchiveReader} from '../storage/chat-write.js';
import { PostgresKernelStore, type BodyProjection, type LegacyProjection, type Queryable } from '../storage/postgres.js';
import { UnitOfWork, type Pool } from '../storage/uow.js';
import { PostgresWakeCoordinator } from './wake-coordinator.js';
import { WriterLease } from './writer-lease.js';

/** Call explicitly at startup. All writes and wake transactions use the very
 * session holding the advisory lock; a lost session rolls back its transaction. */
export async function openLifeStores(pool: Pool & Queryable, body: BodyProjection, legacy: LegacyProjection) {
  const lease = new WriterLease(pool);
  await lease.acquire();
  try {
    const source = await lease.query(`SELECT source_revision::text,source_checksum FROM silicon_genesis.legacy_import WHERE source_key='desktop-pet'`);
    if (source.rows.length !== 1 || !source.rows[0].source_revision || !source.rows[0].source_checksum)
      throw new Error('新版尚未完成独立导入');
    const layout=await lease.query("SELECT to_regclass('silicon_genesis.life_state_base') IS NOT NULL AS available");
    const archive=layout.rows[0]?.available?new ChatArchiveReader():undefined;
    if(archive){
      const schema=await lease.query('SELECT 1 FROM silicon_genesis.schema_version WHERE version=7');
      if(schema.rows.length===0)throw Error('存档存储需要升级，请先运行 tools/database.mjs schema');
    }
    const journal=await lease.query("SELECT to_regclass('silicon_genesis.pending_body_observation') AS present");
    if(!journal.rows[0]?.present)await lease.query(await readFile(new URL('../../src/storage/impact-journal.sql',import.meta.url),'utf8'));
    const client=await lease.connect();
    try{
      await client.query('BEGIN');
      await recoverBodyObservations(client,archive);
      await client.query('COMMIT');
    }catch(error){await client.query('ROLLBACK');throw error;}
    finally{client.release();}
    const store = new PostgresKernelStore(lease,body,lease,legacy,pool,archive);
    const unitOfWork = new UnitOfWork(lease,lease,archive);
    const wakes = new PostgresWakeCoordinator(lease,lease);
    return {lease,store,unitOfWork,wakes,archive};
  } catch (error) { await lease.close(); throw error; }
}
