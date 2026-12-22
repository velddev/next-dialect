import path from 'node:path'

export function decodePath(encoded) {
  try {
    return decodeURIComponent(encoded)
  } catch {
    return null
  }
}

export function decodeRequestPath(requestUrl) {
  try {
    return decodePath(new URL(requestUrl, 'http://x').pathname)
  } catch {
    return null
  }
}

export function resolveInside(root, rel) {
  if (rel.includes('\0')) return null
  const file = path.resolve(root, rel)
  return file.startsWith(root + path.sep) ? file : null
}
