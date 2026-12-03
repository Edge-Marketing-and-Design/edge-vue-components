# Published versions and frontend cache invalidation

Last verified: 2026-12-02, public backfill and delivery/retry tests; per-Hub activation and HTML-cache readiness are separate operator decisions

## Ownership and compatibility

Firestore remains the editor and publication source. Existing KV canonical keys,
index keys, metadata, numeric versions, site revisions, retries and render
contracts remain. Published page, post and theme JSON gains one additive
`publicationRevision` field: a SHA-256 receipt of its original public JSON.
Existing fields are not removed or reinterpreted. No page receives a manufactured
site-wide version bump. Ordinary private/user mirrors are unchanged.

The shared producer lives in `functions/cmsFrontCache.js`, the KV completion
hooks and the `cmsFrontCache*` helpers (identical in `edge/functions/`). It has no
property-provider branches, browser-authored destinations or frontend code.
External producers and the frontend owner Worker remain separate integrations.

An unset `CMS_FRONT_CACHE_CONFIG` means no destinations and no authority clients.
Publication bookkeeping runs after successful public writes; it does not make
HTTP requests without a configured destination. No production environment,
secret, database, DNS, rule or cache setting is configured by these files.

## Completed-publication tracking

`kvMirror` prepares a metadata-only record before public KV writes. Its final
collection-generation write checkpoints the exact generation actually written,
the public receipt, source path/time and existing numeric version. The full
canonical JSON is never copied into the outbox. Finalization retries carry this
descriptor, and successful retry writes use the same completion hook.

Sites checkpoint only after the existing serialized site writer has completed
the full site document, hostname pointers and generation marker. Their receipt
is the existing site revision. Registry-only ownership changes also create
invalidation work even when that revision is unchanged. The existing site
checkpoint is still authoritative for the writer's retry behavior.

Preparation and completion errors cannot reverse a successful content write or
fail its publication. Completion bookkeeping failures enqueue a metadata-only KV
retry; queue failures are explicitly logged. Pending work is never treated as
success. A process interrupted before mirror completion retains a pending
record, and the scheduled worker warns when it remains pending for five minutes.
Resume the existing mirror retry or republish the affected record; never mark
an uncertain pending record complete manually.

Tracked paths by default:

- `organizations/{orgId}/sites/{siteId}/published/{pageId}`
- `organizations/{orgId}/sites/{siteId}/published_posts/{postId}`
- `organizations/{orgId}/themes/{themeId}` (the existing public projection only)
- Completed `published-site-settings` projections through the site writer.

### Backfill existing public receipts

`edge/scripts/backfill-front-cache.cjs` is dry-run by default:

```sh
node edge/scripts/backfill-front-cache.cjs --project PROJECT --sites-file sites.json
node edge/scripts/backfill-front-cache.cjs --project PROJECT --sites-file sites.json --run-id RUN --apply --production
```

The sites file is an explicit JSON array of full `sites:ORG:SITE` keys, at most
50; match the receiving frontend's registered consumers. This operator script
uses the existing gcloud sign-in through the deployment REST client (no new ADC
login or credential file). It lists only published pages/posts and referenced
themes, caps a run at 4000 records, and queues metadata-only `replayPublicMirror`
jobs through the established topic queue. The retry worker validates each
canonical key/path, loads the current SDK snapshot and invokes the existing
public mirror. It never accepts serialized content from the operator. Equal
before/after theme snapshots suppress artificial site-version bumps. Missing
sources are skipped; actual mirror failures use the existing durable retries.

Site reconciliation uses the existing coalesced site queue and serialized writer.
No draft or published source document is rewritten by the backfill, and no receipt
is marked complete merely because a job was queued. Verify completed record/site
checkpoints and full bootstrap acknowledgements before allowing HTML cache fills.
An interrupted operator run can be rerun with a fresh run ID; successful mirrors
remain safe to replay. Reusing an ID with existing queue documents fails closed.

An organization-level custom collection mirror can opt in with
`publicCollection: true` on `createKvMirrorHandler` or
`createKvMirrorHandlerFromFields`. It must use the canonical
`collection:orgId:docId` grammar. Personal-data collection names are refused.
The flag is server code, not a field accepted from a browser or stored record.
Do not opt private collections into this integration.

Backend-only state is in top-level `cms-front-cache-records`,
`cms-front-cache-publications`, `cms-front-cache-sites`,
`cms-front-cache-scopes` (with generation shards), `cms-front-cache-streams`,
`cms-front-cache-deliveries` and `cms-front-cache-fanout`. They contain public
identifiers/receipts and delivery diagnostics, never bearer secrets or content
bodies. Existing rules are not changed. Operators must set a retention policy
for acknowledged history before a large rollout; never expire pending work,
sequence history or unresolved tombstones.

## Destination registry and delivery

Set `CMS_FRONT_CACHE_CONFIG` to a server-owned JSON object using
`functions/cms-front-cache.config.example.json` as the shape, not a production
configuration. Secrets are resolved from the named environment bindings, must
have at least 32 characters and must be provided securely by the operator.
The example is not loaded automatically. Do not commit real secrets.

Each Hub keeps its own two server-only values: `HUB_INVALIDATION_URL` (the full
owner-Worker URL ending in `/_edge/cache/invalidate`) and
`HUB_INVALIDATION_SECRET` (the bearer credential). Store local values in ignored
`functions/.env`, which Firebase loads for Functions, or provide them through the
deployment environment. Do not put them in Nuxt public config, the shared subtree
or a tracked environment file. Existing tracked `.env.prod` and `.env.dev` files
are not secret stores for this integration. Never reuse the invalidation secret
for the separate published-version authority.

Destination fields: stable `id`, full `siteKey`, `endpointEnv`, `secretEnv`,
`mode`, `bootstrapId` and optional `readers` aliases. `endpointEnv` defaults to
`HUB_INVALIDATION_URL` when neither URL field is supplied, and `secretEnv` defaults
to `HUB_INVALIDATION_SECRET`. A legacy literal `endpoint` remains supported;
specify either `endpoint` or `endpointEnv`, never both. Missing/malformed URL
bindings fail validation without exposing their value. The example references
these environment names, not any Hub's actual URL or credential. All reader
aliases must be registered by the frontend.

Setting the two values alone does not create destinations, select sites, enable
delivery or enable outer caching. The per-site registry and explicit delivery
mode remain required, so a Hub can prepare its environment before activation.
Local hostnames, literal IPs, URL credentials, query strings and redirects are
rejected; destination DNS and ownership remain operator responsibilities.
Multiple frontends receive independent destination/site streams.

The independent `CMS_CACHE_ROUTING_ENABLED=true` / `CMS_CACHE_WORKER` opt-in
can register newly published, registry-owned sites in a backend-only routing
registry. Notification drain and fanout combine those registrations with the
explicit destinations below; explicit per-site entries (including disabled
ones) take precedence. Automatic streams use the existing per-Hub invalidation
environment bindings and remain available for final purges with routing off.
This does not enable HTML fills. See [automatic route lifecycle](cache-worker-routing.md).

- `disabled`: no requests or jobs for this destination.
- `prelaunch`: normal delivery, but a 404 records `awaiting-frontend` quietly
  and retries after 15 minutes. Publishing does not wait. The exact job remains
  queued; a 404 is not a successful purge or permission to skip its sequence.
- `active`: 400/401/403/404/409/413 and an invalid 200 acknowledgement block the
  stream for repair. Network, 5xx, 408 and 429 failures retry with backoff (up to
  one hour between attempts). No later sequence overtakes blocked work.

The public-mutation checkpoint and deliverable work are committed in one
Firestore transaction. Fanout has its own idempotent transaction: a stable event
ID, immutable payload and contiguous sequence per destination/site. HTTP is
outside these transactions. A leased delivery is acknowledged only for a 200
body with matching `eventId`, `ok: true` and a valid `epoch`.

The scheduled drain checks up to three independent destinations concurrently,
with at most one delivery attempt per stream per pass. Existing stream leases,
sequence ordering and retry delays still govern delivery. A matching bootstrap ID
and persisted `bootstrapThrough` skip repeated bootstrap site/receipt/dedup reads;
unacknowledged bootstrap jobs still go through normal delivery. A changed
`bootstrapId` performs the usual fresh bootstrap. Destination failures are logged
without preventing other destinations from being checked. A summary reports idle,
acknowledged, retry and error counts plus destination-processing time.

The worker sends a full-site receipt plus the changed record receipt (null for
a confirmed deletion). Shared themes fan out to published consuming sites;
explicit public org collections conservatively fan out within the organization.
Draft page/post writes never enter the public mirror. An old completion/fanout
cannot replace a newer canonical receipt.

New streams bootstrap all available tracked page/post/theme receipts. All known
published page and theme receipts must exist before that bootstrap is queued.
Checks split into ordered jobs of at most 100, with conservative capacity limits.
`bootstrapThrough` records the final bootstrap sequence. Outer cache admission
must stay disabled through the entire bootstrap and all outstanding jobs.

When enabling after a disabled interval, change the operator-owned `bootstrapId`
to a fresh label. This appends a current bootstrap without resetting sequence
history. Keep outer fills disabled while re-bootstrapping. Changing an endpoint
under an existing destination blocks its old jobs rather than leaking them to
a new target. Endpoint migrations, malformed payloads, sequence conflicts and
capacity exhaustion require coordinated operator repair. Do not delete a job,
reset a sequence or skip an event to get a green status. Credential rotation can
reuse the same named secret binding and exact queued payload.

## Authoritative version reader

`cmsFrontCache-publishedVersions` is an authenticated POST HTTP Function, not a
public browser endpoint. A frontend-owned Worker adapter exposes its private
`PUBLISHED_VERSION_AUTHORITY` service binding and forwards to this Function with
the separate authority bearer secret. A Firebase Function cannot itself be a
Cloudflare service binding. Deploy and wire that adapter in its frontend task.

Request: `schemaVersion: 1`, exact `host`, full `siteKey`, `path` including query,
and `scopes`. Each configured `authorities` entry has an `id`, `secretEnv` and
explicit site allowlist. Unauthorized requests cannot read Firestore. Responses
are private/no-store, CDN no-store and noindex. No upstream URL, arbitrary KV
key, database path or purge parameter is accepted from the request.

Implemented aliases reuse existing values:

| Alias | Committed public value |
| --- | --- |
| `site` | Existing numeric site version, serialized as a string |
| `page` | Existing numeric published page version, as a string |
| `dynamic` | `0` only for fully covered pages without external data |
| `collections` | Existing sorted shard-generation vector SHA-256, or `0` for no collections |
| `source:site-revision` | Existing full-site `revision` |
| `source:page-receipt` | The page's additive `publicationRevision` |
| `source:theme-receipt` | The theme's additive `publicationRevision` |

The frontend supplies `build` itself. Values are compared for equality, not sorted
as numeric versions or timestamps. This reader does not fetch KV or the
notification-fed frontend fence. It checks current public Firestore inputs
against completed receipts, the site revision, published menus and exact registry
ownership, so a source that changed before mirror completion is not called
current. Current source validation scans published pages (as the existing site
revision calculation does); the JSON response is small, but this is not a promise
of a single database read. Benchmark and optimize with a committed manifest
before large-site rollout, without caching the authoritative answer.

For covered pages it returns the handoff's `complete: true` response with the
requested version aliases. Unknown coverage returns `complete: false` with a
short `unavailable` reason. The frontend adapter must preserve UNKNOWN/503,
never replace it with a cached or empty healthy version vector.

## Explicit activation gates (not silently implemented by enabling a flag)

- Existing published records have no new receipts until their public mirrors
  run. Bootstrap must replay them with the controlled public backfill above
  (or republish through the established workflow);
  never fabricate successful receipts from source reads alone.
- Collection generation values are recorded exactly on future successful
  writes, but a partial ledger is not a complete baseline. The authority requires
  a verified scope baseline and publication-consistent collection projection
  (`coverage: verified`, `projectionReady: true`) before returning that fingerprint
  as complete. No code here automatically asserts those gates. Do not set these
  fields merely to suppress an incomplete response. Mutable KV-list consistency
  remains the separate projection/readiness work described in the frontend handoff.
  That verification must also exercise duplicate and concurrent mirror writes to
  the same generation shard; a recorded checkpoint alone cannot make the KV
  mutation and Firestore ledger one atomic operation.
- Native post detail routes, renderer-owned overrides, external/API sources,
  legacy inline sources and unsupported route/source grammars return incomplete.
  Their generic renderer/provider adapters must supply matching coverage first.
  No property-specific logic or external credentials belong in the shared Hub.
- Producer record coverage, all bootstrap batches, receiver capacity, real
  managed HIT/purge behavior, signed origin wiring and failure paths need staging
  verification before activating outer caching. This local work does not opt
  Inspire Action or any other frontend into a rollout.

Run `node --test functions/tests/cms-front-cache.unit.test.cjs
functions/tests/site-resolution.unit.test.cjs edge/tests/kvMirrorVersions.test.mjs`
as one command. No production resources are needed for these tests.
