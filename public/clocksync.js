// Clock sync for the shared stopwatch: how far this phone's clock is from the server's,
// worked out from round trips. It reads no clock and touches no page, so the smoke test
// can drive it with made-up times.
//
// Two clocks come in. The page's clock (now, sentAt, receivedAt) is the fine one that taps
// are timed on, but it can pause while a phone sleeps. The wall clock (wallNow and the
// other wall times) keeps going through a sleep. Passing the wall clock is optional; with
// it, a round trip is trusted only while the two clocks still agree on how much time has
// passed since it was measured.
(function () {
  'use strict';

  // Round trips older than this are dropped. Phone clocks drift a few milliseconds a
  // minute at most, so 20 seconds old is still accurate, and it is long enough to catch a
  // fast round trip on a laggy connection.
  const WINDOW_MS = 20000;
  // A tap is sent once there are this many fresh round trips. The first request after a
  // phone wakes is often the slowest, so one round trip alone is a poor estimate.
  const MIN_SAMPLES = 3;
  // Slower than this, the estimate is too loose to start or stop the timer with.
  const MAX_RTT_MS = 2000;
  // The page's clock and the wall clock disagreeing by more than this means one of them
  // paused or jumped.
  const JUMP_MS = 25;

  function createClockSync(options = {}) {
    const windowMs = options.windowMs || WINDOW_MS;
    const minSamples = options.minSamples || MIN_SAMPLES;
    const maxRtt = options.maxRtt || MAX_RTT_MS;
    const jumpMs = options.jumpMs || JUMP_MS;
    let samples = [];
    // The last good estimate, kept as server clock minus wall clock so that it survives a
    // sleep. Good enough to show the time with until fresh round trips arrive.
    let carried = null;

    // Page clock minus wall clock at one moment. Steady unless one of them paused or jumped.
    const lagAt = (now, wallNow) => Number.isFinite(wallNow) ? now - wallNow : null;
    const jumped = (lagA, lagB) => lagA !== null && lagB !== null && Math.abs(lagA - lagB) > jumpMs;

    function fresh(now, wallNow) {
      const lag = lagAt(now, wallNow);
      samples = samples.filter(sample => now - sample.at < windowMs && !jumped(sample.lag, lag));
      return samples;
    }

    // The fastest recent round trip had the least room for lag, so it gives the best offset.
    function best(now, wallNow) {
      return fresh(now, wallNow).reduce((found, sample) => !found || sample.rtt < found.rtt ? sample : found, null);
    }

    return {
      // sentAt and receivedAt are this phone's clock either side of one request; serverAt
      // is the server's clock stamped while answering. The server stamped somewhere inside
      // the round trip, so guessing the midpoint is off by at most half the round trip.
      add(sentAt, receivedAt, serverAt, wallSentAt, wallReceivedAt) {
        const rtt = receivedAt - sentAt;
        if (!(rtt >= 0) || !Number.isFinite(serverAt)) return;
        const lag = lagAt(receivedAt, wallReceivedAt);
        // the page's clock paused while this request was out, so it was longer than it looks
        if (jumped(lagAt(sentAt, wallSentAt), lag)) return;
        samples.push({ at: receivedAt, rtt, offset: serverAt - (sentAt + receivedAt) / 2, lag });
        const found = best(receivedAt, wallReceivedAt);
        if (found && found.lag !== null) carried = found.offset + found.lag;
      },
      best,
      count(now, wallNow) { return fresh(now, wallNow).length; },
      ready(now, wallNow) {
        const found = best(now, wallNow);
        return !!found && samples.length >= minSamples && found.rtt <= maxRtt;
      },
      // Server time for a moment on this phone's clock, and how far off it could be.
      toServer(localAt, now, wallNow) {
        const found = best(now, wallNow);
        return found && { at: localAt + found.offset, offsetMs: found.offset, uncertaintyMs: Math.ceil(found.rtt / 2) };
      },
      // The offset to show the time with: the best fresh round trip, or failing that the
      // last good estimate carried over on the wall clock. Null before any round trip.
      displayOffset(now, wallNow) {
        const found = best(now, wallNow);
        if (found) return found.offset;
        return carried !== null && Number.isFinite(wallNow) ? carried + wallNow - now : null;
      },
      reset() { samples = []; },
    };
  }

  const clockSync = { createClockSync, WINDOW_MS, MIN_SAMPLES, MAX_RTT_MS, JUMP_MS };
  if (typeof module !== 'undefined' && module.exports) module.exports = clockSync;
  if (typeof window !== 'undefined') window.ClockSync = clockSync;
})();
