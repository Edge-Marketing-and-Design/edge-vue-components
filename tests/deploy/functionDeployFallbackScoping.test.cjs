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
test('startup constants follow their users; anything that could act stays shared', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-values-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  fs.mkdirSync(path.join(root, 'functions'))
  const write = (file, content) => fs.writeFileSync(path.join(root, 'functions', file), content)
  write('package.json', '{}')
  write('index.js', "exports.a = require('./a')")
  write('lists.js', "const STATES = [{ name: 'a', title: 'b' }]; module.exports = { STATES }")
  const endpoints = Object.fromEntries(['uses', 'other'].map(name => [`a-${name}`, { entryPoint: `a.${name}`, region: ['us-central1'], platform: 'gcfv2' }]))
  const prints = (value, before = '') => {
    write('a.js', `const { STATES } = require('./lists'); const start = 2; ${before}\n${/^class/.test(value) ? value : `const VALUE = ${value}`}\nexports.uses = onCall(() => VALUE); exports.other = onCall(() => 1)`)
    return Object.fromEntries(Object.values(buildInventory(root, endpoints, {}, { formats: [9] }).inventory).map(item => [item.name, item.fingerprint]))
  }
  const changed = (one, two, before) => { const a = prints(one, before), b = prints(two, before); return Object.keys(a).filter(name => a[name] !== b[name]).sort() }
  for (const [one, two] of [
    ['Math.max(1, Number(process.env.LIMIT || 20) || 20)', 'Math.max(1, Number(process.env.LIMIT || 21) || 21)'],
    ["JSON.stringify({ a: 'x', b: { c: [1] } })", "JSON.stringify({ /* note */ a: 'x', b: { c: [1] } })"],
    ["String(process.env.A || '').trim().replace(/x$/, '')", "String(process.env.A || 'b').trim().replace(/x$/, '')"],
    ["(process.env.A || 'a|b').split('|').map(s => s.trim()).filter(Boolean)", "(process.env.A || 'a|c').split('|').map(s => s.trim()).filter(Boolean)"],
    ['Object.fromEntries(STATES.map(state => [state.name, state.title]))', 'Object.fromEntries(STATES.map(state => [state.title, state.name]))'],
    ['Number.isFinite(start) && start >= 1 ? Math.floor(start) : 64', 'Number.isFinite(start) && start >= 1 ? Math.floor(start) : 65'],
    ['class VALUE extends Error {}', 'class VALUE extends Error { a() {} }'],
  ]) assert.deepEqual(changed(one, two), ['a-uses'], one)
  for (const [one, two, before] of [
    ['register(1)', 'register(2)'], ['String(register(1))', 'String(register(2))'],
    ['Math.max(1, 2)', 'Math.max(1, 3)', 'const Math = custom;'], ['JSON.stringify({ toJSON() { act(1) } })', 'JSON.stringify({ toJSON() { act(2) } })'],
    ['JSON.stringify({ get a() { return act(1) } })', 'JSON.stringify({ get a() { return act(2) } })'], ["['a'].map(item => act(item, 1))", "['a'].map(item => act(item, 2))"],
    ['(start = 3)', '(start = 4)'],
    ['class VALUE { static a = act(1) }', 'class VALUE { static a = act(2) }'], ['class VALUE extends mixin(1) {}', 'class VALUE extends mixin(2) {}'], ['class VALUE { static { act(1) } }', 'class VALUE { static { act(2) } }'],
  ]) assert.deepEqual(changed(one, two, before), ['a-other', 'a-uses'], one)
})
test('strict mode reaches the code it changes and nothing else', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-strict-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  fs.mkdirSync(path.join(root, 'functions'))
  const files = {
    'package.json': '{}', 'index.js': "exports.a = require('./a'); exports.b = require('./b')",
    'a.js': "const { help } = require('./help'); exports.one = onCall(() => help()); exports.two = onCall(() => 2)",
    'b.js': "const { limit } = require('./pure'); const { load } = require('./esm.mjs'); exports.one = onCall(() => limit); exports.two = onCall(() => load())",
    'help.js': 'exports.help = () => { undeclared = 1 }; exports.other = () => 3', 'pure.js': 'exports.limit = 5', 'esm.mjs': 'export const load = () => 1', 'start.js': 'startServer(); exports.x = 1',
  }
  const endpoints = Object.fromEntries(['a', 'b'].flatMap(group => ['one', 'two'].map(name => [`${group}-${name}`, { entryPoint: `${group}.${name}`, region: ['us-central1'], platform: 'gcfv2' }])))
  const prints = (changes = {}) => {
    for (const [file, content] of Object.entries({ ...files, ...changes })) fs.writeFileSync(path.join(root, 'functions', file), content)
    return Object.fromEntries(Object.values(buildInventory(root, endpoints, {}, { formats: [9, 8] }).inventory).map(item => [item.name, item]))
  }
  const base = prints()
  const changed = (changes, before = base) => { const after = prints(changes); return Object.keys(after).filter(name => after[name].fingerprint !== before[name].fingerprint).sort() }
  const strict = file => ({ [file]: `'use strict'\n${files[file]}` })
  assert.deepEqual(changed(strict('a.js')), ['a-one', 'a-two'])
  assert.deepEqual(changed(strict('help.js')), ['a-one'])
  assert.deepEqual(changed(strict('pure.js')), ['b-one'])
  assert.deepEqual(changed({ 'help.js': `/* note */ "use strict";\n${files['help.js']}` }), ['a-one'])
  // Always strict already, or not a directive.
  assert.deepEqual(changed(strict('esm.mjs')), [])
  assert.deepEqual(changed({ 'help.js': `'use other'\n${files['help.js']}` }), [])
  assert.deepEqual(changed({ 'help.js': `${files['help.js']}\nconst text = 'use strict'` }), [])
  // Real startup work in a strict file runs for everyone who loads it.
  const start = { 'a.js': `require('./start'); ${files['a.js']}` }
  const loaded = prints(start)
  assert.deepEqual(changed({ ...start, ...strict('start.js') }, loaded), ['a-one', 'a-two', 'b-one', 'b-two'])
})
