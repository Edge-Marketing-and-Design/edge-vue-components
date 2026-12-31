// Which deployment failures are worth waiting for, and for how long.
const SECOND = 1000
const MINUTE = 60 * SECOND
// Google counts most API limits per minute, so these reach past one window.
const REQUEST_DELAYS = [2, 5, 15, 30, 60].map(value => value * SECOND)
// CPU quota needs longer to clear than request quota. Retry fewer at a time.
const QUOTA_STEPS = [{ wait: MINUTE, size: 5 }, { wait: 4 * MINUTE, size: 2 }, { wait: 10 * MINUTE, size: 1 }]
const TEMPORARY_STEPS = [{ wait: 15 * SECOND, size: 5 }, { wait: MINUTE, size: 2 }]

const plain = text => text.replace(/\x1b\[[0-9;]*m/g, '')
const SIGN_IN = /Authentication Error|credentials are no longer valid|Failed to authenticate|HTTP Error: 401/i
const QUOTA = /exceeded maximum retries while deploying functions|quota exceeded|exceeded (?:your |the )?(?:current )?quota|RESOURCE_EXHAUSTED|HTTP Error: 429|too many requests|rate limit exceeded/i
const TEMPORARY = /HTTP Error: (?:409|5\d\d)|unable to queue the operation|ECONNRESET|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|socket hang up|network timeout|fetch failed|Build failed with status: (?:EXPIRED|TIMEOUT|INTERNAL_ERROR)|Build failed with status: FAILURE and message: An unexpected error occurred/i

function classifyFailure(output = '') {
  const text = plain(output)
  if (SIGN_IN.test(text)) return 'sign-in'
  return QUOTA.test(text) ? 'quota' : TEMPORARY.test(text) ? 'temporary' : null
}
const retrySteps = kind => kind === 'quota' ? QUOTA_STEPS : kind === 'temporary' ? TEMPORARY_STEPS : []

// `<region>/<name>` for every Function the Firebase CLI says it deployed.
function reportedSuccesses(output = '') {
  return new Set([...plain(output).matchAll(/functions\[(?:[\w-]+:)?([\w-]+)\(([\w-]+)\)\] Successful (?:create|update) operation/g)]
    .map(([, name, region]) => `${region}/${name}`))
}

function sleep(milliseconds, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new Error('Deployment interrupted'))
    const stop = () => { clearTimeout(timer); reject(new Error('Deployment interrupted')) }
    const timer = setTimeout(() => { signal?.removeEventListener('abort', stop); resolve() }, milliseconds)
    signal?.addEventListener('abort', stop, { once: true })
  })
}

function duration(milliseconds) {
  const minutes = Math.round(milliseconds / MINUTE)
  if (milliseconds < MINUTE) return `${Math.max(1, Math.round(milliseconds / SECOND))} sec`
  return minutes < 60 ? `${minutes} min` : `${Math.floor(minutes / 60)} hr ${minutes % 60} min`
}

module.exports = { REQUEST_DELAYS, classifyFailure, duration, reportedSuccesses, retrySteps, sleep }
