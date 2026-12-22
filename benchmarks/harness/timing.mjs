import os from 'node:os'

export function elapsedUnlessBusy({ elapsedMs, loadBefore, loadAfter, cores }) {
  const quiet = (load) => load !== null && load < cores
  return quiet(loadBefore) && quiet(loadAfter) ? elapsedMs : null
}

export function oneMinuteLoad(platform = process.platform, loadavg = os.loadavg) {
  const platformReportsLoad = platform !== 'win32'
  return platformReportsLoad ? loadavg()[0] : null
}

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
