const STAMP = /^ next-dialect (?:(client|server) )?[0-9a-f]{16} $/

function babelStamp(hash, target) {
  return `\n/* next-dialect ${target ? target + ' ' : ''}${hash.slice(0, 16)} */\n`
}

function stampedTarget(comments) {
  return (comments || []).map(({ value }) => STAMP.exec(value)?.[1]).findLast(Boolean)
}

module.exports = { babelStamp, stampedTarget }
