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
const localNow = () => performance.timeOrigin + performance.now();
const sync = ClockSync.createClockSync();
const params = new URLSearchParams(location.search);
const debug = params.has('debug');
let id = params.get('timer');
let state = null;
let pending = null;
let connected = false;
let inFlight = null;
let pollTimer = null;
let expired = false;
let debugShown = '';
let lapsShown = '';
let sweepShown = '';
const pressedAt = new Map();

debugLine.hidden = !debug;

async function request(action, body) {
  const url = new URL(`api/timer/${action}`, location.href);
  if (id) url.searchParams.set('id', id);
  const response = await fetch(url, {
    method: body ? 'POST' : 'GET', cache: 'no-store',
    headers: body ? { 'Content-Type': 'application/json' } : {},
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(4000),
  });
  const result = await response.json();
  if (!response.ok) {
    const error = new Error(result.error || 'Timer unavailable.');
    error.status = response.status;
    throw error;
  }
  return result;
}

function remember() {
  const url = new URL(location.href);
  url.searchParams.set('timer', id);
  history.replaceState(null, '', url);
  try { localStorage.setItem(storageKey, id); } catch {}
  share.disabled = false;
}

async function create() {
  id = (await request('create', {})).id;
  remember();
}

function accept(next) {
  if (!state || next.revision >= state.revision) state = rules.normalize(next);
}

// One request at a time: a caller that asks while one is out waits for that one.
function poll() {
  if (pending || expired || !id) return Promise.resolve();
  if (!inFlight) inFlight = checkIn().finally(() => { inFlight = null; });
  return inFlight;
}

async function checkIn() {
  try {
    const sentAt = localNow();
    const next = await request('state');
    sync.add(sentAt, localNow(), next.serverAt);
    accept(next);
    connected = true;
    notice.textContent = '';
  } catch (error) {
    connected = false;
    notice.textContent = error.status === 404 ? error.message : 'Connection lost. Reconnecting…';
    if (error.status === 404) { expired = true; newTimer.hidden = false; }
  }
}

// A few round trips back to back, so the buttons are ready soon after the page opens or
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

function draw() {
  const now = localNow();
  const sample = sync.best(now);
  const view = pending ? pending.view : state;
  const ready = connected && sync.ready(now) && !expired;
  const isRunning = rules.isRunning(view);
  const isStopped = rules.isStopped(view);
  let elapsed = rules.elapsedAt(view, now + (sample ? sample.offset : 0));
  if (isRunning && !sample) elapsed = Number(clock.dataset.elapsed || 0);
  clock.dataset.elapsed = elapsed;
  const text = format(elapsed);
  if (clock.textContent !== text) clock.textContent = text;
  clock.classList.toggle('long', elapsed >= 3600000);
  // the seconds track: one lit segment per second of the current minute
  const sweep = `${((elapsed / 1000) % 60).toFixed(2)} 60`;
  if (sweep !== sweepShown) { sweepShown = sweep; sweepArc.setAttribute('stroke-dasharray', sweep); }

  const mode = !ready && !pending ? 'syncing' : isRunning ? 'running' : isStopped ? 'stopped' : 'ready';
  if (document.body.dataset.mode !== mode) document.body.dataset.mode = mode;
  tapLabel.textContent = isRunning ? 'STOP' : 'START';
  tap.classList.toggle('stop', !!isRunning);
  tap.disabled = !ready || !!pending;
  resetButton.disabled = !ready || !!pending || !isStopped;
  lapButton.disabled = !ready || !!pending || !isRunning;
  stateLabel.textContent = pending ? 'CONFIRMING' : !ready ? 'SYNCING' : isRunning ? 'RUNNING' : isStopped ? 'STOPPED' : 'READY';
  quality.textContent = isStopped && !pending ? `Timing estimate ±${view.errorMs} ms` : ready ? `Clock sync ~${Math.ceil(sample.rtt / 2)} ms` : 'Waiting for connection';
  showLaps(view);
  if (debug) showDebug(sample, now);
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
function showDebug(sample, now) {
  const readings = sample
    ? [`offset ${Math.round(sample.offset)} ms`, `best round trip ${Math.round(sample.rtt)} ms`, `${sync.count(now)} samples`]
    : ['no sync samples'];
  readings.push(`revision ${state ? state.revision : '-'}`);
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

// kind: 'main' (start or stop, whichever applies), 'lap' or 'reset'
async function act(button, kind, event) {
  const now = localNow();
  const pressed = pressedAt.get(button);
  pressedAt.delete(button);
  const localAt = event.detail && pressed !== undefined && now - pressed < 1000 ? pressed : now;
  const timing = sync.toServer(localAt, now);
  if (!connected || !sync.ready(now) || !timing || pending || !state) return;
  const action = kind === 'main' ? (rules.isRunning(state) ? 'stop' : 'start') : kind;
  // show the tap at once, using the same rules the server applies
  const view = rules.applyTap(state, action, timing.at, timing.uncertaintyMs);
  if (typeof view === 'string') return;
  pending = { view };
  try {
    accept(await request('tap', { action, revision: state.revision, localAt, offsetMs: timing.offsetMs, uncertaintyMs: timing.uncertaintyMs }));
  } catch (error) {
    notice.textContent = error.status ? error.message : 'Checking whether that tap arrived…';
    connected = false;
  } finally {
    pending = null;
    await poll();
  }
}

for (const [button, kind] of [[tap, 'main'], [lapButton, 'lap'], [resetButton, 'reset']]) {
  button.addEventListener('pointerdown', event => {
    if (event.isPrimary && event.button === 0) pressedAt.set(button, touchTime(event));
  });
  button.addEventListener('pointercancel', () => pressedAt.delete(button));
  button.addEventListener('click', event => act(button, kind, event));
}

share.addEventListener('click', async () => {
  const shared = new URL(location.href);
  shared.searchParams.delete('debug');
  const url = shared.href;
  try {
    if (navigator.share) await navigator.share({ title: 'Shared stopwatch', url });
    else if (navigator.clipboard) { await navigator.clipboard.writeText(url); notice.textContent = 'Link copied'; }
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
  sync.reset();
  expired = false;
  newTimer.hidden = true;
  try { await create(); await resync(); }
  catch { notice.textContent = 'Could not create a timer. Reload to retry.'; }
});

// No checking in while the page is hidden. Coming back, the sync starts over, because
// some phones pause the page's clock while they sleep.
document.addEventListener('visibilitychange', async () => {
  if (document.hidden) { stopPolling(); return; }
  sync.reset();
  connected = false;
  await resync();
  if (!document.hidden) startPolling();
});

async function init() {
  try {
    if (!id) { try { id = localStorage.getItem(storageKey); } catch {} }
    if (!id) await create();
    else remember();
    await resync();
    if (!document.hidden) startPolling();
  } catch { notice.textContent = 'Shared stopwatch needs the multiplayer server. Reload to retry.'; }
}

draw();
init();
