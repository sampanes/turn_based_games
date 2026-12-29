// What a tap does to the shared stopwatch: start, stop (a pause), start again (resume),
// lap and reset. The server applies these, and the page uses the same code to show a tap
// at once while the server confirms it. Times are the server's clock in milliseconds.
(function () {
  'use strict';

  const MAX_LAPS = 99;

  // startedAt: when the current run began. stoppedAt: when it was paused, or null while
  // running. carriedMs: time from earlier runs before a pause. startError and errorMs:
  // the most the clock sync can be off by, for the current run and for a stopped time.
  function blank() {
    return { revision: 0, startedAt: null, stoppedAt: null, carriedMs: 0, startError: null, errorMs: null, laps: [] };
  }

  // Timers saved before pause and laps existed have no carriedMs or laps.
  function normalize(timer) {
    if (!Number.isFinite(timer.carriedMs)) timer.carriedMs = 0;
    if (!Array.isArray(timer.laps)) timer.laps = [];
    return timer;
  }

  function isRunning(timer) { return !!timer && timer.startedAt !== null && timer.stoppedAt === null; }
  function isStopped(timer) { return !!timer && timer.startedAt !== null && timer.stoppedAt !== null; }

  function elapsedAt(timer, now) {
    if (!timer || timer.startedAt === null) return 0;
    return (timer.carriedMs || 0) + (timer.stoppedAt === null ? now : timer.stoppedAt) - timer.startedAt;
  }

  // The timer after one tap, as a new object, or a string saying why the tap does not apply.
  // at: the moment of the tap on the server's clock; uncertaintyMs: how far off that could be.
  function applyTap(timer, action, at, uncertaintyMs) {
    const next = { ...timer, laps: (timer.laps || []).slice() };
    if (action === 'start' && !isRunning(timer)) {
      if (isStopped(timer)) {
        next.carriedMs = elapsedAt(timer, at);
        next.startError = (timer.errorMs || 0) + uncertaintyMs;
      } else {
        next.carriedMs = 0;
        next.startError = uncertaintyMs;
        next.laps = [];
      }
      next.startedAt = at;
      next.stoppedAt = null;
      next.errorMs = null;
    } else if (action === 'stop' && isRunning(timer) && at >= timer.startedAt) {
      next.stoppedAt = at;
      next.errorMs = Math.ceil(timer.startError + uncertaintyMs);
    } else if (action === 'lap' && isRunning(timer) && at >= timer.startedAt && next.laps.length < MAX_LAPS) {
      next.laps.push({ elapsed: elapsedAt(timer, at), errorMs: Math.ceil(timer.startError + uncertaintyMs) });
      // two phones can lap at nearly the same moment and arrive out of order
      next.laps.sort((a, b) => a.elapsed - b.elapsed);
    } else if (action === 'reset' && isStopped(timer)) {
      Object.assign(next, { startedAt: null, stoppedAt: null, carriedMs: 0, startError: null, errorMs: null, laps: [] });
    } else {
      return 'The timer changed. Try again.';
    }
    next.revision = timer.revision + 1;
    return next;
  }

  // Each lap's own time (since the lap before) and which lap was fastest.
  function lapSplits(laps) {
    let best = -1;
    const rows = (laps || []).map((lap, i) => {
      const split = lap.elapsed - (i ? laps[i - 1].elapsed : 0);
      return { number: i + 1, elapsed: lap.elapsed, split };
    });
    rows.forEach((row, i) => { if (best < 0 || row.split < rows[best].split) best = i; });
    return { rows, best: best < 0 ? null : rows[best] };
  }

  const rules = { MAX_LAPS, blank, normalize, isRunning, isStopped, elapsedAt, applyTap, lapSplits };
  if (typeof module !== 'undefined' && module.exports) module.exports = rules;
  if (typeof window !== 'undefined') window.StopwatchRules = rules;
})();
