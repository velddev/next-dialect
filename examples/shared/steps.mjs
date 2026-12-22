import { spawn } from 'node:child_process'
import path from 'node:path'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'

const FAILED_TEST = /^\s*(?:FAIL|✘\s+\d+|not ok)\s+(.+)$/

function runStep(step, extraArgs) {
  return new Promise((resolve) => {
    const child = spawn('npm', ['run', ...step.split(' '), ...extraArgs], { stdio: ['ignore', 'pipe', 'inherit'] })
    const failedTests = new Set()
    createInterface({ input: child.stdout }).on('line', (line) => {
      console.log(line)
      const failed = FAILED_TEST.exec(line)
      if (failed) failedTests.add(failed[1].trim())
    })
    child.once('close', (code, signal) => resolve({ code, signal, failedTests: [...failedTests] }))
  })
}

export async function runSteps(steps, lastStepArgs = []) {
  for (const step of steps) {
    const { code, signal, failedTests } = await runStep(step, step === steps.at(-1) ? lastStepArgs : [])
    if (code === 0) continue
    console.log(`\nFAILED STEP: ${path.basename(process.cwd())} "${step}" (${signal ? `signal ${signal}` : `exit code ${code}`})`)
    for (const name of failedTests) console.log(`FAILED TEST: ${name}`)
    if (!failedTests.length) console.log('FAILED TEST: none named, the step itself failed; see its output above')
    return 1
  }
  return 0
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const separator = process.argv.indexOf('--')
  const end = separator < 0 ? process.argv.length : separator
  process.exitCode = await runSteps(process.argv.slice(2, end), separator < 0 ? [] : ['--', ...process.argv.slice(end + 1)])
}
