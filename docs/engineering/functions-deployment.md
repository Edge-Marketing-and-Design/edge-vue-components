# Shared Firebase deployment

The tooling lives in Edge; it deploys the consuming Hub's `functions/` and root
Firebase configuration. It never deploys `edge/functions/` directly. Paths are
resolved from `edge/deploy.sh`, so the caller's current directory does not
select a different project. There is no root launcher.

After pulling Edge, run `sh edge/edge-update-all.sh` for the normal project
setup and dependency installation. The shared package manifest includes `acorn`,
`eslint-scope`, and `yauzl`. Node, pnpm, Firebase CLI, authenticated gcloud, and
installed Hub/Functions dependencies must be available on PATH. The project
comes from the existing environment/`.firebaserc`; the region comes from
`FIREBASE_STORE_REGION`, then `functions/.env.prod`, then `us-west1`.

Portable verification:

```sh
node --test edge/tests/deploy/*.test.*
sh -n edge/deploy.sh
```

The preview updater leaves the shared entrypoint unchanged. It retains guard
insertion for legacy Hubs that still have only a root deployment script.
When adopting this entrypoint, update external CI/tasks to `sh edge/deploy.sh`
and retire any old root launcher manually.

## Incremental Functions deployment

Keep using `sh edge/deploy.sh`. The shared `edge/scripts/deploy-functions.cjs` runner
selects affected Functions and runs sequential Firebase CLI batches of up to
10 names, including all regions of each selected name. Hosting, Firestore and
Storage stages still run normally.

Firebase requires explicit confirmation when an event-triggered Function newly
enables retries. For those batches, the runner accepts the retry policy declared
in the discovered source by adding `--force` alongside `--non-interactive`.
Ordinary batches, and Functions already deployed with retries, do not add it.
Before adding it, the runner checks Firebase's matching name selectors against
both local and remote inventories: no unselected child names or locally removed
endpoints may match, and existing Functions cannot change generation or event
trigger type in that forced batch. Such migrations require a separate explicit
deployment. These checks retain deletion/migration protection that Firebase's
`--force` would otherwise bypass. Fingerprints/checkpoint formats do not change;
failed Functions remain pending and only healthy deployed Functions checkpoint. Frontend-only changes skip Functions and
their IAM stage once a baseline exists.

```sh
sh edge/deploy.sh                     # Normal deployment, affected Functions only
sh edge/deploy.sh --plan-functions    # Read-only selection, no build or deployment
sh edge/deploy.sh --allow-broad       # Accept a plan that selects most Functions
sh edge/deploy.sh --all-functions     # Force all Functions, then normal other stages
```

If a plan selects more than half of a Hub with over 20 Functions, the deployment
stops before the build and lists the widest reasons. The same rule applies again
once the lock is held, before anything is written. Source that cannot be traced
selects everything and needs the same approval. Read them. If they are
expected, rerun with `--allow-broad`; otherwise fix the cause. `--all-functions`
already states that intent.

Before normal deployment work, `edge/deploy.sh` reads the shared deployment lock.
If present, it exits with the owning machine and start time, before Git fetches,
dependency installs, builds or preview configuration checks. This is a lock
check, not a claim that the remote process is still alive. It never clears a
lock. Missing locks permit normal checks; permission/API failures stop the run.
`--plan-functions` skips this early gate and remains available during a deploy.
The later generation-conditional acquisition still prevents concurrent runners
if another deployment starts after the early check. A conflict there uses the
same concise ownership message.

The plan loads production Function modules for SDK discovery, as Firebase CLI
does, but does not invoke handlers. It reads cloud metadata and shared state;
it does not create a bucket, acquire a lock, change IAM or write state. Installed
root/Functions dependencies and authenticated Firebase/gcloud CLIs are required.

Selection uses content fingerprints, not the last local Git commit. Each SDK
handler export is traced through its referenced declarations and local helper
exports, including destructured imports, namespace members and reexports.
For example, editing `verifyHistoryIdentity` selects `cms-trackHistory`, rather
than every function exported by `cms.js`. A shared helper selects all of its
consumers. Lexical scope distinguishes callback parameters from imported names.
A top-level constant that is proven to only compute a value from literals,
`process.env`, other proven constants and side-effect-free built-ins (for example
`Math.max(1, Number(process.env.LIMIT || 20))` or `JSON.stringify({ ... })`)
belongs to the handlers that use it. So do error classes without static parts.
Anything not proven counts as startup work for every Function that loads the file.
Module initialization and its execution order are included because requiring a
module executes top-level work, even when an imported binding is unused.
Pure helper imports do not add a global startup dependency. Startup `import()`
promises follow module initialization separately from their exported values;
pure exports are included only for handlers that consume that promise. The
existing local `kvMirror` handler factories, `kvAllowList` serializer factory,
and `cmsAgentMcp.createRemoteCms` factory construct local values and are traced through their consumers. This exception
matches the resolved local export, not a function name in an unrelated module.
Changing those factories to perform unrelated global work would require updating
this initialization contract. Known Firebase v2 trigger registrations stored in
local constants also construct deferred handlers; their callback bodies belong
to the registered endpoint, not to every endpoint importing the entry module.
The tracer verifies the resolved official SDK import, or the configured SDK
wrapper in functions/config.js, rather than trusting a same-named function.
Options must be statically pure for this exception. Eager option calls,
non-SDK config replacements and unknown factory calls remain conservative.
The callbacks and their complete dependencies are still traced for the actual
endpoint consuming that registered handler. Expression-only local factories with statically pure bodies, static metadata
spreads, literal-array `join`, `path.join`/`resolve`, and `Promise.all` of literal
imports are local value construction. Imported modules still contribute any
actual startup side effects. Unknown startup calls remain conservative.

For example, adding this dependency changes `one`, not an unrelated `two`:

```js
const { value } = require('./pure-helper')
exports.one = onCall(() => value())
exports.two = onCall(() => 2)
```
Package inputs are scoped to handlers that import/use them, including package
subpaths, static `import()` and ESM side-effect imports. Each consumed package
includes its declared spec and the resolved npm lock dependency/optional/peer
closure, including nested versus hoisted resolution. Unused dependency and
dev-tool changes do not select unrelated handlers. Missing required peers,
missing/unrecognized locks and unsupported resolution retain whole-manifest/
lock comparison for the affected consumer. Linked/local package sources fail
closed because their content cannot be proven from an immutable npm lock entry.
Node runtime, module/build settings, lock format, SDK endpoint options and
shared deployment configuration remain shared inputs. Of `package.json` scripts,
only install and build hooks count, with the scripts and local files they name;
test and convenience scripts do not. Of `firebase.json`, only the `functions`
section counts, and of `.firebaserc`, only `projects`. Hosting, rules and
emulator settings deploy in their own stages.

Production `.env` values remain shared because SDKs can read variables without
an explicit application `process.env.NAME` reference. They are parsed, so comments,
ordering and equivalent quoting do not trigger deployment. Value changes still
select all handlers conservatively. A consuming Hub may explicitly list retired
keys in its root `package.json` under `edgeDeploy.retiredEnvironmentKeys` (an
array of environment variable names). No keys are exempt by default. A listed
key is excluded only when none of the statically discovered production source
identifiers/string literals reference it. A reference disables the exemption.
This changes comparison only, never actual configuration/runtime values.
The same Hub policy is used when comparing immutable historical archives.
Exact v1–v8 comparison remains unchanged, preserving checkpoint source proof.
Runtime overrides referenced by application source remain included. Diagnostics show key names, never environment values.
For example, a template-engine upgrade now reports only its consumers:

```text
cms-runOperation: handler dependencies changed
  package @edgedev/template-engine: 26.10.2 -> 26.10.4
```

Cached local imports do not contribute a second initialization. Built-in module
imports add no global startup work. The reviewed `cmsAgentMedia.createAgentMedia`
factory constructs deferred operations; its implementation follows its actual
consumers. Immediate side-effect statements or unknown calls added to that
factory disable this exception. Genuine shared initialization, including
Firebase setup and unknown startup calls, still affects all consumers.
 Runtime assets
identified by literal local imports or `path.join(__dirname, ...)` /
`path.resolve(__dirname, ...)` follow their consuming handlers. Directory paths
include additions and removals. JSON imports are data dependencies rather than
global startup effects. For example:

```js
const path = require('node:path')
const contractsDir = path.join(__dirname, 'agent-contracts')
// Changes to index.json or a contract select handlers using contractsDir,
// rather than every Function in the deployment.
exports.contract = onCall(() => readContract(contractsDir))
```

Unclassified non-code assets remain global conservatively. Unreferenced source
backups (`*.js.backup`, `*.cjs.bak`, etc.) are excluded; explicitly consumed
backups are fingerprinted through their reader. Runtime Markdown follows known
paths, while unrelated documentation is excluded.
Comments outside traced definitions and unused pure declarations do not select
Functions. This is conservative static tracing, not runtime execution analysis:
unsupported module/export structures use the full local dependency closure.
`module.exports = { ...shared, own }` is followed when `shared` is a whole local
module (`const shared = require('./shared')` or an inline `require`); a key
written after the spread replaces the shared one. Spreads of anything else are
unsupported structures. A module like that, loaded by `index.js`, widens every
Function; the plan then prints `Broad dependency fallback` with the file name.
A `require` inside a function follows only the exports it names, as in
`const { a } = require('./b')` or `require('./b').a`. Any other use of the module
follows all of it.
A computed environment key (`process.env[name]`) widens only the Functions that
run that code: they depend on every known environment key and the file's full
local dependencies.
Emulator/debug logs (`firestore-debug.log`, `pubsub-debug.log`, etc.),
`.env.dev`, `.env.local` and `.DS_Store` are excluded. Fingerprints normalize
ordinary permissions to `644` and executable permissions to `755`; differences
such as `600` versus `644` or `664` across developer checkouts do not select
Functions. Executable-bit changes remain meaningful. Selection output includes
the reason for each pending regional endpoint, plus aggregate reason counts.
Dynamic `require`/`import`, unresolved local files and unparsed source force all
Functions, and the plan names the file. New/missing,
non-ACTIVE or externally updated remote Functions are selected too. Bump the
planner `VERSION` deliberately when its fingerprint semantics change; reconcile
the versioned state explicitly rather than silently accepting an old schema.

### One release, started by a person

`sh edge/deploy.sh` is the only way to release. Merging or pushing starts nothing.
After the read-only checks, `edge/scripts/release-hub.cjs` runs five stages: build,
Functions, Hosting, Firestore and Storage.

- **One commit:** the release is tied to the full commit that was checked out, which
  must be clean and equal to `origin/main`. If the checkout moves, a tracked file
  changes, or the built site is replaced, the release stops before the next stage.
  Commits merged meanwhile are mentioned at the end and wait for another release.
- **One lock:** the same lock as before now covers every stage, and is checked
  before each stage and Functions batch.
- **One record:** `functions/release-v1.json` in the state bucket holds the project,
  commit, attempt, operator machine, each stage's status and times, and the last
  complete release. A failed or interrupted stage leaves the release incomplete.
- **Finishing it:** rerun the same command. Verified Functions are not deployed
  again; the build and the other stages repeat, which is safe. If the process was
  killed outright, the record still says `running` and the lock must be removed by
  hand first, as described below.
- **Separate Functions deployments** are refused; use `--plan-functions` to preview.

### Long deployments, usage limits and interruptions

A full deployment is expected to pause and recover without help. Leave it running;
its log says what it is waiting for.

- **Source check:** before and after each batch the runner compares the contents
  of `functions/`, the root configuration files and external inputs with what it
  planned. Only if a file differs does it trace the handlers again, and it stops
  only if production inputs changed.
- **Brief Google or network failures:** requests answered with 429 are repeated
  after 2, 5, 15, 30 and 60 seconds, or longer if Google asks. Dropped
  connections and 5xx answers are repeated for reads and for generation-checked
  state and lock writes. A write whose answer was lost counts as saved only if
  the stored object is exactly what was sent.
- **A batch that hits a usage limit:** the runner saves the Functions that did
  deploy, waits 1, 4, then 10 minutes, and retries only the rest, in groups of 5,
  2, then 1. Temporary build and network failures get two shorter retries. Any
  other failure, such as an error in a Function's code, stops the run at once.
  A Function from a failed batch is saved only if the CLI also reported it
  successful.
- **Proof of what shipped:** a Function is saved only when its version on the
  server is new since just before the batch and has settled, the revision that
  version created receives 100% of requests, the live settings (timeout, memory,
  CPU, concurrency, instances, access, secret names and event trigger) match the
  declared ones, and the server's immutable source archive holds this checkout's
  production files. Scheduler timings and values of variables set outside the
  source are not compared. If another
  deployment replaced it, or its version never changed, it stays pending and the
  run says why. The other Functions in the batch are still saved. Each checkpoint
  records the source archive, revision and commit.
- **Final check:** after the last batch, every Function in the Hub is checked
  again, including the ones this run skipped, until one complete inventory agrees
  with everything verified. If a version changes while the checks run, that
  Function is checked again, for up to six rounds.
- **Wrong or unknown:** wrong traffic, settings or revision counts only when seen
  twice in a row; the release then fails and only that Function is requested
  again. A replaced or missing Function is selected by the next plan anyway. A
  check that could not be made (refused access, an outage, an unreadable or
  unfinished answer) also fails the release, but changes no checkpoint and
  requests nothing: restore access and rerun. Refused access stops further reads.
- **Sign-in:** gcloud and the Firebase CLI sign in separately. Both are checked
  before the build. A new gcloud token is requested before each batch, and a
  rejected one is replaced once. If either is signed out, the run stops and names
  the command to run; finished Functions stay saved.
- **Progress:** each batch prints the time, how many Functions are done and an
  estimate of the time left. A batch or wait longer than a minute prints a line
  every minute.
- **Stopping:** at any point after the lock is taken, Ctrl-C, a closed terminal or
  a normal kill ends the current step and releases the lock. During source
  analysis this can take a minute. Repeating the
  interrupt does not cut the lock's release short. If the lock cannot be released, the original error is
  still shown, followed by the exact command that removes that lock.

### Shared deployment state contract

The default bucket is `<project-id>-hub-deploy-state`; `DEPLOY_STATE_BUCKET`
can override the name. It must belong to the target project, enforce public
access prevention and use uniform bucket access. The first actual deployment
creates it if missing. No new public IAM grants are made for this bucket.
Deployers need project metadata read, bucket metadata read/create (create only
for initial setup), object read/create/update/delete, Function metadata read,
Cloud Run metadata/IAM read, and the existing Firebase deployment/invoker-update
permissions. Permission/API failures stop deployment rather than pretending
there are no changes. Everyone deploying this project must use the same bucket.
The one-time legacy transition additionally requires read access to the Gen 2
deployed source objects identified by `buildConfig.sourceProvenance`.

`functions/state-v1.json` contains `version`, `projectId`, and `functions`, a map
keyed by `<region>/<function-name>`. Each entry stores `fingerprint`,
`fingerprintVersion`, `remoteUpdateTime` and `deployedAt`. The object name stays
unchanged; its current schema/fingerprint version is 9. Exact version-1 through
version-8 fingerprint comparators remain available for migration. Version-6 and newer
entries additionally store `inputSummary`: file/definition hashes, consumed
package versions and lock-closure hashes, and environment-key hashes. This lets
the next plan name specific source, package, configuration and environment-key
changes without exposing source contents or secret values.

For an ACTIVE legacy endpoint whose remote update time matches its checkpoint,
the planner reads its immutable deployed source ZIP generation. It verifies
object identity, size and checksum, validates bounded ZIP paths/modes/content,
and materializes files only in a private temporary directory, removed afterward.
Historical source is analyzed statically and never required/executed. Matching
archive checksums share a download/analysis within the run. Metadata reads have
bounded concurrency. Repo-level configuration inputs absent from the archive
must also match the exact recorded old fingerprint before the proof is accepted.
This does not depend on Git history, local deploy history or the other
developer's checkout.

Only an exact original-format match can produce a new handler fingerprint for
that deployed source. The planner compares that old handler fingerprint to the
current handler fingerprint. Thus editing source before the first upgrade no
longer forces unchanged namespace siblings to deploy. Changed handlers remain
pending. Preview reports this comparison without changing cloud state.

A normal deployment migrates proven baselines under its existing lock and
generation precondition, rechecking server versions before writing. Unchanged
endpoints upgrade without deploying. A changed endpoint retains the **old**
handler fingerprint until its deployment passes health/IAM checks; failed or
interrupted deployments never mark pending code current. Original deployed
timestamps are preserved during conversion. Reconciliation evidence records
the immutable source bucket/object/generation and archive SHA-256, not source.
Unverified legacy source is explicitly reported. When the archive is readable but
the checkpoint does not describe it with the current options (for example, after
a memory change), that Function is simply selected and deployed. A missing, non-ACTIVE or
externally updated legacy endpoint is already selected for actual deployment;
it is never upgraded/skipped without proof, but does not need a baseline
conversion to deploy. Its checkpoint changes only after successful deployment.
For unchanged remote identities, ordinary deployment stops
before promoting checkpoints or starting batches if required proof is missing;
resolve read access/configuration or deliberately use `--all-functions`.
Explicit full deployments do not need source recovery. After migration, normal
handler comparisons require no historical source downloads. All deployers must
pull the updated scripts before using version-9 state; older runners fail closed.
Before the first version-9 write, the runner copies the older state to
`functions/state-v1.before-v9.json` in the same bucket. To go back to an older
runner, copy that file over `functions/state-v1.json` while no deployment is
running; Functions deployed since then appear as changed and are selected again.
Old formats are computed only while saved checkpoints still use them.
An operator-requested `redeployRequested: true` selects just that checkpoint's
Function even when its fingerprint matches. Successful deployment replaces the
checkpoint and clears this one-time request; failed deployments retain it.
Older operator-initialized checkpoints may additionally retain `reconciledAt`
and `reconciliation` evidence from their original reconciliation.
No source, plaintext env values, tokens or
credentials are stored. A Function is checkpointed only after CLI success, ACTIVE
Function state, latest Gen 2 Cloud Run revision readiness, and callable invoker
verification. State updates use GCS generation preconditions.

The first deployment has no trusted baseline, so it deploys every Function.
After a failure, rerun the same command: everything already checkpointed is
skipped. Edits during deployment abort the current batch checkpoint. Removed tracked
Functions stop the runner for deliberate deletion/migration and state
reconciliation; this script never automatically deletes Functions. Direct CLI
deployments, which should be avoided, do not update this state and will be detected through remote
`updateTime` drift on the next normal deployment.

`functions/deploy-lock.json` stores a unique hostname/process/nonce owner and
start time. A generation-conditional lock serializes cooperating deployers;
there is no automatic stale-lock takeover. After a killed process, inspect that
exact object and confirm no local or remote deployment remains active before
an operator removes it with a matching generation precondition. Do not delete
the bucket or baseline to clear a lock. Direct Firebase CLI deployments bypass
this coordination, so do not run them concurrently with the script.

