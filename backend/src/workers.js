import { Worker } from 'bullmq';
import { bullConnection, redis } from './redis.js';
import { pool } from './db.js';
import { config, keys } from './config.js';
import { admissionQueue } from './queues.js';

export async function startWorkers() {
  // Runs every second: lets the next few people out of the waiting room.
  await admissionQueue.upsertJobScheduler(
    'admit-every-second',
    { every: 1000 },
    { name: 'tick', data: {} }
  );

  new Worker(
    'admission',
    async () => {
      if (await redis.get(keys.soldOut)) {
        await redis.del(keys.queue); // sold out: everyone gets "sold out"
        return;
      }
      const popped = await redis.zpopmin(keys.queue, config.admitPerSec);
      if (!popped.length) return;
      const pipe = redis.pipeline();
      for (let i = 0; i < popped.length; i += 2) {
        pipe.set(keys.pass(popped[i]), '1', 'EX', config.passSeconds);
      }
      await pipe.exec();
    },
    { connection: bullConnection() }
  );

  // Runs when a 5-minute hold ends: if unpaid, give the ticket back.
  new Worker(
    'holds',
    async (job) => {
      const r = await pool.query(
        `UPDATE orders SET status = 'EXPIRED'
         WHERE id = $1 AND status = 'HELD' AND expires_at <= now()
         RETURNING id`,
        [job.data.orderId]
      );
      if (r.rowCount) await redis.del(keys.soldOut);
    },
    { connection: bullConnection() }
  );
}