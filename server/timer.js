const crypto = require('crypto');
const rules = require('../public/stopwatch-rules');

const MAX_TIMERS = 64;
const EXPIRY_MS = 90 * 24 * 60 * 60 * 1000;
// Every state reply lists these, so a page newer than the running server can tell which
// buttons the server will not understand.
const ACTIONS = ['start', 'stop', 'lap', 'reset'];
// A phone with no connection keeps its tap and sends it when the connection is back.
// Older than this, the tap is refused.
const MAX_TAP_AGE_MS = 2 * 60 * 1000;
// Taps already counted, by the key the phone gave each one. A phone that never heard the
// answer sends the same tap again, and it must not count twice.
const MAX_COUNTED = 512;
const counted = [];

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
    timers[id] = { ...rules.blank(), updatedAt: now };
    save();
    return send(res, 200, { id });
  }
  const id = url.searchParams.get('id');
  const timer = /^[a-f0-9]{32}$/.test(id || '') && timers[id];
  if (!timer || now - timer.updatedAt > EXPIRY_MS) return send(res, 404, { error: 'This timer has expired or the link is incomplete.' });
  rules.normalize(timer);
  const reply = () => send(res, 200, { ...timer, actions: ACTIONS, serverAt: Date.now() });
  if (route === '/api/timer/state' && req.method === 'GET') return reply();
  if (route !== '/api/timer/tap' || req.method !== 'POST') return send(res, 404, { error: 'Unknown timer endpoint.' });

  const { key, action, revision, localAt, offsetMs, uncertaintyMs } = body || {};
  const tapKey = typeof key === 'string' && /^[a-z0-9]{8,40}$/i.test(key) ? `${id}:${key}` : null;
  if (tapKey && counted.includes(tapKey)) return reply();

  // A tap is measured against the phone's calibrated clock, not arrival time.
  // Reject old or implausible events instead of inventing a finish time.
  const at = localAt + offsetMs;
  if (![localAt, offsetMs, uncertaintyMs, at].every(Number.isFinite) || uncertaintyMs < 0 || uncertaintyMs > 1500) {
    return send(res, 400, { error: 'That tap came without a usable time.' });
  }
  if (at < now - MAX_TAP_AGE_MS) return send(res, 400, { error: 'That tap is too old to count.' });
  // A tap cannot come from the future: the phone's clock sync has slipped, and it should
  // measure again before retrying.
  if (at > now + uncertaintyMs + 100) return send(res, 400, { error: 'The clock sync slipped. Try again.', resync: true });
  if (!ACTIONS.includes(action)) return send(res, 400, { error: 'Unknown timer action.' });
  // A lap only adds to the list, so two phones lapping at once both count. Everything
  // else must be based on the timer as the phone last saw it.
  if (action !== 'lap' && revision !== timer.revision) return send(res, 409, { error: 'The other phone already changed the timer.' });
  const next = rules.applyTap(timer, action, at, uncertaintyMs);
  if (typeof next === 'string') return send(res, 409, { error: next });
  Object.assign(timer, next, { updatedAt: now });
  if (tapKey) {
    counted.push(tapKey);
    if (counted.length > MAX_COUNTED) counted.shift();
  }
  save();
  return reply();
}

module.exports = { handleTimer, MAX_TAP_AGE_MS };
