import { Queue } from 'bullmq';
import { bullConnection } from './redis.js';

export const holdsQueue = new Queue('holds', { connection: bullConnection() });
export const admissionQueue = new Queue('admission', { connection: bullConnection() });