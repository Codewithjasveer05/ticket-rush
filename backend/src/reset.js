import { pool } from './db.js';
import { redis } from './redis.js';
import { config, keys } from './config.js';

export async function resetEvent() {
  await pool.query('DELETE FROM orders WHERE event_id = $1', [config.eventId]);
  await redis.del(keys.queue, keys.soldOut);

  let cursor = '0';
  do {
    const [next, found] = await redis.scan(cursor, 'MATCH', `pass:${config.eventId}:*`, 'COUNT', 500);
    cursor = next;
    if (found.length) await redis.del(...found);
  } while (cursor !== '0');
}