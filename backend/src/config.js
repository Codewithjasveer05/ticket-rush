import 'dotenv/config';

const eventId = Number(process.env.EVENT_ID || 1);

export const config = {
  port: Number(process.env.PORT || 4000),
  databaseUrl: process.env.DATABASE_URL,
  redisUrl: process.env.REDIS_URL,
  eventId,
  totalTickets: Number(process.env.TOTAL_TICKETS || 200),
  admitPerSec: Number(process.env.ADMIT_PER_SEC || 20),
  passSeconds: Number(process.env.PASS_SECONDS || 120),
  holdSeconds: Number(process.env.HOLD_SECONDS || 300),
  workMs: Number(process.env.WORK_MS || 50),
};

export const keys = {
  queue: `q:${eventId}`,
  soldOut: `soldout:${eventId}`,
  pass: (userId) => `pass:${eventId}:${userId}`,
};