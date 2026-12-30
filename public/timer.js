const rules = StopwatchRules;
const clock = document.getElementById('clock');
const stateLabel = document.getElementById('state');
const quality = document.getElementById('quality');
const tap = document.getElementById('tap');
const tapLabel = document.getElementById('tapLabel');
const resetButton = document.getElementById('reset');
const lapButton = document.getElementById('lap');
const sweepArc = document.getElementById('sweepArc');
const lapCount = document.getElementById('lapCount');
const bestLap = document.getElementById('bestLap');
const lapList = document.getElementById('laps');
const share = document.getElementById('share');
const notice = document.getElementById('notice');
const link = document.getElementById('link');
const newTimer = document.getElementById('new');
const debugLine = document.getElementById('debug');
const storageKey = 'sharedStopwatchId';
const POLL_MS = 400;
const BURST = 4;
const POLL_TIMEOUT_MS = 2500;
const TAP_TIMEOUT_MS = 4000;
// A tap that has not reached the server is kept this long. The server refuses one older
// than two minutes.
const KEEP_TAP_MS = 100000;
// One lost check-in is not worth a message. This long without an answer is.
const OFFLINE_AFTER_MS = 2000;
// This many taps can wait at once. More than that is a stuck button, not timing.
const MAX_WAITING = 8;
// A tap that has waited this long says so under the clock.
const SLOW_TAP_MS = 700;
// Added to a tap's error bound when the phone slept between the tap and sending it, and
// the wall clock had to measure the gap.
const SLEPT_EXTRA_MS = 20;
// Two clocks drift apart by at most about this fraction. It only matters for a tap sent late.
const DRIFT = 0.0001;
const CHANGED = 'The other phone already changed the timer.';
const TOO_LATE = 'That tap could not reach the server in time.';
const OLD_SERVER = 'Lap and Reset need the server restarted. It is running an older version.';
const localNow = () => performance.timeOrigin + performance.now();
const sync = ClockSync.createClockSync();
const params = new URLSearchParams(location.search);
const debug = params.has('debug');
let id = params.get('timer');
let state = null;
// Taps the screen already shows and the server has not confirmed yet, oldest first. A
// tap is never refused for want of a connection: it waits here until it can be sent.
let waiting = [];
let failing = false;
let fails = 0;
let heardAt = performance.now();
let inFlight = null;
let pollTimer = null;
let expired = false;
let serverBehind = false;
let sticky = '';
let noteTimer = null;
let debugShown = '';
let lapsShown = '';
let sweepShown = '';
const pressedAt = new Map();

debugLine.hidden = !debug;

async function request(action, body, timeoutMs) {
  const url = new URL(`api/timer/${action}`, location.href);
  if (id) url.searchParams.set('id', id);
  const response = await fetch(url, {
    method: body ? 'POST' : 'GET', cache: 'no-store',
    headers: body ? { 'Content-Type': 'application/json' } : {},
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout ? AbortSignal.timeout(timeoutMs) : undefined,
  });
  const result = await response.json();
  if (!response.ok) {
    const error = new Error(result.error || 'Timer unavailable.');
    error.status = response.status;
    error.resync = !!result.resync;
    throw error;
  }
  return result;
}

// The line at the bottom. note() is about something that just happened and clears itself;
// stick() is a problem that stays until it is fixed.
function note(text) {
  clearTimeout(noteTimer);
  notice.textContent = text || sticky;
  if (text) noteTimer = setTimeout(() => { notice.textContent = sticky; }, 5000);
}
function stick(text) { sticky = text; note(''); }

function remember() {
  const url = new URL(location.href);
  url.searchParams.set('timer', id);
  history.replaceState(null, '', url);
  try { localStorage.setItem(storageKey, id); } catch {}
  share.disabled = false;
}

async function create() {
  id = (await request('create', {}, TAP_TIMEOUT_MS)).id;
  remember();
}

function accept(next) {
  if (state && next.revision < state.revision) return;
  state = rules.normalize(next);
  // A server started before a button existed does not list it. Say so, and leave the
  // button off, instead of offering a tap the server will refuse.
  const behind = !Array.isArray(state.actions);
  if (behind !== serverBehind) { serverBehind = behind; stick(behind ? OLD_SERVER : ''); }
}

const offered = action => !!state && (state.actions || ['start', 'stop']).includes(action);

// One request at a time: a caller that asks while one is out waits for that one.
function poll() {
  if (expired || !id) return Promise.resolve();
  if (!inFlight) inFlight = checkIn().finally(() => { inFlight = null; });
  return inFlight;
}

async function checkIn() {
  try {
    const sentAt = localNow();
    const wallSentAt = Date.now();
    const next = await request('state', null, POLL_TIMEOUT_MS);
    sync.add(sentAt, localNow(), next.serverAt, wallSentAt, Date.now());
    accept(next);
    failing = false;
    heardAt = performance.now();
    deliver();
  } catch (error) {
    failing = true;
    fails++;
    if (error.status === 404) expire(error.message);
    else if (waiting.length && !waiting[0].sending && localNow() - waiting[0].localAt > KEEP_TAP_MS) giveUp(TOO_LATE);
  }
}

function expire(message) {
  expired = true;
  waiting = [];
  newTimer.hidden = false;
  stick(message);
}

// A few round trips back to back, so a waiting tap goes out soon after the page opens or
// the phone wakes, instead of waiting out the polling interval.
async function resync() {
  for (let i = 0; i < BURST && !expired; i++) await poll();
}

function startPolling() { if (!pollTimer) pollTimer = setInterval(poll, POLL_MS); }
function stopPolling() { clearInterval(pollTimer); pollTimer = null; }

const two = n => String(n).padStart(2, '0');

// 00:00.00, or 1:00:00.00 past an hour.
function format(ms) {
  const hundredths = Math.max(0, Math.floor(ms / 10));
  const seconds = Math.floor(hundredths / 100);
  const minutes = Math.floor(seconds / 60);
  const tail = `${two(seconds % 60)}.${two(hundredths % 100)}`;
  return minutes < 60 ? `${two(minutes)}:${tail}` : `${Math.floor(minutes / 60)}:${two(minutes % 60)}:${tail}`;
}

// The small line under the clock: how good the timing is, or what the connection is doing.
function statusLine(view, isStopped, now, wall) {
  if (expired) return '';
  const offline = failing && performance.now() - heardAt > OFFLINE_AFTER_MS;
  if (waiting.length && (offline || now - waiting[0].localAt > SLOW_TAP_MS)) {
    const saved = waiting.length > 1 ? 'Your taps are saved.' : 'Your tap is saved.';
    return offline ? `No connection. ${saved}` : `${saved} Syncing…`;
  }
  if (isStopped && !waiting.length) return `Timing estimate ±${view.errorMs} ms${offline ? ' · reconnecting…' : ''}`;
  if (offline) return 'No connection. Reconnecting…';
  if (!state) return 'Connecting…';
  const sample = sync.best(now, wall);
  return sample && sync.ready(now, wall) ? `Clock sync ~${Math.ceil(sample.rtt / 2)} ms` : 'Syncing clock…';
}

// The timer as the screen shows it: with every waiting tap already applied.
const shown = () => waiting.length ? waiting[waiting.length - 1].view : state;

function draw() {
  const now = localNow();
  const wall = Date.now();
  const view = shown();
  const offset = sync.displayOffset(now, wall);
  const isRunning = rules.isRunning(view);
  const isStopped = rules.isStopped(view);
  let elapsed = rules.elapsedAt(view, now + (offset || 0));
  if (isRunning && offset === null) elapsed = Number(clock.dataset.elapsed || 0);
  clock.dataset.elapsed = elapsed;
  const text = format(elapsed);
  if (clock.textContent !== text) clock.textContent = text;
  clock.classList.toggle('long', elapsed >= 3600000);
  // the seconds track: one lit segment per second of the current minute
  const sweep = `${((elapsed / 1000) % 60).toFixed(2)} 60`;
  if (sweep !== sweepShown) { sweepShown = sweep; sweepArc.setAttribute('stroke-dasharray', sweep); }

  // The buttons work whenever the timer is known. The connection only decides how soon a
  // tap is confirmed, never whether it is taken.
  const live = !!state && !expired;
  const free = live && waiting.length < MAX_WAITING;
  const mode = !live ? 'syncing' : isRunning ? 'running' : isStopped ? 'stopped' : 'ready';
  if (document.body.dataset.mode !== mode) document.body.dataset.mode = mode;
  tapLabel.textContent = isRunning ? 'STOP' : 'START';
  tap.classList.toggle('stop', !!isRunning);
  tap.disabled = !free;
  resetButton.disabled = !free || !isStopped || !offered('reset');
  lapButton.disabled = !free || !isRunning || !offered('lap');
  const label = waiting.length ? 'CONFIRMING' : expired ? 'EXPIRED' : !live ? 'CONNECTING' : isRunning ? 'RUNNING' : isStopped ? 'STOPPED' : 'READY';
  if (stateLabel.textContent !== label) stateLabel.textContent = label;
  const status = statusLine(view, isStopped, now, wall);
  if (quality.textContent !== status) quality.textContent = status;
  showLaps(view);
  if (debug) showDebug(now, wall);
  requestAnimationFrame(draw);
}

// Lap count and best lap in the panel, and the list, newest first.
function showLaps(view) {
  const laps = (view && view.laps) || [];
  const key = laps.map(lap => lap.elapsed).join(',');
  if (key === lapsShown) return;
  lapsShown = key;
  const { rows, best } = rules.lapSplits(laps);
  lapCount.textContent = two(rows.length);
  bestLap.textContent = best ? format(best.split) : '--:--.--';
  lapList.replaceChildren(...rows.slice().reverse().map(row => {
    const item = document.createElement('li');
    if (rows.length > 1 && row === best) item.className = 'best';
    const number = Object.assign(document.createElement('span'), { textContent: `LAP ${two(row.number)}` });
    const split = Object.assign(document.createElement('b'), { textContent: format(row.split) });
    const total = Object.assign(document.createElement('span'), { textContent: format(row.elapsed) });
    item.append(number, split, total);
    return item;
  }));
}

// One reading per piece, so a narrow screen wraps between readings, never inside one.
function showDebug(now, wall) {
  const sample = sync.best(now, wall);
  const readings = sample
    ? [`offset ${Math.round(sample.offset)} ms`, `best round trip ${Math.round(sample.rtt)} ms`, `${sync.count(now, wall)} samples`]
    : ['no sync samples'];
  readings.push(`revision ${state ? state.revision : '-'}`);
  if (fails) readings.push(`${fails} lost check-ins`);
  if (waiting.length) readings.push(waiting.length === 1 ? 'tap waiting' : `${waiting.length} taps waiting`);
  const text = readings.join(' · ');
  if (text === debugShown) return;
  debugShown = text;
  debugLine.replaceChildren(...readings.map(reading => Object.assign(document.createElement('span'), { textContent: reading })));
}

// When the finger went down, from the touch event's own timestamp, so a busy phone's
// delay in running this code is not counted. If a browser's stamp looks wrong, use now.
function touchTime(event) {
  const sinceStamp = performance.now() - event.timeStamp;
  return sinceStamp >= 0 && sinceStamp < 1000 ? performance.timeOrigin + event.timeStamp : localNow();
}

const newKey = () => Array.from(crypto.getRandomValues(new Uint8Array(12)), byte => byte.toString(16).padStart(2, '0')).join('');

// kind: 'main' (start or stop, whichever applies), 'lap' or 'reset'. The tap is taken and
// shown at once, whatever the connection is doing; deliver() sends it.
function press(button, kind, event) {
  const now = localNow();
  const wall = Date.now();
  const pressed = pressedAt.get(button);
  pressedAt.delete(button);
  const offset = sync.displayOffset(now, wall);
  const base = shown();
  if (!base || expired || offset === null || waiting.length >= MAX_WAITING) return;
  const localAt = event.detail && pressed !== undefined && now - pressed < 1000 ? pressed : now;
  const action = kind === 'main' ? (rules.isRunning(base) ? 'stop' : 'start') : kind;
  // the same rules the server applies
  const view = rules.applyTap(base, action, localAt + offset, 0);
  if (typeof view === 'string') return;
  waiting.push({
    key: newKey(), action, localAt, view, revision: base.revision,
    lag: now - wall, // page clock minus wall clock at the tap, to notice a sleep before it is sent
    hid: false, extraMs: 0, sending: false, unsure: false, resynced: false, conflicts: 0, refusal: '',
  });
  deliver();
  if (waiting.length && !waiting[0].sending) resync();
}

// The oldest waiting tap cannot count. The taps made after it built on it, so they go too.
function giveUp(message) {
  waiting = [];
  note(message);
  poll();
}

// Send the oldest waiting tap once the clock sync is good enough to time it, then the
// next. Runs on a tap and after every check-in that got through, so taps made with no
// connection go out, in order, when the connection is back.
async function deliver() {
  const tapped = waiting[0];
  if (!tapped || tapped.sending) return;
  const now = localNow();
  const wall = Date.now();
  // The phone slept since the tap and the page's clock paused. Move the tap onto the
  // clock as it reads now, with the wall clock measuring how long the pause was.
  const lost = tapped.lag - (now - wall);
  if (tapped.hid && lost > ClockSync.JUMP_MS) {
    tapped.localAt -= lost;
    tapped.lag -= lost;
    tapped.extraMs = SLEPT_EXTRA_MS;
  }
  tapped.hid = false;
  const age = now - tapped.localAt;
  if (age > KEEP_TAP_MS) return giveUp(TOO_LATE);
  if (!sync.ready(now, wall)) return;
  const timing = sync.toServer(tapped.localAt, now, wall);
  const uncertaintyMs = timing.uncertaintyMs + tapped.extraMs + Math.round(age * DRIFT);
  if (!tapped.unsure) {
    // The timer may have changed while the tap waited. A start, stop or lap still counts
    // if it fits the timer as it is now. A reset does not: it would wipe a time this
    // phone never showed.
    const view = tapped.action === 'reset' && state.revision !== tapped.revision
      ? CHANGED : rules.applyTap(state, tapped.action, timing.at, uncertaintyMs);
    if (typeof view === 'string') return giveUp(tapped.refusal || CHANGED);
    tapped.view = view;
  }
  tapped.sending = true;
  try {
    const confirmed = await request('tap', {
      key: tapped.key, action: tapped.action, revision: state.revision,
      localAt: tapped.localAt, offsetMs: timing.offsetMs, uncertaintyMs,
    }, TAP_TIMEOUT_MS);
    if (waiting[0] !== tapped) return;
    accept(confirmed);
    waiting.shift();
    deliver();
  } catch (error) {
    tapped.sending = false;
    if (waiting[0] !== tapped) return;
    const status = error.status;
    if (status === 409 && ++tapped.conflicts < 3) {
      // The timer moved on first. Look at it again; the check-in calls back here, where
      // the tap is tried against the timer as it now is.
      tapped.refusal = error.message;
      tapped.unsure = false;
      poll();
    } else if (status === 400 && error.resync && !tapped.resynced) {
      tapped.resynced = true;
      tapped.unsure = false;
      sync.reset();
      resync();
    } else if (status === 404) {
      expire(error.message);
    } else if (status && status < 500 && status !== 429) {
      giveUp(error.message);
    } else {
      // No answer, so it may have counted. The next check-in sends the same tap again,
      // and the server counts a tap's key once.
      tapped.unsure = true;
    }
  }
}

for (const [button, kind] of [[tap, 'main'], [lapButton, 'lap'], [resetButton, 'reset']]) {
  button.addEventListener('pointerdown', event => {
    if (event.isPrimary && event.button === 0) pressedAt.set(button, touchTime(event));
  });
  button.addEventListener('pointercancel', () => pressedAt.delete(button));
  button.addEventListener('click', event => press(button, kind, event));
}

share.addEventListener('click', async () => {
  const shared = new URL(location.href);
  shared.searchParams.delete('debug');
  const url = shared.href;
  try {
    if (navigator.share) await navigator.share({ title: 'Shared stopwatch', url });
    else if (navigator.clipboard) { await navigator.clipboard.writeText(url); note('Link copied'); }
    else throw new Error('Copy manually');
  } catch (error) {
    if (error.name === 'AbortError') return;
    link.hidden = false;
    link.value = url;
    link.select();
  }
});

newTimer.addEventListener('click', async () => {
  state = null;
  waiting = [];
  sync.reset();
  expired = false;
  newTimer.hidden = true;
  stick('');
  try { await create(); await resync(); }
  catch { stick('Could not create a timer. Reload to retry.'); }
});

// No checking in while the page is hidden. Coming back, a burst of check-ins catches up.
// Some phones pause the page's clock while they sleep; the clock sync notices that by
// itself, against the wall clock, and measures again.
document.addEventListener('visibilitychange', async () => {
  if (document.hidden) {
    stopPolling();
    for (const tapped of waiting) tapped.hid = true;
    return;
  }
  await resync();
  if (!document.hidden) startPolling();
});
// back from another page with this one kept in memory
addEventListener('pageshow', event => { if (event.persisted) resync(); });

async function init() {
  try {
    if (!id) { try { id = localStorage.getItem(storageKey); } catch {} }
    if (!id) await create();
    else remember();
    await resync();
    if (!document.hidden) startPolling();
  } catch { stick('Shared stopwatch needs the multiplayer server. Reload to retry.'); }
}

draw();
init();
