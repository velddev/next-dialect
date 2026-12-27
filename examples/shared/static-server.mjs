import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'

const [folder, mount] = [path.resolve(process.argv[2]), process.argv[3] || '']
const servesNearestNotFound = process.argv[4] === 'nearest-404'

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
}

const isFile = (file) => fs.statSync(file, { throwIfNoEntry: false })?.isFile()

function decoded(pathname) {
  try {
    return decodeURIComponent(pathname)
  } catch {
    return ''
  }
}

function fileFor(pathname) {
  if (pathname.includes('\0') || (pathname !== mount && !pathname.startsWith(mount + '/'))) return null
  const requested = path.join(folder, pathname.slice(mount.length))
  if (requested !== folder && !requested.startsWith(folder + path.sep)) return null
  const bare = requested.replace(/[\\/]$/, '')
  return [requested, bare + '.html', path.join(bare, 'index.html')].find(isFile) || null
}

function notFoundFileFor(pathname) {
  const rootFile = path.join(folder, '404.html')
  if (!servesNearestNotFound || !pathname.startsWith(mount + '/')) return rootFile
  let dir = path.join(folder, path.posix.dirname(pathname.slice(mount.length)))
  while (dir.startsWith(folder + path.sep)) {
    const file = path.join(dir, '404.html')
    if (isFile(file)) return file
    dir = path.dirname(dir)
  }
  return rootFile
}

http
  .createServer((req, res) => {
    const pathname = decoded(req.url.split('?')[0])
    const found = fileFor(pathname)
    const file = found || notFoundFileFor(pathname)
    res.writeHead(found ? 200 : 404, { 'content-type': TYPES[path.extname(file)] || 'application/octet-stream' })
    res.end(fs.readFileSync(file))
  })
  .listen(Number(process.env.PORT), function announce() {
    console.log(`serving ${folder} on http://localhost:${this.address().port}${mount}/`)
  })
