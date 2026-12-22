export function decodePath(encoded) {
  try {
    return decodeURIComponent(encoded)
  } catch {
    return null
  }
}
