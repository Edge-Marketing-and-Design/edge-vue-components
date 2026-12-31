// Prove that a top-level expression only computes a value: it reads literals,
// process.env and other proven constants, and calls built-ins that cannot
// change anything. Such a value belongs to the Functions that use it, not to
// every Function that loads the file. Anything unrecognized is not proven.
//
// Kinds: 'string' | 'number' | 'boolean' | 'regexp' | 'primitive' (a string or
// undefined, such as process.env.NAME) | 'plain' (a data object) | 'any' (data
// read from one) | { array: kind } | { set: true }.
const property = node => node?.computed ? (typeof node.property?.value === 'string' ? node.property.value : null) : node?.property?.name
const SCALAR = new Set(['string', 'number', 'boolean', 'primitive', 'any'])
const STRING_METHODS = {
  trim: 'string', trimStart: 'string', trimEnd: 'string', toLowerCase: 'string', toUpperCase: 'string', replace: 'string', replaceAll: 'string',
  slice: 'string', substring: 'string', padStart: 'string', padEnd: 'string', concat: 'string', charAt: 'string', toString: 'string',
  startsWith: 'boolean', endsWith: 'boolean', includes: 'boolean', indexOf: 'number', split: { array: 'string' },
}
const NUMBER_FUNCTIONS = ['Number', 'parseInt', 'parseFloat']
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b)
const merge = (a, b) => same(a, b) ? a : SCALAR.has(a) && SCALAR.has(b) ? 'any' : null

function createValueProver({ inspect, resolve }) {
  const active = new Set()
  // `params` maps callback parameter names to the kind of value they receive.
  function kind(node, info, params = {}) {
    if (!node || active.has(node)) return null
    active.add(node)
    try { return prove(node, info, params) } finally { active.delete(node) }
  }
  const builtin = (node, name, info) => node?.type === 'Identifier' && node.name === name && !info.references.get(node.start)?.resolved?.defs.length
  const scalar = (node, info, params) => SCALAR.has(kind(node, info, params))
  function exported(file, name) {
    const info = inspect(file)
    return info.ast && !info.ambiguous && info.exports.has(name) ? kind(info.exports.get(name), info) : null
  }
  function identifier(node, info, params) {
    if (Object.hasOwn(params, node.name)) return params[node.name]
    if (builtin(node, 'undefined', info)) return 'primitive'
    const definition = info.bindings.get(info.references.get(node.start)?.resolved)
      || (info.references.has(node.start) ? null : [...info.bindings].find(([variable]) => variable.name === node.name)?.[1])
    if (definition?.parent?.kind !== 'const') return null
    const { id, init } = definition.node
    const imported = info.importOf(init)
    if (!imported) return id.type === 'Identifier' ? kind(init, info) : null
    const dependency = resolve(info.file, imported.specifier)
    const entry = id.type === 'ObjectPattern' && id.properties.find(p => p.type === 'Property' && !p.computed && p.value.type === 'Identifier' && p.value.name === node.name)
    const names = [...imported.members, ...(entry ? [entry.key.name || entry.key.value] : [])]
    return dependency && names.length === 1 && /\.(?:js|cjs|mjs)$/.test(dependency) ? exported(dependency, names[0]) : null
  }
  // A callback given to a built-in array method.
  function callback(node, info, params, received) {
    for (const [name, result] of [['Boolean', 'boolean'], ['String', 'string'], ['Number', 'number']]) if (builtin(node, name, info)) return result
    if (node?.type !== 'ArrowFunctionExpression' || node.async || node.body.type === 'BlockStatement'
      || node.params.length > 2 || node.params.some(param => param.type !== 'Identifier')) return null
    const names = node.params.map(param => param.name)
    return kind(node.body, info, { ...params, ...(names[0] ? { [names[0]]: received } : {}), ...(names[1] ? { [names[1]]: 'number' } : {}) })
  }
  function method(node, info, params) {
    const name = property(node.callee), receiver = kind(node.callee.object, info, params)
    const args = node.arguments
    if (!name || !receiver) return null
    if (receiver === 'string') return Object.hasOwn(STRING_METHODS, name) && args.every(arg => kind(arg, info, params) === 'regexp' || scalar(arg, info, params)) ? STRING_METHODS[name] : null
    if (receiver.set) return name === 'has' && args.every(arg => scalar(arg, info, params)) ? 'boolean' : null
    if (!receiver.array) return null
    if (['map', 'filter', 'some', 'every', 'find'].includes(name)) {
      const result = args.length === 1 && callback(args[0], info, params, receiver.array)
      if (!result) return null
      return name === 'map' ? { array: result } : name === 'filter' ? receiver : name === 'find' ? (SCALAR.has(receiver.array) ? 'any' : null) : 'boolean'
    }
    if (!args.every(arg => scalar(arg, info, params))) return null
    return { join: 'string', includes: 'boolean', indexOf: 'number', slice: receiver }[name] || null
  }
  function call(node, info, params) {
    const { callee, arguments: args } = node
    const all = test => args.every(arg => arg.type !== 'SpreadElement' && test(arg))
    const data = arg => !!kind(arg, info, params)
    if (callee.type === 'Identifier') {
      if (builtin(callee, 'String', info) || builtin(callee, 'encodeURIComponent', info)) return all(arg => scalar(arg, info, params)) ? 'string' : null
      if (builtin(callee, 'Boolean', info)) return all(data) ? 'boolean' : null
      return NUMBER_FUNCTIONS.some(name => builtin(callee, name, info)) && all(arg => scalar(arg, info, params)) ? 'number' : null
    }
    if (callee.type !== 'MemberExpression') return null
    const name = property(callee)
    const first = args.length ? kind(args[0], info, params) : null
    if (builtin(callee.object, 'Math', info)) return /^(?:max|min|floor|ceil|round|trunc|abs|sign|pow|sqrt)$/.test(name) && all(arg => scalar(arg, info, params)) ? 'number' : null
    if (builtin(callee.object, 'Number', info)) return /^is(?:Finite|Integer|NaN|SafeInteger)$/.test(name) && all(arg => scalar(arg, info, params)) ? 'boolean' : null
    if (builtin(callee.object, 'JSON', info)) return name === 'stringify' && args.length && all(data) ? 'string' : null
    if (builtin(callee.object, 'Array', info)) {
      if (name === 'isArray') return all(data) ? 'boolean' : null
      return name === 'from' && args.length === 1 ? (first === 'string' ? { array: 'string' } : first?.array ? first : null) : null
    }
    if (builtin(callee.object, 'Object', info)) {
      if (args.length !== 1) return null
      if (name === 'fromEntries') return first?.array?.array ? 'plain' : null
      if (first !== 'plain') return name === 'freeze' && first?.array ? first : null
      return { keys: { array: 'string' }, values: { array: 'any' }, freeze: 'plain' }[name] || null
    }
    return method(node, info, params)
  }
  function prove(node, info, params) {
    const each = nodes => nodes.map(child => kind(child, info, params))
    if (node.type === 'Literal') return node.regex ? 'regexp' : node.value === null ? 'any' : ['string', 'number', 'boolean'].includes(typeof node.value) ? typeof node.value : null
    if (node.type === 'TemplateLiteral') return node.expressions.every(child => scalar(child, info, params)) ? 'string' : null
    if (node.type === 'Identifier') return identifier(node, info, params)
    if (node.type === 'MemberExpression') {
      if (node.object.type === 'MemberExpression' && builtin(node.object.object, 'process', info) && property(node.object) === 'env' && property(node)) return 'primitive'
      const from = kind(node.object, info, params), name = property(node)
      if (name === 'length' && (from === 'string' || from?.array)) return 'number'
      return name && from === 'plain' ? 'any' : null
    }
    if (node.type === 'LogicalExpression') {
      const [left, right] = each([node.left, node.right])
      // `process.env.NAME || 'default'` is always a string.
      if (left === 'primitive' && right === 'string' && node.operator !== '&&') return 'string'
      return left && right ? merge(left, right) : null
    }
    if (node.type === 'BinaryExpression') {
      const [left, right] = each([node.left, node.right])
      if (!SCALAR.has(left) || !SCALAR.has(right)) return null
      if (['==', '!=', '===', '!==', '<', '<=', '>', '>='].includes(node.operator)) return 'boolean'
      return node.operator === '+' ? (left === 'string' || right === 'string' ? 'string' : left === 'number' && right === 'number' ? 'number' : 'any') : /^(?:[-*/%]|\*\*)$/.test(node.operator) ? 'number' : null
    }
    if (node.type === 'UnaryExpression') return !kind(node.argument, info, params) ? null : { '!': 'boolean', 'typeof': 'string' }[node.operator] || (['-', '+'].includes(node.operator) && scalar(node.argument, info, params) ? 'number' : null)
    if (node.type === 'ConditionalExpression') {
      const [test, yes, no] = each([node.test, node.consequent, node.alternate])
      return test && yes && no ? merge(yes, no) : null
    }
    if (node.type === 'ArrayExpression') {
      const kinds = node.elements.map(child => child && child.type !== 'SpreadElement' ? kind(child, info, params) : null)
      return kinds.every(Boolean) ? { array: kinds.reduce((a, b) => a && merge(a, b), kinds[0] || 'any') || 'any' } : null
    }
    // Data only: a function here could run later, as toJSON does.
    if (node.type === 'ObjectExpression') return node.properties.every(p => p.type === 'Property' && p.kind === 'init' && !p.computed && !p.method
      && (p.key.name || p.key.value) !== '__proto__' && kind(p.value, info, params)) ? 'plain' : null
    if (node.type === 'NewExpression') return builtin(node.callee, 'Set', info) && node.arguments.length <= 1 && (!node.arguments.length || kind(node.arguments[0], info, params)?.array) ? { set: true } : null
    if (node.type === 'CallExpression') return call(node, info, params)
    return null
  }
  // Statements that declare without running anything: a directive (strict mode is
  // recorded with the code it affects), or a class
  // that extends nothing or a built-in error and has no static parts.
  function declarationOnly(statement, info) {
    if (statement.type === 'ExpressionStatement' && typeof statement.directive === 'string') return true
    if (statement.type !== 'ClassDeclaration') return false
    const parent = statement.superClass
    return (!parent || ['Error', 'TypeError', 'RangeError'].some(name => builtin(parent, name, info)))
      && statement.body.body.every(member => member.type !== 'StaticBlock' && !member.computed && (member.type === 'MethodDefinition' || !member.static))
  }
  return { provenValue: (node, info) => !!kind(node, info), declarationOnly }
}

module.exports = { createValueProver }
