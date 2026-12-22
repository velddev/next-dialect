import os from 'node:os'

export function elapsedUnlessBusy({ elapsedMs, loadBefore, loadAfter, cores }) {
  return Math.max(loadBefore, loadAfter) >= cores ? null : elapsedMs
}

const oneMinuteLoad = () => os.loadavg()[0]

export function startTimer() {
  const loadBefore = oneMinuteLoad()
  const started = Date.now()
  return () =>
    elapsedUnlessBusy({
      elapsedMs: Date.now() - started,
      loadBefore,
      loadAfter: oneMinuteLoad(),
      cores: os.cpus().length,
    })
}
