// Compare a Function's declared options with what the server is running.
// Mirrors how the Firebase CLI applies them: an option set to null is reset to
// the default, and one that is absent keeps the server's current value.
const memoryCpu = mb => mb <= 2048 ? 1 : mb <= 8192 ? 2 : mb <= 16384 ? 4 : 8
const megabytes = (value) => {
  const [, amount, unit] = String(value || '').match(/^(\d+(?:\.\d+)?)(M|Mi|G|Gi)?$/) || []
  return amount === undefined ? null : Number(amount) * (/^G/.test(unit || '') ? 1024 : 1)
}
const last = value => String(value || '').split('/').pop()
const projectOf = remote => String(remote?.name || '').match(/^projects\/([^/]+)\//)?.[1]
const defaultBucket = (live) => { try { return JSON.parse(live.environmentVariables.FIREBASE_CONFIG).storageBucket } catch { return undefined } }
const list = values => JSON.stringify([...values].sort())

// `problems` were seen on the server. `missing` were not reported at all, which
// proves nothing either way.
function compareSettings(endpoint, remote) {
  if (!endpoint || endpoint.platform !== 'gcfv2') return { problems: [], missing: [] }
  const live = remote?.serviceConfig || {}
  const problems = [], missing = []
  const check = (label, option, fallback, actual) => {
    if (option === undefined) return
    const wanted = option ?? fallback
    if (actual === undefined || actual === null) missing.push(label)
    else if (String(wanted) !== String(actual)) problems.push(`${label} is ${actual === '' ? 'not set' : actual} instead of ${wanted === '' || wanted === undefined ? 'not set' : wanted}`)
  }
  const memory = endpoint.availableMemoryMb ?? 256
  const cpu = typeof endpoint.cpu === 'number' ? endpoint.cpu : endpoint.cpu === 'gcf_gen1' ? undefined : endpoint.availableMemoryMb === undefined ? undefined : memoryCpu(memory)
  check('timeout', endpoint.timeoutSeconds, 60, live.timeoutSeconds)
  check('memory (MB)', endpoint.availableMemoryMb, 256, megabytes(live.availableMemory))
  check('CPU', cpu, undefined, live.availableCpu)
  if (cpu !== undefined) check('concurrency', endpoint.concurrency, cpu >= 1 ? 80 : 1, live.maxInstanceRequestConcurrency ?? 1)
  check('minimum instances', endpoint.minInstances, 0, live.minInstanceCount ?? 0)
  // Without a declared maximum, Google may show none or its own default.
  if (endpoint.maxInstances !== null) check('maximum instances', endpoint.maxInstances, undefined, live.maxInstanceCount ?? 'not limited')
  check('ingress', endpoint.ingressSettings, 'ALLOW_ALL', live.ingressSettings)
  if (endpoint.vpc !== undefined) check('VPC connector', endpoint.vpc?.connector ? last(endpoint.vpc.connector) : '', '', last(live.vpcConnector))
  if (typeof endpoint.serviceAccountEmail === 'string' && !endpoint.serviceAccountEmail.endsWith('@')) check('service account', endpoint.serviceAccountEmail, undefined, live.serviceAccountEmail)
  if (endpoint.secretEnvironmentVariables) {
    const wanted = list(endpoint.secretEnvironmentVariables.map(secret => secret.key)), actual = list((live.secretEnvironmentVariables || []).map(secret => secret.key))
    if (wanted !== actual) problems.push(`secrets are ${actual} instead of ${wanted}`)
  }
  if (endpoint.entryPoint && !remote?.buildConfig?.entryPoint) missing.push('entry point')
  else if (endpoint.entryPoint && remote.buildConfig.entryPoint !== endpoint.entryPoint) problems.push(`entry point is ${remote.buildConfig.entryPoint} instead of ${endpoint.entryPoint}`)
  const trigger = endpoint.eventTrigger, actual = remote?.eventTrigger
  if (!!trigger !== !!actual) problems.push(`its event trigger is ${actual ? 'unexpected' : 'missing'}`)
  else if (trigger) {
    check('event type', trigger.eventType, undefined, actual.eventType)
    check('retry policy', trigger.retry ? 'RETRY_POLICY_RETRY' : 'RETRY_POLICY_DO_NOT_RETRY', undefined, actual.retryPolicy)
    const filters = [...Object.entries(trigger.eventFilters || {}).map(([name, value]) => [name, value, undefined]),
      ...Object.entries(trigger.eventFilterPathPatterns || {}).map(([name, value]) => [name, value, 'match-path-pattern'])]
    for (const [name, value, operator] of filters) {
      // With no bucket named, local discovery guesses the project's old default
      // bucket name. The CLI uses the real one, which the server also reports.
      if (name === 'bucket' && value === `${projectOf(remote)}.appspot.com` && actual.eventFilters?.some(filter => filter.attribute === name && filter.value === defaultBucket(live))) continue
      const matches = name === 'topic' ? last(actual.pubsubTopic) === last(value)
        : actual.eventFilters?.some(filter => filter.attribute === name && filter.value === value && (filter.operator || undefined) === operator)
      if (!matches) problems.push(`event filter ${name} is not ${value}`)
    }
  }
  return { problems, missing }
}

module.exports = { compareSettings }
