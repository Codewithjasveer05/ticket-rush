import { useEffect, useState } from 'react';

let adminKey = ''; // only needed when the app is online

async function api(path, options = {}) {
  const res = await fetch('/api' + path, {
    headers: { 'Content-Type': 'application/json', 'x-admin-key': adminKey },
    ...options,
  });
  let data = {};
  try {
    data = await res.json();
  } catch {
    data = {};
  }
  return { ok: res.ok, status: res.status, data };
}

function getUserId() {
  let id = localStorage.getItem('userId');
  if (!id) {
    id = 'u-' + Math.random().toString(36).slice(2, 10);
    localStorage.setItem('userId', id);
  }
  return id;
}

const userId = getUserId();
const post = (path, body) => api(path, { method: 'POST', body: JSON.stringify(body) });

export default function App() {
  const [view, setView] = useState('loading');
  const [info, setInfo] = useState(null);
  const [position, setPosition] = useState(null);
  const [order, setOrder] = useState(null);
  const [secondsLeft, setSecondsLeft] = useState(0);
  const [note, setNote] = useState('');

  // Event info (tickets left, people in line)
  useEffect(() => {
    const load = async () => {
      const r = await api('/events/current');
      if (r.ok) setInfo(r.data);
    };
    load();
    const t = setInterval(load, 2000);
    return () => clearInterval(t);
  }, []);

  // On page load: do I already have an order?
  useEffect(() => {
    (async () => {
      const r = await api('/my-order?userId=' + userId);
      if (r.ok && r.data.order) {
        setOrder(r.data.order);
        setView(r.data.order.status === 'PAID' ? 'paid' : 'held');
      } else {
        setView('home');
      }
    })();
  }, []);

  // While waiting: check my position every 1.5 seconds
  useEffect(() => {
    if (view !== 'waiting') return;
    const t = setInterval(async () => {
      const r = await api('/queue/status?userId=' + userId);
      if (r.status === 429) return;
      const s = r.data.status;
      if (s === 'ADMITTED') setView('admitted');
      else if (s === 'SOLD_OUT') setView('soldout');
      else if (s === 'NOT_IN_QUEUE') {
        setNote('Your spot expired. Please join the line again.');
        setView('home');
      } else if (s === 'WAITING') setPosition(r.data.position);
    }, 1500);
    return () => clearInterval(t);
  }, [view]);

  // While holding: countdown timer
  useEffect(() => {
    if (view !== 'held' || !order) return;
    const tick = () => {
      const left = Math.max(0, Math.round((new Date(order.expiresAt) - Date.now()) / 1000));
      setSecondsLeft(left);
      if (left === 0) {
        setNote('Your hold expired. The ticket went back on sale.');
        setView('home');
      }
    };
    tick();
    const t = setInterval(tick, 1000);
    return () => clearInterval(t);
  }, [view, order]);

  const joinLine = async () => {
    setNote('');
    const r = await post('/queue/join', { userId });
    if (r.status === 429) return setNote('Too many clicks. Wait a second.');
    const s = r.data.status;
    if (s === 'SOLD_OUT') setView('soldout');
    else if (s === 'ADMITTED') setView('admitted');
    else if (s === 'WAITING') {
      setPosition(r.data.position);
      setView('waiting');
    }
  };

  const getTicket = async (path) => {
    setNote('');
    setView('working');
    const r = await post(path, { userId });
    if (r.ok) {
      setOrder(r.data.order);
      setView(r.data.order.status === 'PAID' ? 'paid' : 'held');
    } else if (r.status === 409) {
      setView('soldout');
    } else {
      setNote('Could not get a ticket (' + (r.data.error || r.status) + ').');
      setView('home');
    }
  };

  const pay = async () => {
    const r = await post('/pay', { userId, orderId: order.id });
    if (r.ok) {
      setOrder(r.data.order);
      setView('paid');
    } else {
      setNote('Your hold expired before payment.');
      setView('home');
    }
  };

  const newGuest = () => {
    localStorage.removeItem('userId');
    location.reload();
  };

  // Test controls: change ticket count and/or clear everything
  const [newTotal, setNewTotal] = useState('');
  const [keyInput, setKeyInput] = useState('');
  const applyTotal = async (reset) => {
    const total = Number(newTotal || info?.total);
    const r = await post('/admin/tickets', { total, reset });
    if (r.status === 401 || r.status === 403) return setNote('Wrong or missing admin key.');
    if (r.data.error === 'DEMO_LIMIT') return setNote('The live demo allows up to 500 tickets.');
    if (!r.ok) return setNote('Enter a whole number of tickets (1 or more).');
    if (reset) localStorage.removeItem('userId');
    location.reload();
  };

  // Crowd simulator: many fake people use the real booking code
  const [simUsers, setSimUsers] = useState('400');
  const [sim, setSim] = useState(null);
  const runSim = async (mode) => {
    const r = await post('/admin/simulate', { mode, users: Number(simUsers) });
    if (r.status === 401 || r.status === 403) return setNote('Wrong or missing admin key.');
    if (r.status === 409) return setNote('A simulation is already running. Wait for it to finish.');
    if (r.status === 429) return setNote('Please wait a few seconds before running another simulation.');
    if (r.data.error === 'DEMO_LIMIT') return setNote('The live demo allows up to 500 people.');
    if (!r.ok) return setNote('Enter a number of people from 1 to 5000.');
    setNote('');
    setSim({
      mode, running: true, elapsedMs: 0, pending: Number(simUsers), gotTicket: 0, soldOut: 0,
      timedOut: 0, errors: 0, wasted: 0, inLine: 0, peakInside: 0, slowestMs: 0,
    });
  };
  useEffect(() => {
    if (!sim || !sim.running) return;
    const t = setInterval(async () => {
      const r = await api('/admin/simulate/status');
      if (r.ok && r.data.sim) setSim(r.data.sim);
    }, 500);
    return () => clearInterval(t);
  }, [sim && sim.running]);

  const [showTools, setShowTools] = useState(
    typeof window !== 'undefined' && window.innerWidth >= 860
  );

  return (
    <div className="wrap">
      <div className="layout">
      <div className="card">
        <h1>{info ? info.name : 'Ticket Rush'}</h1>
        <div className="muted">You are: {userId}</div>

        {info && (
          <div className="stats">
            <div>Tickets left<b>{info.left} / {info.total}</b></div>
            <div>People in line<b>{info.queueLength}</b></div>
          </div>
        )}

        {view === 'loading' && <p>Loading…</p>}

        {view === 'home' && (
          <>
            <button onClick={joinLine}>Buy ticket (with waiting room)</button>
            <button className="alt" onClick={() => getTicket('/direct/hold')}>
              Buy ticket (no protection)
            </button>
          </>
        )}

        {view === 'working' && <p>Talking to the server… this can be slow without protection.</p>}

        {view === 'waiting' && (
          <>
            <p>You are in the waiting room.</p>
            <div className="big">#{position ?? '…'}</div>
            <p className="muted">Keep this page open. We will let you in when it is your turn.</p>
          </>
        )}

        {view === 'admitted' && (
          <>
            <p className="ok"><b>It is your turn!</b> You have 2 minutes to continue.</p>
            <button onClick={() => getTicket('/hold')}>Hold my ticket</button>
          </>
        )}

        {view === 'held' && order && (
          <>
            <p>Ticket held for you. Pay before the timer ends.</p>
            <div className="big">
              {Math.floor(secondsLeft / 60)}:{String(secondsLeft % 60).padStart(2, '0')}
            </div>
            <button onClick={pay}>Pay now (demo payment)</button>
          </>
        )}

        {view === 'paid' && order && (
          <>
            <p className="ok"><b>Booked!</b> Your ticket number is #{order.id}.</p>
          </>
        )}

        {view === 'soldout' && <p className="bad"><b>Sorry, sold out.</b></p>}

        {note && <div className="note">{note}</div>}

        <button className="alt" onClick={newGuest}>Pretend to be a new person</button>
      </div>

      <div className="card tools">
        <div className="toolsHead">
          <b>Test controls</b>
          <button className="alt small" onClick={() => setShowTools(!showTools)}>
            {showTools ? 'Hide' : 'Show'}
          </button>
        </div>

        {showTools && (
          <>
            <div className="muted">Admin key (optional: only the owner needs it)</div>
            <input
              type="password"
              placeholder="Admin key"
              value={keyInput}
              onChange={(e) => { setKeyInput(e.target.value); adminKey = e.target.value; }}
            />

            <div className="muted" style={{ marginTop: 16 }}>Tickets</div>
            <input
              type="number"
              min="1"
              placeholder={'Total tickets (now ' + (info ? info.total : '…') + ')'}
              value={newTotal}
              onChange={(e) => setNewTotal(e.target.value)}
            />
            <div className="row">
              <button className="alt" onClick={() => applyTotal(false)}>Set tickets</button>
              <button className="alt" onClick={() => applyTotal(true)}>Set + reset all</button>
            </div>

            <div className="muted" style={{ marginTop: 16 }}>
              Crowd simulator (tip: set tickets to 200 first)
            </div>
            <input
              type="number"
              min="1"
              max="5000"
              placeholder="Number of people"
              value={simUsers}
              onChange={(e) => setSimUsers(e.target.value)}
            />
            <div className="row">
              <button className="alt" disabled={sim && sim.running} onClick={() => runSim('direct')}>
                NO protection
              </button>
              <button className="alt" disabled={sim && sim.running} onClick={() => runSim('queue')}>
                WITH waiting room
              </button>
            </div>

            {sim && (
              <div className="simbox">
                <div className="simtitle">
                  <b>{sim.mode === 'direct' ? 'No protection' : 'With waiting room'}</b>
                  <span>{(sim.elapsedMs / 1000).toFixed(1)} s {sim.running ? '· running…' : '· finished'}</span>
                </div>
                <div className="simgrid">
                  <div><span>Got a ticket</span><b>{sim.gotTicket}</b></div>
                  <div><span>Told “sold out”</span><b>{sim.soldOut}</b></div>
                  <div className={sim.timedOut ? 'badtile' : ''}><span>Gave up after 5 s</span><b>{sim.timedOut}</b></div>
                  <div className={sim.errors ? 'badtile' : ''}><span>Errors</span><b>{sim.errors}</b></div>
                  <div><span>Still waiting</span><b>{sim.pending}</b></div>
                  {sim.mode === 'queue'
                    ? <div><span>In waiting room</span><b>{sim.inLine}</b></div>
                    : <div className={sim.wasted ? 'badtile' : ''}><span>Work wasted on people who left</span><b>{sim.wasted}</b></div>}
                  <div><span>Most requests inside server at once</span><b>{sim.peakInside}</b></div>
                  <div><span>Slowest server response</span><b>{sim.slowestMs} ms</b></div>
                </div>
              </div>
            )}
          </>
        )}
      </div>
      </div>
    </div>
  );
}