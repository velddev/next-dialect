export function holdWebpackChunks(chunkHandlers, announcedSettled, filename) {
  chunkHandlers.dialect = (chunk, loads) => {
    loads.push(Promise.all(loads).then(() => announcedSettled(filename(chunk))))
  }
}

export function holdTurbopackChunks(loader, announcedSettled) {
  const load = loader.l
  loader.l = function (chunk) {
    return load.call(this, chunk).then(() => announcedSettled(chunk.path || chunk))
  }
}
