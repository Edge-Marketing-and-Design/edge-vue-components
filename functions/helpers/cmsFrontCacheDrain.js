const { bootstrapDestination, deliverNext } = require('./cmsFrontCacheStore')

// Each destination retains its own ordered, leased stream. Only independent
// destinations overlap; one pass still attempts at most one event per stream.
async function drainDestinations({
  db,
  destinations,
  logger,
  now = Date.now,
  bootstrap = bootstrapDestination,
  deliver = deliverNext,
}) {
  const startedAt = now()
  const enabled = destinations.filter(destination => destination.mode !== 'disabled')
  let cursor = 0
  const summary = { checked: 0, acknowledged: 0, idle: 0, retry: 0, errors: 0 }
  async function worker() {
    while (cursor < enabled.length && now() - startedAt <= 90000) {
      const destination = enabled[cursor++]
      try {
        await bootstrap(db, destination)
      }
      catch {
        summary.errors++
        logger.error('Front cache bootstrap requires attention', { destinationId: destination.id })
        continue
      }
      try {
        const outcome = await deliver(db, destination)
        summary.checked++
        if (outcome.status === 'acknowledged') summary.acknowledged++
        else if (outcome.status === 'idle') summary.idle++
        else if (outcome.status === 'blocked' || outcome.status === 'missing-secret') {
          summary.errors++
          logger.error('Front cache delivery requires attention', {
            destinationId: destination.id, outcome: outcome.status, httpStatus: outcome.httpStatus,
          })
        }
        else summary.retry++
      }
      catch {
        summary.errors++
        logger.error('Front cache delivery requires attention', { destinationId: destination.id })
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(3, enabled.length) }, worker))
  return { ...summary, elapsedMs: now() - startedAt }
}

module.exports = { drainDestinations }
