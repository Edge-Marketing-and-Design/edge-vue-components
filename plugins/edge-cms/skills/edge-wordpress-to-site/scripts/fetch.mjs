// Polite fetching of public pages for pages.mjs and crawl.mjs.
export const USER_AGENT = 'Mozilla/5.0 (compatible; EdgeCMSImport/1.0; site migration)'

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

export async function fetchPage(url, { fetchImpl = fetch, retries = 2 } = {}) {
  for (let attempt = 0; ; attempt++) {
    try {
      const response = await fetchImpl(url, { headers: { 'User-Agent': USER_AGENT, Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8' }, redirect: 'follow' })
      const type = response.headers.get('content-type') || ''
      const body = await response.text()
      if ((response.status === 429 || response.status >= 500) && attempt < retries) {
        await sleep(2000 * (attempt + 1))
        continue
      }
      return { url, finalUrl: response.url || url, status: response.status, type, body }
    }
    catch (error) {
      if (attempt >= retries) return { url, finalUrl: url, status: 0, type: '', body: '', error: error.message }
      await sleep(1000 * (attempt + 1))
    }
  }
}

// Runs fn over items, `limit` at a time.
export async function pool(items, limit, fn) {
  const results = new Array(items.length)
  let next = 0
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const index = next++
      results[index] = await fn(items[index], index)
    }
  }))
  return results
}

export const safeName = key => key.replace(/[^\w.-]+/g, '-').slice(0, 120)
