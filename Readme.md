# TicketRush

A ticket booking backend that stays stable when thousands of people try to buy a few tickets at once.

## What it does

Normally, every buyer's request hits the server at the same moment. The server slows down and most people time out.

TicketRush puts a **waiting room** in front of it:

1. Buyers join a line stored in Redis.
2. A worker lets 20 people per second through (this is the backpressure).
3. Only people who got through can book. The booking locks the event row in PostgreSQL, so a ticket is never sold twice.
4. A booked ticket is held for 5 minutes. If it is not paid, it goes back on sale.

## Results

Built-in simulator, 400 users, 200 tickets, one local machine:

| | Without waiting room | With waiting room |
|---|---|---|
| Got a ticket | 110 | 200 |
| Timed out | 290 | 0 |
| Peak requests inside the server | 345 | 31 |

## Tech stack

Node.js, Express, PostgreSQL, Redis, BullMQ, React, Docker

## Getting started

Requirements: Node.js 18+ and Docker.

**1. Create the settings file**

```bash
cp backend/.env.example backend/.env
```

**2. Install packages**

```bash
npm run install:all
```

**3. Start PostgreSQL and Redis**

```bash
npm run db
```

**4. Create the tables and the event** (wait a few seconds after step 3)

```bash
npm run seed
```

**5. Start the app**

```bash
npm run dev
```

Open http://localhost:5173

Steps 2 to 4 only need to be done once. After that, run `npm start` to bring everything up.
Prefer one command for the first time? `npm run setup` does steps 2 to 4 for you.

## Commands

| Command | What it does |
|---|---|
| `npm run setup` | First-time setup: install, start databases, seed |
| `npm start` | Start databases, backend and frontend |
| `npm run dev` | Start backend and frontend only |
| `npm run db` | Start PostgreSQL and Redis |
| `npm run seed` | Create the tables and the event |
| `npm run install:all` | Install all packages |

## Try the simulator

On the page, open **Test controls**. Set tickets to `200`, then run **NO protection** and **WITH waiting room** with 400 people and compare.

## Limitations

Payment is simulated, there is no login, and the admin endpoints have no password. This is a learning project, not production software.