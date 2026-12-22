let babel = null

function getBabel() {
  if (!babel) {
    try {
      babel = require('next/dist/compiled/babel/core')
    } catch {
      babel = require('@babel/core')
    }
  }
  return babel
}

module.exports = { getBabel }
