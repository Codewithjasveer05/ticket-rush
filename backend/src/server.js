import express from 'express';
import path from 'path';
import fs from 'fs';
import { fileURLToPath } from 'url';
import cors from 'cors';
import { config, keys } from './config.js';
import { pool } from './db.js';
import { redis } from './redis.js';
import { createHold, countTaken } from './booking.js';
import { startWorkers } from './workers.js';
import { resetEvent } from './reset.js';

const app = express();
app.use(cors());
app.use(express.json());

const getUserId = (v) =>
  typeof v === 'string' && v.length > 0 && v.length <= 64 ? v : null;

// Stops one user from spamming the API: max 5 calls per second.
async function tooFast(userId) {
  const key = `rl:${userId}:${Math.floor(Date.now() / 1000)}`;
  const n = await redis.incr(key);
  if (n === 1) await redis.expire(key, 2);
  return n > 5;
}

async function queueState(userId) {
  if (await redis.get(keys.soldOut)) return { status: 'SOLD_OUT' };
  if (await redis.exists(keys.pass(userId))) return { status: 'ADMITTED' };
  const rank = await redis.zrank(keys.queue, userId);
  if (rank === null) return { status: 'NOT_IN_QUEUE' };
  return { status: 'WAITING', position: rank + 1, total: await redis.zcard(keys.queue) };
}

// ---------- Event info ----------
app.get('/api/events/current', async (req, res) => {
  const r = await pool.query('SELECT name, total_tickets FROM events WHERE id = $1', [config.eventId]);
  const taken = await countTaken();
  res.json({
    name: r.rows[0].name,
    total: r.rows[0].total_tickets,
    left: Math.max(0, r.rows[0].total_tickets - taken),
    queueLength: await redis.zcard(keys.queue),
  });
});

// ---------- Waiting room ----------
app.post('/api/queue/join', async (req, res) => {
  const userId = getUserId(req.body.userId);
  if (!userId) return res.status(400).json({ error: 'BAD_USER' });
  if (await tooFast(userId)) return res.status(429).json({ error: 'TOO_MANY_REQUESTS' });

  const state = await queueState(userId);
  if (state.status !== 'NOT_IN_QUEUE') return res.json(state);

  await redis.zadd(keys.queue, 'NX', Date.now(), userId);
  res.json(await queueState(userId));
});

app.get('/api/queue/status', async (req, res) => {
  const userId = getUserId(req.query.userId);
  if (!userId) return res.status(400).json({ error: 'BAD_USER' });
  if (await tooFast(userId)) return res.status(429).json({ error: 'TOO_MANY_REQUESTS' });
  res.json(await queueState(userId));
});

// ---------- Booking (needs a pass) ----------
app.post('/api/hold', async (req, res) => {
  const userId = getUserId(req.body.userId);
  if (!userId) return res.status(400).json({ error: 'BAD_USER' });
  if (!(await redis.exists(keys.pass(userId)))) {
    return res.status(403).json({ error: 'NO_PASS' });
  }
  const result = await createHold(userId);
  if (result.soldOut) return res.status(409).json({ status: 'SOLD_OUT' });
  await redis.del(keys.pass(userId));
  res.json({ order: result.order });
});

// ---------- Booking WITHOUT protection (for comparison) ----------
app.post('/api/direct/hold', async (req, res) => {
  const userId = getUserId(req.body.userId);
  if (!userId) return res.status(400).json({ error: 'BAD_USER' });
  const result = await createHold(userId);
  if (result.soldOut) return res.status(409).json({ status: 'SOLD_OUT' });
  res.json({ order: result.order });
});

// ---------- Payment (fake for now; Razorpay goes here later) ----------
app.post('/api/pay', async (req, res) => {
  const userId = getUserId(req.body.userId);
  const orderId = Number(req.body.orderId);
  if (!userId || !orderId) return res.status(400).json({ error: 'BAD_REQUEST' });
  const r = await pool.query(
    `UPDATE orders SET status = 'PAID'
     WHERE id = $1 AND user_id = $2 AND status = 'HELD' AND expires_at > now()
     RETURNING id, status, expires_at`,
    [orderId, userId]
  );
  if (!r.rowCount) return res.status(409).json({ error: 'HOLD_EXPIRED' });
  const o = r.rows[0];
  res.json({ order: { id: o.id, status: o.status, expiresAt: o.expires_at } });
});

app.get('/api/my-order', async (req, res) => {
  const userId = getUserId(req.query.userId);
  if (!userId) return res.status(400).json({ error: 'BAD_USER' });
  const r = await pool.query(
    `SELECT id, status, expires_at FROM orders
     WHERE event_id = $1 AND user_id = $2
       AND (status = 'PAID' OR (status = 'HELD' AND expires_at > now()))
     ORDER BY id DESC LIMIT 1`,
    [config.eventId, userId]
  );
  if (!r.rowCount) return res.json({ order: null });
  const o = r.rows[0];
  res.json({ order: { id: o.id, status: o.status, expiresAt: o.expires_at } });
});

// ---------- Admin protection ----------
// PUBLIC_DEMO=true: anyone can use the test controls and the simulator, with safe limits.
// ADMIN_KEY (optional): the owner sends it in the "Admin key" box to remove those limits.
// Production with neither set: admin routes are switched off.
// Local (not production): everything stays open, no limits.
const PUBLIC_DEMO = process.env.PUBLIC_DEMO === 'true';
const DEMO_MAX_USERS = 500;
const DEMO_MAX_TICKETS = 500;
const DEMO_COOLDOWN_MS = 15000;
app.use('/api/admin', (req, res, next) => {
  const key = process.env.ADMIN_KEY;
  if (key && req.get('x-admin-key') === key) return next(); // owner: no limits
  if (PUBLIC_DEMO) { req.demoLimits = true; return next(); }
  if (key) return res.status(401).json({ error: 'BAD_ADMIN_KEY' });
  if (process.env.NODE_ENV === 'production') return res.status(403).json({ error: 'ADMIN_DISABLED' });
  next();
});

// ---------- Testing helper ----------
app.post('/api/admin/reset', async (req, res) => {
  await resetEvent();
  res.json({ ok: true });
});

// Change the number of tickets without editing .env or restarting.
// Optionally clears old orders too (reset: true).
app.post('/api/admin/tickets', async (req, res) => {
  const total = Number(req.body.total);
  if (!Number.isInteger(total) || total < 1 || total > 100000) {
    return res.status(400).json({ error: 'BAD_TOTAL' });
  }
  if (req.demoLimits && total > DEMO_MAX_TICKETS) {
    return res.status(400).json({ error: 'DEMO_LIMIT' });
  }
  if (req.body.reset) await resetEvent();
  await pool.query('UPDATE events SET total_tickets = $1 WHERE id = $2', [total, config.eventId]);
  await redis.del(keys.soldOut); // so "sold out" is re-checked with the new number
  res.json({ ok: true, total });
});

// ---------- Crowd simulator (for demos) ----------
// Runs many fake people through the REAL booking code, so you can see what happens
// with and without the waiting room.
const PATIENCE_MS = 5000; // a person in "no protection" mode gives up after 5 seconds
let sim = null;
let inFlight = 0; // booking calls running inside the server right now

async function trackedHold(run, userId) {
  inFlight++;
  run.peakInside = Math.max(run.peakInside, inFlight);
  const t0 = Date.now();
  try {
    return await createHold(userId);
  } finally {
    inFlight--;
    run.slowestMs = Math.max(run.slowestMs, Date.now() - t0);
  }
}

function watchFinish(run, timers) {
  const t = setInterval(() => {
    if (run.pending <= 0 || Date.now() - run.startedAt > 90000) {
      run.finishedAt = Date.now();
      clearInterval(t);
      timers.forEach(clearInterval);
    }
  }, 300);
}

// Everyone hits the server directly, all at once.
function startDirect(run) {
  for (let i = 0; i < run.users; i++) {
    const userId = `sim-${run.id}-${i}`;
    setTimeout(async () => {
      let done = false;
      const giveUp = setTimeout(() => {
        if (!done) { done = true; run.timedOut++; run.pending--; }
      }, PATIENCE_MS);
      try {
        const r = await trackedHold(run, userId);
        if (done) { run.wasted++; return; } // person already left; server worked for nobody
        done = true;
        clearTimeout(giveUp);
        if (r.soldOut) run.soldOut++; else run.gotTicket++;
        run.pending--;
      } catch {
        if (!done) { done = true; clearTimeout(giveUp); run.errors++; run.pending--; }
      }
    }, Math.random() * 3000);
  }
  watchFinish(run, []);
}

// Everyone joins the waiting room; only people with a pass reach the booking code.
function startQueue(run) {
  const waiting = new Set();
  const admit = async (userId) => {
    try {
      const r = await trackedHold(run, userId);
      await redis.del(keys.pass(userId));
      if (r.soldOut) run.soldOut++; else run.gotTicket++;
    } catch {
      run.errors++;
    }
    run.pending--;
  };

  for (let i = 0; i < run.users; i++) {
    const userId = `sim-${run.id}-${i}`;
    setTimeout(async () => {
      try {
        if (await redis.get(keys.soldOut)) { run.soldOut++; run.pending--; return; }
        await redis.zadd(keys.queue, 'NX', Date.now(), userId);
        waiting.add(userId);
        run.inLine = waiting.size;
      } catch {
        run.errors++; run.pending--;
      }
    }, Math.random() * 3000);
  }

  let busy = false;
  const poller = setInterval(async () => {
    if (busy || !waiting.size) return;
    busy = true;
    try {
      const ids = [...waiting];
      if (await redis.get(keys.soldOut)) {
        run.soldOut += ids.length;
        run.pending -= ids.length;
        waiting.clear();
      } else {
        const pipe = redis.pipeline();
        ids.forEach((id) => pipe.exists(keys.pass(id)));
        const res = await pipe.exec();
        ids.forEach((id, k) => {
          if (res[k][1]) { waiting.delete(id); admit(id); }
        });
      }
      run.inLine = waiting.size;
    } finally {
      busy = false;
    }
  }, 500);
  watchFinish(run, [poller]);
}

app.post('/api/admin/simulate', async (req, res) => {
  const mode = req.body.mode === 'direct' ? 'direct' : 'queue';
  const users = Number(req.body.users);
  if (!Number.isInteger(users) || users < 1 || users > 5000) {
    return res.status(400).json({ error: 'BAD_USERS' });
  }
  if (req.demoLimits && users > DEMO_MAX_USERS) return res.status(400).json({ error: 'DEMO_LIMIT' });
  if (sim && !sim.finishedAt) return res.status(409).json({ error: 'ALREADY_RUNNING' });
  if (req.demoLimits && sim && Date.now() - sim.finishedAt < DEMO_COOLDOWN_MS) {
    return res.status(429).json({ error: 'COOLDOWN' });
  }

  await resetEvent(); // start clean: no old orders, empty line
  await redis.del(keys.soldOut);
  inFlight = 0;
  sim = {
    id: Date.now().toString(36), mode, users, startedAt: Date.now(), finishedAt: null,
    pending: users, gotTicket: 0, soldOut: 0, timedOut: 0, errors: 0, wasted: 0,
    inLine: 0, peakInside: 0, slowestMs: 0,
  };
  if (mode === 'direct') startDirect(sim); else startQueue(sim);
  res.json({ ok: true });
});

app.get('/api/admin/simulate/status', (req, res) => {
  if (!sim) return res.json({ sim: null });
  res.json({
    sim: { ...sim, running: !sim.finishedAt, elapsedMs: (sim.finishedAt || Date.now()) - sim.startedAt },
  });
});

// ---------- Serve the built React app (production) ----------
const dist = path.join(path.dirname(fileURLToPath(import.meta.url)), '../../frontend/dist');
if (fs.existsSync(dist)) {
  app.use(express.static(dist));
  app.get('*', (req, res, next) => {
    if (req.path.startsWith('/api')) return next();
    res.sendFile(path.join(dist, 'index.html'));
  });
}

app.use((err, req, res, next) => {
  console.error(err);
  res.status(500).json({ error: 'SERVER_ERROR' });
});

await startWorkers();
app.listen(config.port, () => console.log(`API running on http://localhost:${config.port}`));