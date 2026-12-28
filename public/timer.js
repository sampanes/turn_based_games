const clock = document.getElementById('clock');
const stateLabel = document.getElementById('state');
const quality = document.getElementById('quality');
const tap = document.getElementById('tap');
const share = document.getElementById('share');
const notice = document.getElementById('notice');
const link = document.getElementById('link');
const newTimer = document.getElementById('new');
const storageKey = 'sharedStopwatchId';
const localNow = () => performance.timeOrigin + performance.now();
let id = new URLSearchParams(location.search).get('timer');
let state = null;
let samples = [];
let pending = null;
let connected = false;
let polling = false;
let expired = false;
let pressedAt = null;

function bestSample() {
  samples = samples.filter(sample => performance.now() - sample.measured < 20000);
  return samples.reduce((best, sample) => !best || sample.rtt < best.rtt ? sample : best, null);
}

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
  if (!state || next.revision >= state.revision) state = next;
}

async function poll() {
  if (polling || pending || expired || !id) return;
  polling = true;
  try {
    const before = localNow();
    const next = await request('state');
    const after = localNow();
    const rtt = after - before;
    samples.push({ rtt, offset: next.serverAt - (before + after) / 2, measured: performance.now() });
    accept(next);
    connected = true;
    notice.textContent = '';
  } catch (error) {
    connected = false;
    notice.textContent = error.status === 404 ? error.message : 'Connection lost. Reconnecting…';
    if (error.status === 404) { expired = true; newTimer.hidden = false; }
  } finally { polling = false; }
}

function running(value) { return value && value.startedAt !== null && value.stoppedAt === null; }

function format(ms) {
  const hundredths = Math.max(0, Math.floor(ms / 10));
  const seconds = Math.floor(hundredths / 100);
  const decimal = String(hundredths % 100).padStart(2, '0');
  return seconds < 60 ? `${seconds}.${decimal}` : `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}.${decimal}`;
}

function draw() {
  const sample = bestSample();
  const view = pending ? pending.view : state;
  const ready = connected && sample && sample.rtt <= 2000 && !expired;
  const isRunning = running(view);
  let elapsed = 0;
  if (view && view.startedAt !== null) {
    const now = localNow() + (sample ? sample.offset : 0);
    elapsed = (view.stoppedAt === null ? now : view.stoppedAt) - view.startedAt;
  }
  if (isRunning && !sample) elapsed = Number(clock.dataset.elapsed || 0);
  clock.dataset.elapsed = elapsed;
  clock.textContent = format(elapsed);
  tap.textContent = isRunning ? 'STOP' : 'START';
  tap.classList.toggle('stop', !!isRunning);
  tap.disabled = !ready || !!pending;
  stateLabel.textContent = pending ? 'Confirming…' : !ready ? 'Syncing clocks…' : isRunning ? 'Running' : view && view.stoppedAt !== null ? 'Final time' : 'Ready';
  quality.textContent = view && view.stoppedAt !== null && !pending ? `Timing estimate ±${view.errorMs} ms` : ready ? `Clock sync ~${Math.ceil(sample.rtt / 2)} ms` : 'Waiting for connection';
  requestAnimationFrame(draw);
}

tap.addEventListener('pointerdown', event => {
  if (event.isPrimary && event.button === 0) pressedAt = localNow();
});
tap.addEventListener('pointercancel', () => { pressedAt = null; });
tap.addEventListener('click', async event => {
  const now = localNow();
  const localAt = event.detail && pressedAt !== null && now - pressedAt < 1000 ? pressedAt : now;
  pressedAt = null;
  const sample = bestSample();
  if (!connected || !sample || pending || !state) return;
  const action = running(state) ? 'stop' : 'start';
  const at = localAt + sample.offset;
  const view = action === 'start' ? { ...state, startedAt: at, stoppedAt: null } : { ...state, stoppedAt: at };
  pending = { view };
  try {
    accept(await request('tap', { action, revision: state.revision, localAt, offsetMs: sample.offset, uncertaintyMs: Math.ceil(sample.rtt / 2) }));
  } catch (error) {
    notice.textContent = error.status ? error.message : 'Checking whether that tap arrived…';
    connected = false;
  } finally {
    pending = null;
    await poll();
  }
});

share.addEventListener('click', async () => {
  const url = location.href;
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
  samples = [];
  expired = false;
  newTimer.hidden = true;
  try { await create(); await poll(); }
  catch { notice.textContent = 'Could not create a timer. Reload to retry.'; }
});

document.addEventListener('visibilitychange', () => {
  if (!document.hidden) { samples = []; connected = false; poll(); }
});

async function init() {
  try {
    if (!id) { try { id = localStorage.getItem(storageKey); } catch {} }
    if (!id) await create();
    else remember();
    for (let i = 0; i < 4; i++) await poll();
    setInterval(poll, 400);
  } catch { notice.textContent = 'Shared stopwatch needs the multiplayer server. Reload to retry.'; }
}

draw();
init();
