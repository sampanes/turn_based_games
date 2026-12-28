const crypto = require('crypto');

const MAX_TIMERS = 64;
const EXPIRY_MS = 90 * 24 * 60 * 60 * 1000;

function handleTimer(req, res, url, body, db, save, send) {
  const now = Date.now();
  if (!db.timers) db.timers = {};
  const timers = db.timers;
  const route = url.pathname;
  if (route === '/api/timer/create' && req.method === 'POST') {
    for (const [id, timer] of Object.entries(timers)) {
      if (now - timer.updatedAt > EXPIRY_MS) delete timers[id];
    }
    if (Object.keys(timers).length >= MAX_TIMERS) return send(res, 503, { error: 'Too many timers.' });
    const id = crypto.randomBytes(16).toString('hex');
    timers[id] = { revision: 0, startedAt: null, stoppedAt: null, startError: null, errorMs: null, updatedAt: now };
    save();
    return send(res, 200, { id });
  }
  const id = url.searchParams.get('id');
  const timer = /^[a-f0-9]{32}$/.test(id || '') && timers[id];
  if (!timer || now - timer.updatedAt > EXPIRY_MS) return send(res, 404, { error: 'This timer has expired or the link is incomplete.' });
  const reply = () => send(res, 200, { ...timer, serverAt: Date.now() });
  if (route === '/api/timer/state' && req.method === 'GET') return reply();
  if (route !== '/api/timer/tap' || req.method !== 'POST') return send(res, 404, { error: 'Unknown timer endpoint.' });

  // A tap is measured against the phone's calibrated clock, not arrival time.
  // Reject old or implausible events instead of inventing a finish time.
  const { action, revision, localAt, offsetMs, uncertaintyMs } = body || {};
  const at = localAt + offsetMs;
  if (![localAt, offsetMs, uncertaintyMs, at].every(Number.isFinite) || uncertaintyMs < 0 || uncertaintyMs > 1000 || at < now - 5000 || at > now + uncertaintyMs + 100) {
    return send(res, 400, { error: 'Timing connection is stale. Wait for sync and try again.' });
  }
  if (revision !== timer.revision) return send(res, 409, { error: 'The other phone already changed the timer.' });
  const running = timer.startedAt !== null && timer.stoppedAt === null;
  if (action === 'start' && !running) {
    timer.startedAt = at;
    timer.stoppedAt = null;
    timer.startError = uncertaintyMs;
    timer.errorMs = null;
  } else if (action === 'stop' && running && at >= timer.startedAt) {
    timer.stoppedAt = at;
    timer.errorMs = Math.ceil(timer.startError + uncertaintyMs);
  } else {
    return send(res, 409, { error: 'The timer changed. Try again.' });
  }
  timer.updatedAt = now;
  timer.revision++;
  save();
  return reply();
}

module.exports = { handleTimer };
