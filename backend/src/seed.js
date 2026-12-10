import { pool } from './db.js';
import { redis } from './redis.js';
import { config } from './config.js';

await pool.query(`
  CREATE TABLE IF NOT EXISTS events (
    id INT PRIMARY KEY,
    name TEXT NOT NULL,
    total_tickets INT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS orders (
    id SERIAL PRIMARY KEY,
    event_id INT NOT NULL REFERENCES events(id),
    user_id TEXT NOT NULL,
    status TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    expires_at TIMESTAMPTZ NOT NULL
  );
  CREATE INDEX IF NOT EXISTS orders_event_status ON orders (event_id, status);
`);

await pool.query(
  `INSERT INTO events (id, name, total_tickets) VALUES ($1, $2, $3)
   ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name, total_tickets = EXCLUDED.total_tickets`,
  [config.eventId, 'Big Concert 2027', config.totalTickets]
);

console.log('Database ready. Event created with', config.totalTickets, 'tickets.');
await pool.end();
redis.disconnect();