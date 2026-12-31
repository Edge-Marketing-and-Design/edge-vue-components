// Cheap check that Function inputs have not changed during a deployment.
// Tracing every handler takes minutes in a large Hub; comparing file contents
// takes milliseconds. The full trace runs only when a file did change, so edits
// to tests or notes still do not stop a deployment.
const fs = require('node:fs')
const path = require('node:path')
const { createHash } = require('node:crypto')
const { transientInput } = require('./function-deploy-plan.cjs')

const ROOT_INPUTS = ['firebase.json', '.firebaserc', 'package.json']

function snapshotInputs(root, externalInputs = []) {
  const entries = []
  const add = (file) => {
    const name = path.relative(root, file)
    let stat
    try { stat = fs.lstatSync(file) } catch { entries.push([name, 'missing']); return }
    if (!stat.isFile()) { entries.push([name, 'not a regular file']); return }
    entries.push([name, stat.mode & 0o111 ? 'executable' : 'file', createHash('sha256').update(fs.readFileSync(file)).digest('hex')])
  }
  const list = (directory) => {
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      if (['node_modules', '.git'].includes(entry.name) || transientInput(entry.name)) continue
      const file = path.join(directory, entry.name)
      if (entry.isDirectory()) list(file)
      else add(file)
    }
  }
  list(path.join(root, 'functions'))
  for (const relative of new Set([...ROOT_INPUTS, ...externalInputs])) add(path.join(root, relative))
  return JSON.stringify(entries.sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0))
}

// Legacy hashes include volatile artifacts solely for checkpoint migration.
// Only normalized production inputs guard a running deployment.
const productionInputs = inventory => JSON.stringify(Object.fromEntries(Object.entries(inventory).map(([key, { legacyFingerprint, moduleFingerprint, handlerV3Fingerprint, handlerV4Fingerprint, handlerV5Fingerprint, handlerV6Fingerprint, handlerV7Fingerprint, handlerV8Fingerprint, ...item }]) => [key, item])))

// `trace` returns buildInventory's result for the files currently on disk.
function createSourceGuard({ root, trace, before = snapshotInputs(root) }) {
  const planned = trace()
  // Files that changed while they were being traced get a full check first.
  const unchanged = snapshotInputs(root) === before
  let accepted = unchanged ? snapshotInputs(root, planned.externalInputs) : null
  const verifySource = () => {
    const current = snapshotInputs(root, planned.externalInputs)
    if (current === accepted) return
    if (productionInputs(trace(planned).inventory) !== productionInputs(planned.inventory))
      throw new Error('Function inputs changed while deploying; no checkpoint for the current batch. Commit/push changes and rerun.')
    // Compare again next time if files changed during this trace.
    accepted = current
  }
  return { planned, verifySource }
}

module.exports = { createSourceGuard, snapshotInputs }
