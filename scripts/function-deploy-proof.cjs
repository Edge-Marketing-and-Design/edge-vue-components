// Prove that a deployed Function runs this checkout's source. Being healthy or
// newer is not enough: another deployment may have replaced ours. The server's
// immutable source archive must match the local production files.
const fs = require('node:fs')
const path = require('node:path')
const { createHash } = require('node:crypto')
const { parseEnv } = require('node:util')
const { transientInput } = require('./function-deploy-plan.cjs')

const digest = value => createHash('sha256').update(value).digest('hex')
// Added by Firebase or Google when they package the source.
const generated = file => file === '.runtimeconfig.json'
const unrelated = file => /(?:^|\/)(?:tests?|__tests__)\//.test(file) || /\.md$/.test(file)

class DifferentSourceError extends Error {}

function createSourceProof({ root, cloud }) {
  const archives = new Map()
  const directory = path.join(root, 'functions')
  const load = async (descriptor) => {
    const { files, sha256 } = await cloud.readSource(descriptor)
    return {
      sha256,
      files: new Map(files.map(file => [file.path, digest(file.content)])),
      env: parseEnv(files.find(file => file.path === '.env')?.content.toString('utf8') || ''),
    }
  }
  return async (item, remote) => {
    const descriptor = await cloud.describeSource(remote)
    const group = `${descriptor.md5Hash}:${descriptor.size}`
    if (!archives.has(group)) archives.set(group, load(descriptor).catch((error) => { archives.delete(group); throw error }))
    const archive = await archives.get(group)
    const consumed = new Set(Object.keys(item.inputSummary?.sources || {})
      .filter(file => file.startsWith('functions/')).map(file => file.slice('functions/'.length)))
    const local = (file) => { try { return fs.readFileSync(path.join(directory, file)) } catch { return null } }
    const required = new Set([...consumed, 'package.json', 'package-lock.json',
      ...fs.readdirSync(directory).filter(file => /^\.env\..+$/.test(file) && !transientInput(file))])
    for (const file of required) {
      const content = local(file)
      if (content && archive.files.get(file) !== digest(content)) throw new DifferentSourceError(`the server is running different source (${file})`)
    }
    for (const [file, hash] of archive.files) {
      if (file === '.env' || generated(file) || transientInput(file) || (unrelated(file) && !consumed.has(file))) continue
      const content = local(file)
      if (!content || digest(content) !== hash) throw new DifferentSourceError(`the server is running different source (${file})`)
    }
    // Google adds its own keys to .env, so ours must be present and unchanged.
    for (const [name, value] of Object.entries(parseEnv(local('.env')?.toString('utf8') || '')))
      if (archive.env[name] !== value) throw new DifferentSourceError('the server is running different environment settings')
    return { bucket: descriptor.bucket, object: descriptor.object, generation: descriptor.generation, sha256: archive.sha256 }
  }
}

module.exports = { DifferentSourceError, createSourceProof }
