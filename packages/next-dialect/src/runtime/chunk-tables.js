export function holdWebpackChunks(chunkHandlers, announcedSettled) {
  const held = {}
  chunkHandlers.dialect = (chunk, loads) => {
    if (loads.length) {
      held[chunk] ||= Promise.all(loads.map((load) => load.then(announcedSettled))).catch(() => delete held[chunk])
    }
    if (held[chunk]) loads.push(held[chunk])
  }
}

export function holdTurbopackChunks(chunks, announcedSettled) {
  const register = chunks.push
  chunks.push = (chunk) => Promise.resolve().then(announcedSettled).then(() => register(chunk))
}
