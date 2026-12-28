// Clock sync for the shared stopwatch: how far this phone's clock is from the server's,
// worked out from round trips. It reads no clock and touches no page, so the smoke test
// can drive it with made-up times.
(function () {
  'use strict';

  // Round trips older than this are dropped. Phone clocks drift a few milliseconds a
  // minute at most, so 20 seconds old is still accurate, and it is long enough to catch a
  // fast round trip on a laggy connection.
  const WINDOW_MS = 20000;
  // A tap waits for this many fresh round trips. The first request after a phone wakes is
  // often the slowest, so one round trip alone is a poor estimate.
  const MIN_SAMPLES = 3;
  // Slower than this, the estimate is too loose to start or stop the timer with.
  const MAX_RTT_MS = 2000;

  function createClockSync(options = {}) {
    const windowMs = options.windowMs || WINDOW_MS;
    const minSamples = options.minSamples || MIN_SAMPLES;
    const maxRtt = options.maxRtt || MAX_RTT_MS;
    let samples = [];

    function fresh(now) {
      samples = samples.filter(sample => now - sample.at < windowMs);
      return samples;
    }

    // The fastest recent round trip had the least room for lag, so it gives the best offset.
    function best(now) {
      return fresh(now).reduce((found, sample) => !found || sample.rtt < found.rtt ? sample : found, null);
    }

    return {
      // sentAt and receivedAt are this phone's clock either side of one request; serverAt
      // is the server's clock stamped while answering. The server stamped somewhere inside
      // the round trip, so guessing the midpoint is off by at most half the round trip.
      add(sentAt, receivedAt, serverAt) {
        const rtt = receivedAt - sentAt;
        if (!(rtt >= 0) || !Number.isFinite(serverAt)) return;
        samples.push({ at: receivedAt, rtt, offset: serverAt - (sentAt + receivedAt) / 2 });
      },
      best,
      count(now) { return fresh(now).length; },
      ready(now) {
        const found = best(now);
        return !!found && samples.length >= minSamples && found.rtt <= maxRtt;
      },
      // Server time for a moment on this phone's clock, and how far off it could be.
      toServer(localAt, now) {
        const found = best(now);
        return found && { at: localAt + found.offset, offsetMs: found.offset, uncertaintyMs: Math.ceil(found.rtt / 2) };
      },
      reset() { samples = []; },
    };
  }

  const clockSync = { createClockSync, WINDOW_MS, MIN_SAMPLES, MAX_RTT_MS };
  if (typeof module !== 'undefined' && module.exports) module.exports = clockSync;
  if (typeof window !== 'undefined') window.ClockSync = clockSync;
})();
