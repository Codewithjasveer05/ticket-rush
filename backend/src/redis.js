import Redis from 'ioredis';
import { config } from './config.js';

export const redis = new Redis(config.redisUrl);

// BullMQ needs its own connections with this option
export const bullConnection = () =>
  new Redis(config.redisUrl, { maxRetriesPerRequest: null });