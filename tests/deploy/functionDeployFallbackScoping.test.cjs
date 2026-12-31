const assert = require('node:assert/strict')
const test = require('node:test')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { buildInventory } = require('../../scripts/function-deploy-plan.cjs')
const { broadFallbacks } = require('../../scripts/deploy-functions.cjs')

// Three groups loaded by index.js. `files` adds to or replaces the defaults.
function fixture(t, files = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-fallback-scope-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const write = (name, value) => {
    fs.mkdirSync(path.dirname(path.join(root, name)), { recursive: true })
    fs.writeFileSync(path.join(root, name), value)
  }
  const defaults = {
    'index.js': "exports.alpha = require('./alpha'); exports.beta = require('./beta'); exports.gamma = require('./gamma')",
    'alpha.js': 'exports.one = onCall(() => 1)',
    'beta.js': 'exports.one = onCall(() => 2)',
    'gamma.js': 'exports.one = onCall(() => 3)',
    'package.json': '{}',
  }
  for (const [name, value] of Object.entries({ ...defaults, ...files })) write(`functions/${name}`, value)
  const endpoints = Object.fromEntries(['alpha', 'beta', 'gamma'].map(name => [`${name}-one`, { entryPoint: `${name}.one`, platform: 'gcfv2', region: ['us-central1'] }]))
  const build = (env = {}) => buildInventory(root, endpoints, env)
  const changed = (before, after) => Object.keys(before.inventory)
    .filter(key => before.inventory[key].fingerprint !== after.inventory[key].fingerprint).map(key => before.inventory[key].name)
  return { write, build, changed }
}

const dynamic = {
  'alpha.js': "const { read } = require('./reader'); exports.one = onCall(() => read('KEY'))",
  'reader.js': "const tail = require('./tail'); exports.read = name => process.env[name] || tail.value",
  'tail.js': 'exports.value = 1',
  'beta.js': 'exports.one = onCall(() => process.env.BETA_KEY)',
}
test('a computed environment key does not force every Function', t => {
  const f = fixture(t, dynamic)
  const before = f.build()
  assert.deepEqual(before.conservativeReasons, [])
  f.write('functions/gamma.js', 'exports.one = onCall(() => 4)')
  assert.deepEqual(f.changed(before, f.build()), ['gamma-one'])
})
test('a Function with a computed environment key depends on every known key', t => {
  const f = fixture(t, dynamic)
  const before = f.build({ BETA_KEY: 'a' })
  assert.deepEqual(f.changed(before, f.build({ BETA_KEY: 'b' })), ['alpha-one', 'beta-one'])
  f.write('functions/tail.js', 'exports.value = 2')
  assert.deepEqual(f.changed(before, f.build({ BETA_KEY: 'a' })), ['alpha-one'])
})
test('a computed environment key in startup code still widens every Function', t => {
  const f = fixture(t, { 'alpha.js': "const name = 'KEY'; const value = process.env[name]; exports.one = onCall(() => value)", 'beta.js': dynamic['beta.js'] })
  const before = f.build({ BETA_KEY: 'a' })
  assert.deepEqual(f.changed(before, f.build({ BETA_KEY: 'b' })), ['alpha-one', 'beta-one', 'gamma-one'])
})
test('version 8 still widens every Function, so its checkpoints stay provable', t => {
  const f = fixture(t, dynamic)
  const before = f.build()
  f.write('functions/gamma.js', 'exports.one = onCall(() => 4)')
  const after = f.build()
  for (const key of Object.keys(before.inventory))
    assert.notEqual(before.inventory[key].handlerV8Fingerprint, after.inventory[key].handlerV8Fingerprint)
})

const spread = {
  'shared.js': 'exports.render = () => 1; exports.check = () => 1; exports.unused = () => 1',
  'wrapper.js': "const shared = require('./shared'); module.exports = { ...shared, check: () => shared.check() }",
  'alpha.js': "const { render } = require('./wrapper'); exports.one = onCall(() => render())",
  'beta.js': "const { check } = require('./wrapper'); exports.one = onCall(() => check())",
}
test('a spread of a local module is followed to the export each Function uses', t => {
  const f = fixture(t, spread)
  const before = f.build()
  assert.deepEqual(Object.values(before.inventory).flatMap(item => item.dependencyFallbacks), [])
  f.write('functions/shared.js', spread['shared.js'].replace('render = () => 1', 'render = () => 2'))
  assert.deepEqual(f.changed(before, f.build()), ['alpha-one'])
  f.write('functions/shared.js', spread['shared.js'].replace('check = () => 1', 'check = () => 2'))
  assert.deepEqual(f.changed(before, f.build()), ['beta-one'])
  f.write('functions/shared.js', spread['shared.js'].replace('unused = () => 1', 'unused = () => 2'))
  assert.deepEqual(f.changed(before, f.build()), [])
})
test('key order decides whether a spread or an own key supplies an export', t => {
  const f = fixture(t, {
    'shared.js': spread['shared.js'],
    'wrapper.js': "module.exports = { render: () => 0, ...require('./shared') }",
    'alpha.js': spread['alpha.js'],
  })
  const before = f.build()
  f.write('functions/shared.js', spread['shared.js'].replace('render = () => 1', 'render = () => 2'))
  assert.deepEqual(f.changed(before, f.build()), ['alpha-one'], 'a later spread wins, so its value is a dependency')
  f.write('functions/shared.js', spread['shared.js'])
  f.write('functions/wrapper.js', "module.exports = { ...require('./shared'), render: () => 0 }")
  const own = f.build()
  f.write('functions/shared.js', spread['shared.js'].replace('render = () => 1', 'render = () => 2'))
  assert.deepEqual(f.changed(own, f.build()), [], 'a later own key replaces the spread')
})
test('swapping two spreads that supply the same export is a change', t => {
  const wrapper = (a, b) => `module.exports = { ...require('./${a}'), ...require('./${b}') }`
  const f = fixture(t, { 'a.js': 'exports.render = () => 1', 'b.js': 'exports.render = () => 2', 'wrapper.js': wrapper('a', 'b'), 'alpha.js': spread['alpha.js'] })
  const before = f.build()
  f.write('functions/wrapper.js', wrapper('b', 'a'))
  assert.deepEqual(f.changed(before, f.build()), ['alpha-one'])
})
test('nested, JSON and whole-module spreads are followed', t => {
  const f = fixture(t, {
    'data.json': '{"title":"a"}',
    'inner.js': "module.exports = { ...require('./data.json'), ...require('./shared') }",
    'shared.js': spread['shared.js'],
    'wrapper.js': "const inner = require('./inner'); module.exports = { ...inner }",
    'alpha.js': "const wrapper = require('./wrapper'); exports.one = onCall(() => wrapper.title)",
    'beta.js': "const wrapper = require('./wrapper'); exports.one = onCall(name => wrapper[name]())",
  })
  const before = f.build()
  f.write('functions/data.json', '{"title":"b"}')
  assert.deepEqual(f.changed(before, f.build()), ['alpha-one', 'beta-one'])
  f.write('functions/data.json', '{"title":"a"}')
  f.write('functions/shared.js', spread['shared.js'].replace('unused = () => 1', 'unused = () => 2'))
  assert.deepEqual(f.changed(before, f.build()), ['beta-one'])
})
test('spreads that cannot be followed stay conservative and are named', t => {
  for (const source of ['...make()', "...require('some-package')", '...copy']) {
    const f = fixture(t, {
      'shared.js': spread['shared.js'],
      'wrapper.js': `let copy = require('./shared'); module.exports = { ${source}, own: () => 1 }`,
      'alpha.js': "const { own } = require('./wrapper'); exports.one = onCall(() => own())",
    })
    const { inventory } = f.build()
    assert.deepEqual(broadFallbacks(inventory), ['Broad dependency fallback, 3 of 3 regional endpoints: functions/wrapper.js: unsupported module structure'], source)
  }
})
test('a require inside a function that names its exports follows only those', (t) => {
  const f = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-inner-require-'))
  t.after(() => fs.rmSync(f, { recursive: true, force: true }))
  fs.mkdirSync(path.join(f, 'functions'))
  const write = (file, content) => fs.writeFileSync(path.join(f, 'functions', file), content)
  write('package.json', '{}')
  write('index.js', "exports.a = require('./a')")
  write('a.js', "exports.named = onCall(() => { const { one } = require('./b'); return one }); exports.member = onCall(() => require('./b').two); exports.whole = onCall(() => { const b = require('./b'); return b })")
  const endpoints = Object.fromEntries(['named', 'member', 'whole'].map(name => [`a-${name}`, { entryPoint: `a.${name}`, region: ['us-central1'], platform: 'gcfv2' }]))
  const prints = (one, two, start = '') => {
    write('b.js', `${start}const shared = 1; exports.one = () => ${one} + shared; exports.two = () => ${two}`)
    return Object.fromEntries(Object.values(buildInventory(f, endpoints, {}).inventory).map(item => [item.name, item.fingerprint]))
  }
  const changed = (before, after) => Object.keys(before).filter(name => before[name] !== after[name]).sort()
  const before = prints(1, 1)
  assert.deepEqual(changed(before, prints(2, 1)), ['a-named', 'a-whole'])
  assert.deepEqual(changed(before, prints(1, 2)), ['a-member', 'a-whole'])
  assert.deepEqual(changed(before, prints(1, 1, 'startServer(); ')), ['a-member', 'a-named', 'a-whole'])
})
