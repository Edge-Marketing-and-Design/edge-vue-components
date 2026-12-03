# Automatic cache Worker routes

The Hub reconciles exact-host Cloudflare Worker routes independently of Pages
domain connectivity. An unavailable cache integration leaves the existing Pages
website in place. No renderer source edit or new registration API is required.

## Server configuration

```env
CMS_CACHE_ROUTING_ENABLED=true
CMS_CACHE_WORKER=cache-worker
```

The existing `CLOUDFLARE_PAGES_PROJECT`, `CF_ACCOUNT_ID` and
`CLOUDFLARE_PAGES_API_TOKEN` select the deployment and provider account. The token
needs zone/DNS read, Pages domain access and Workers Routes Write permission.
Do not put credentials or routing configuration on Site documents. Other Hubs
remain disabled unless their own deployment enables this integration. Functions
emulators never reconcile routes, even if production environment flags leak in.

The flag authorizes server-side notification registration for newly published,
registry-owned sites. `cms-cache-routing-sites/{sha256(siteKey)}` stores only the
published site identity, Pages project and deterministic destination ID. It uses
the existing `HUB_INVALIDATION_URL` / `HUB_INVALIDATION_SECRET` bindings and the
normal ordered outbox, bootstrap, acknowledgement and retry protocol. Explicit
`CMS_FRONT_CACHE_CONFIG` destinations take precedence, including disabled ones.
Existing registered streams remain deliverable with routing disabled so final
purges can finish. This flag does not enable the frontend's HTML cache fills.

## Reconciliation

`cms-ensurePublishedSiteDomains`, `cms-retrySiteDomainSync` and the existing
registrar attach/detach flow feed durable hostname work. The additional
`cms-syncCacheRoutingFromDomainRegistry` trigger ignores telemetry-only writes
but records ownership changes. `cms-drainCacheRouting` processes due work each
minute (up to 12 hosts per pass with a 90-second start budget).

`cms-cache-routing-hosts/{hostname}` is backend-only durable intent and ledger:
generation, ready time, former site identities, Pages cleanup intent, per-host
lease, provider rule IDs/patterns/destination, and separate status/reason. It is
outside the organization so deleting a site or its registry document cannot
erase cleanup. A 240-second lease exceeds the Function's 180-second lifetime;
uncertain provider work retains the lease until expiry. Each provider call has
an eight-second timeout. Generation and current published/registry ownership
are checked before mutations. An old execution cannot delay a newer request.

Before attachment, the worker:

1. Resolves apex, www and aliases through current registry ownership and the
   current **published** domain list. Conflicting reservations fail closed.
2. Runs the existing serialized site-resolution writer for the current/former
   site identities, including disabled pointers and publication checkpoints.
3. Queues an idempotent full-site invalidation in the existing outbox and waits
   for acknowledged bootstrap plus HTTP 200 acknowledgements for that work.
4. Verifies actual Pages activation and the longest matching active account
   zone, with proxied CNAME records targeting the configured Pages project.
5. Creates exact-host no-Worker rules for `/_nuxt/*`, `/_edge-fonts/*`,
   `/_files/*`, `/api/*`, `/cdn-cgi/*` and `/_edge/*`, then the `hostname/*`
   cache Worker rule. The no-Worker POST omits `script`. Readback must confirm
   each exact rule before it is reported active.

Intent is persisted before POST, so a timeout is resolved by GET instead of
blindly creating duplicates. Matching rollout rules can be adopted after
ownership/readiness is established. Other Workers, overlapping wildcard/custom
rules and unowned bypasses are conflicts, never overwritten. Missing permission,
an external zone, inactive Pages, or wrong/unproxied DNS records are retryable
unavailability, not a failed website connection.

## Cleanup and migration

Unpublish, domain removal, site deletion, reassignment and deployment disablement
retain the former identity and rules. Before cleanup the worker reconciles the
published pointers and waits for the former site's final full-site purge ACK.
It deletes the recorded HTML Worker rule first, then its recorded bypasses,
checking current IDs, patterns and script associations. Changed/recreated rules
remain for operator review. Partial success preserves the remaining ledger.
Manually installed rollout rules can be adopted for cleanup when a single
former published identity and its receipt establish ownership.

Unpublishing does not remove a Pages binding or release the reserved hostname.
An explicit Pages removal waits for cache cleanup; the retry can finish even if
the original source and registry documents were deleted. A new/current owner
retains its Pages binding. Cleanup intent retains the originating Pages project.
If an older uncertain DELETE loses a current owner's binding, bounded Pages
ensure/verification repairs it before route activation. A newly eligible more
specific zone retires the previous-zone ledger before creating new rules.
Hostname jobs are per host; apex and www have separate
ledgers and leases. No DNS records or nameservers are changed by route work.

Do not change a former receiver URL/identity during migration and assume a new
receiver's ACK purged the old cache. Saved destination hashes block that cutover
for coordinated repair. Retain the old destination/credential until its purge
is acknowledged, then reconcile the new destination. Never delete ordered jobs
or skip sequence numbers to get a green status.

## Status and verification

`domain-registry/{domain}.cacheRouting[hostname]` is separate telemetry with
`status`, `reason`, `worker` and `project`. Existing org mirroring and the
`getCloudflarePagesProject` response carry it without altering `connectionStatus`
or `domainError`. Jobs retain check/retry timestamps and reasons such as
`awaiting-publication-acknowledgement`, `awaiting-former-site-purge`,
`provider-permission-unavailable`, `pages-not-active`, `existing-worker-route`
and `former-destination-changed`. Provider bodies and secrets are never stored
in these diagnostics. The scheduler logs aggregate outcome counts.

Local checks: `node --test functions/tests/cms-cache-routing*.unit.test.cjs`,
the existing publication and domain tests, and shared/deployable file identity.
Before production rollout, verify token permissions, exclusion readback, warm
HTML invalidation/refill and actual cleanup against the deployed frontend.
Local mocked tests do not prove provider permissions or production cache state.

References: [Cloudflare route API](https://developers.cloudflare.com/api/resources/workers/subresources/routes/methods/create/),
[route precedence and no-Worker exclusions](https://developers.cloudflare.com/workers/configuration/routing/routes/),
[publication/invalidation contract](front-cache-publication.md).
