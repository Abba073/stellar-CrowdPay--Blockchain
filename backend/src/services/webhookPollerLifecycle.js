/** Graceful shutdown for webhook delivery timers and pollers (#523). */
function createPollerLifecycle({ setIntervalFn, clearIntervalFn, timers = new Set() }) {
  let interval = null;
  let stopping = false;
  function start(fn, ms) { interval = setIntervalFn(fn, ms); return interval; }
  function trackTimer(timer) { timers.add(timer); timer.unref?.(); return timer; }
  async function stop(signal) {
    if (stopping) return;
    stopping = true;
    if (interval) clearIntervalFn(interval);
    for (const timer of timers) clearTimeout?.(timer);
    timers.clear();
    return signal ?? 'graceful';
  }
  function installSignalHandlers(processRef) {
    for (const sig of ['SIGTERM', 'SIGINT']) processRef.once(sig, () => { void stop(sig); });
  }
  return { start, trackTimer, stop, installSignalHandlers, size: () => timers.size };
}
module.exports = { createPollerLifecycle };
