import { pool } from './db.js';
import { redis } from './redis.js';
import { config, keys } from './config.js';
import { holdsQueue } from './queues.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// A ticket is "taken" if it is paid, or held and the hold has not expired yet.
const TAKEN_SQL = `
  SELECT count(*)::int AS taken FROM orders
  WHERE event_id = $1
    AND (status = 'PAID' OR (status = 'HELD' AND expires_at > now()))`;

export async function countTaken() {
  const r = await pool.query(TAKEN_SQL, [config.eventId]);
  return r.rows[0].taken;
}

function shape(row) {
  return { id: row.id, status: row.status, expiresAt: row.expires_at };
}

// Safe booking: lock the event row so two people can never get the same ticket.
export async function createHold(userId) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('SELECT id FROM events WHERE id = $1 FOR UPDATE', [config.eventId]);

    const existing = await client.query(
      `SELECT * FROM orders
       WHERE event_id = $1 AND user_id = $2
         AND (status = 'PAID' OR (status = 'HELD' AND expires_at > now()))
       LIMIT 1`,
      [config.eventId, userId]
    );
    if (existing.rowCount) {
      await client.query('COMMIT');
      return { order: shape(existing.rows[0]) };
    }

    const events = await client.query('SELECT total_tickets FROM events WHERE id = $1', [config.eventId]);
    const total = events.rows[0].total_tickets;
    const taken = (await client.query(TAKEN_SQL, [config.eventId])).rows[0].taken;

    if (taken >= total) {
      await client.query('ROLLBACK');
      await redis.set(keys.soldOut, '1');
      return { soldOut: true };
    }

    // Simulates slow work (payment checks, etc). This is why capacity is limited.
    await sleep(config.workMs);

    const inserted = await client.query(
      `INSERT INTO orders (event_id, user_id, status, expires_at)
       VALUES ($1, $2, 'HELD', now() + ($3 || ' seconds')::interval)
       RETURNING *`,
      [config.eventId, userId, String(config.holdSeconds)]
    );
    await client.query('COMMIT');

    const order = inserted.rows[0];
    await holdsQueue.add('expire', { orderId: order.id }, {
      delay: config.holdSeconds * 1000,
      removeOnComplete: true,
      removeOnFail: true,
    });

    if (taken + 1 >= total) await redis.set(keys.soldOut, '1');
    return { order: shape(order) };
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}