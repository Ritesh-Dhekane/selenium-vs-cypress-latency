#!/usr/bin/env node
// Visible demo: starts 2AM Notes Pro (built app + local backend), then runs 4 tests one by one in Chrome —
// Cypress, Selenium, Cypress, Selenium — pausing after each so the result stays on screen. Doesn't touch
// the results files. Install once as a global command with `npm link` in this repo, then run from anywhere:
//   latency-demo [--latency 1500] [--pause 4000]
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { BASE_URL, SCENARIO } from '../backend/config.mjs'
import { openBrowser, runOnce } from '../suites/selenium.mjs'

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const args = process.argv.slice(2)
const opt = (n, d) => (args.includes(`--${n}`) ? Number(args[args.indexOf(`--${n}`) + 1]) : d)
const LATENCY = opt('latency', 1500)
const PAUSE = opt('pause', 4000)
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

const TESTS = [
  { framework: 'cypress', strategy: 'network_wait', title: 'Cypress — network wait (cy.intercept + cy.wait(@listLibrary))' },
  { framework: 'selenium', strategy: 'explicit_wait', title: 'Selenium — explicit wait (WebDriverWait 10 s)' },
  { framework: 'cypress', strategy: 'explicit_wait', title: 'Cypress — fixed wait (cy.wait(1000))' },
  { framework: 'selenium', strategy: 'implicit_wait', title: 'Selenium — implicit wait (5 s)' },
]

const run = (cmd, cmdArgs, opts = {}) =>
  new Promise((resolve) => {
    const env = { ...process.env }
    delete env.ELECTRON_RUN_AS_NODE // set by VS Code-like terminals; breaks Cypress start-up
    const child = spawn(cmd, cmdArgs, { cwd: repo, env, shell: true, ...opts })
    child.on('close', (code) => resolve(code))
  })

async function serverUp() {
  try {
    return (await fetch(`${BASE_URL}/__latency`)).ok
  } catch {
    return false
  }
}

let server = null
async function startServer() {
  if (await serverUp()) return
  if (!fs.existsSync(path.join(repo, 'app-dist', 'index.html'))) {
    console.log('Building 2AM Notes Pro (first time only)…')
    await run('npm', ['run', 'build-app'], { stdio: 'inherit' })
  }
  console.log('Starting 2AM Notes Pro with its backend on', BASE_URL)
  server = spawn(process.execPath, [path.join(repo, 'backend', 'server.mjs')], { cwd: repo, stdio: 'ignore' })
  for (let i = 0; i < 40 && !(await serverUp()); i++) await sleep(250)
  if (!(await serverUp())) throw new Error('The server did not start')
}

async function selenium(strategy) {
  const { driver } = await openBrowser({ headed: true })
  try {
    await sleep(1000) // let the window settle so the run is easy to follow
    const r = await runOnce(driver, strategy)
    // Highlight the subject card that the test checked (after timing).
    await driver
      .executeScript(
        `const el = [...document.querySelectorAll('main *')].find((e) => e.textContent.trim() === arguments[0]);
         if (el) { el.style.outline = '4px solid ' + arguments[1]; el.style.outlineOffset = '4px' }`,
        SCENARIO.expectedText,
        r.status === 'PASS' ? '#16a34a' : '#dc2626',
      )
      .catch(() => {})
    console.log(`   ${r.status} - ${r.durationMs}ms${r.error ? ` (${r.error})` : ''}`)
    await sleep(PAUSE)
  } finally {
    await driver.quit()
  }
}

async function cypress(strategy) {
  const code = await new Promise((resolve) => {
    const env = { ...process.env }
    delete env.ELECTRON_RUN_AS_NODE
    const child = spawn(
      'npx',
      ['cypress', 'run', '--browser', 'chrome', '--headed', '--quiet', '--spec', `suites/cypress/${strategy}.cy.js`, '--expose', `runs=1,latency=${LATENCY},demoPauseMs=${PAUSE}`],
      { cwd: repo, env, shell: true },
    )
    child.stdout.on('data', (d) =>
      String(d)
        .split('\n')
        .filter((l) => l.startsWith('['))
        .forEach((l) => console.log(`   ${l.replace(/^\[[^\]]*\]\s*/, '')}`)),
    )
    child.on('close', resolve)
  })
  return code
}

try {
  await startServer()
  await fetch(`${BASE_URL}/__latency?ms=${LATENCY}`)
  console.log(`\nDemo: 4 tests, ${LATENCY} ms added latency on the library request. Scenario: open Subjects, check "${SCENARIO.expectedText}" is visible.\n`)
  for (const [i, t] of TESTS.entries()) {
    console.log(`Test ${i + 1}/4: ${t.title}`)
    if (t.framework === 'cypress') await cypress(t.strategy)
    else await selenium(t.strategy)
    console.log('')
  }
  console.log('Demo finished. (The fixed 1 s wait is expected to fail when latency is above 1 s — that is the point of the experiment.)')
} catch (err) {
  console.error('Demo failed:', err.message)
  process.exitCode = 1
} finally {
  await fetch(`${BASE_URL}/__latency?ms=0`).catch(() => {})
  server?.kill()
}
