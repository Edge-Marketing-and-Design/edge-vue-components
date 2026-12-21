# Edge CMS MCP

This MCP server serves one Edge Hub (Clearwater Hub, emd-cms, iafsc-hub or
any other): read-only Firestore visibility, a guarded local workspace for CMS
library blocks, production theme context for block and page building, and
draft-only CMS operations through an agent key. It is shared Edge code
(`edge/tools/mcp/cms` in every Hub); each Hub keeps its own config.

Reads use the Firebase Admin SDK on a read-only service account. Writes never
use it: the only write tools, `cms_check_operation` and `cms_run_operation`,
call the Hub's `cms-agentOperation` endpoint with an agent key, and that
endpoint can only create drafts (see "Draft-only CMS operations"). Nothing
here can publish a page, release a block, or touch Cloudflare KV.
`cms_checkout_block` only writes local files beneath the configured
workspace.

Tool names, descriptions and input schemas live in
`edge/lib/cmsAgentMcpTools.js`, shared with the Hub's remote MCP endpoint
(`cms-agentMcp`, `edge/functions/cmsAgentMcp.js`), which serves the
Hub-endpoint tools to editors without a checkout. Change a tool there, not in
`src/server.js`, and keep its two copies under `edge/functions/helpers/` and
`functions/helpers/` identical (`test/tool-definitions.test.js` checks).

The block, theme, usage and audit reads (`cms_find_block`, `cms_block_base`,
`cms_find_theme`, `cms_get_theme`, `cms_find_usage`, `cms_audit_blocks`) live
in `edge/lib/cmsAgentReads.js`. This server runs them on its read-only service
account; the remote endpoint runs the same code as the operator. Keep its two
copies under `edge/functions/helpers/` and `functions/helpers/` identical.

Two tools are local only and stay out of the remote list
(`CMS_AGENT_REMOTE_TOOL_NAMES`): `cms_compare_instances`
(`src/compare-instances.js`) renders every placed instance of a block before
and after a proposed definition, applied the way a release applies it
(`edge/functions/helpers/cmsBlockPropagation.js`), with the same Data Source
records on both sides, and reports the differences, drifted markup copies and
values in fields the new schema drops; `cms_override_component`
(`src/override-component.js`) reads the `emd-cms-front` component an override
block renders as from `EDGE_CMS_RENDERER_REPO`, compares the fields it reads
with the block's schema and sources, and checks the deployed override
manifest (`cmsRendererManifestUrl` in the config, or
`CMS_RENDERER_MANIFEST_URL`).

`cms_guide` serves `edge/functions/agentGuide/cms-agent-guide.md`, the same
workflow guide the remote endpoint serves. The remote `cms_contract` reads the
Hub's contracts from `functions/agent-contracts/`; after editing a contract,
run `node scripts/cms/sync-agent-contracts.mjs` in the Hub.

For event registration blocks, start with `cms_guide` section **Event
registration helper** and `cms_contract` kind `blocks`, section **Event
registration helper**. The latter includes the copyable HTML. Use kind
`posts`, section **Event registration** for the event settings. This is a
normal Detail block, not a Vue override or a contact form.

## Generic Firestore Tools

- `firestore_list_collections`: list child collections at the root or below a document path.
- `firestore_get_document`: read one document by path.
- `firestore_sample_collection`: sample documents from one collection.
- `firestore_infer_schema`: infer a field/type summary from sampled collection documents.
- `firestore_compare_schema`: compare the current inferred schema to a saved schema JSON object.
- `firestore_find_field`: scan sampled collection documents for documents missing or containing a field.

Collection/document paths can use configured aliases such as `@listings` when `defaultOrgId` is configured.

## CMS Block Workspace Tools

- `cms_find_block`: find production library blocks by exact `docId` or bounded name/tag/type/theme search. Results are in document id order; pass `nextStartAfter` back as `startAfter` to page past `limit`.
- `cms_audit_blocks`: validate every production library block in an
  organization with the shared block validator and Hub import settings. It
  applies the required keys, organization themes and the organization's block
  tag list (`cmsBlockTags`: tags outside it, and content tag counts other than
  one or two, summarized under `summary.blockTags`), runs render checks with
  empty and sample Data Source records, and reports renderer ownership. It
  reads production once, writes the full per-block report to
  `.tmp/cms-block-audits/<orgId>/<timestamp>.json`, and returns a summary by
  rule plus the blocks with errors.
- `cms_checkout_block`: download one exact production block into a guarded local workspace.
- `cms_status`: compare the immutable checkout base, editable local block, and current production document.
- `cms_diff`: diff `base-local`, `base-production`, or `local-production`.
- `cms_resolve_override`: report the exact matching `emd-cms-front` Vue override, ambiguity, or CMS HTML fallback.
- `cms_find_usage`: find persisted instances whose `blockId` references the library block, in each site's pages, the templates site, and each site's draft posts and published snapshots. Page hits are `kind: "page"` (`pageId`, `pageName`, `pageType`); post hits are `kind: "post"` (`postId`, `title`, `slug`, `source` `draft` or `published`); both carry `instanceId` and `fieldPath`. Scans are bounded (`maxCmsPageScanDocuments`, `maxCmsPostScanDocuments`, default 500 per collection); `scanned` lists each collection and whether its `scanTruncated`.
- `cms_validate`: validate a local or production block with the Hub's shared
  block validator (`edge/lib/cmsBlockValidation.js`). It checks Template v2
  structure, schema, and grammar, including unbalanced loops and
  conditionals, and renders the block with empty and generated sample Data
  Source records. It also reports renderer ownership. The response keeps
  `errors`, `warnings` and `info` as strings, plus `templateVersion`,
  `renderingOwner`, `declaredSources` and `sourceCalls`. It adds `issues`, the
  structured findings (`{ code, severity, path, message }`). Render checks use
  `@edgedev/template-engine` from the Hub's root `node_modules`; when it cannot
  load, they are reported as `render.skipped`.

The default checkout location is:

```text
.tmp/cms-block-workspace/<orgId>/<docId>/
  block.json
  base.json
  checkout.json
```

- `block.json` is the editable working copy.
- `base.json` is the immutable production document captured at checkout.
- `checkout.json` records the Firestore path, update time, content hash, and resolved renderer component.

Running `cms_checkout_block` again is safe only while `block.json` still matches the recorded base. If local work exists, checkout stops without replacing any file.

### Recommended CMS Workflow

1. Use `cms_find_block`, preferably with the exact production `docId`.
2. Use `cms_checkout_block`.
3. Use `cms_resolve_override` to confirm whether the public owner is CMS HTML or an exact Vue component.
4. Edit only the returned `block.json` or the exact reported renderer component, according to ownership.
5. Use `cms_validate`.
6. Use `cms_status` and `cms_diff` immediately before any manual import.
7. If status is `production-changed` or `diverged`, reconcile the production change before importing.

Phase 1 intentionally does not upload or import a block. A later guarded write phase must use an authenticated compare-and-swap boundary rather than adding Firebase write credentials to this server.

## CMS Theme Context Tools

Theme context reads omit the retired `typeRoles` field. The block validator
and audit no longer produce section-role warnings; other theme and template
checks still apply.

- `cms_find_theme`: find production themes by exact `docId`, exact visible
  `name`, or a bounded case-insensitive id/name search.
- `cms_get_theme`: read one exact production theme and return the five theme
  editor surfaces needed by block/page builders.

`cms_get_theme` requires the exact theme id so a duplicate or similar visible
name cannot silently select the wrong theme. Its response includes:

- `themeJSON`: the persisted `theme` value as the exact raw string plus a parsed
  object and validity result.
- `headJSON`: the persisted `headJSON` value as the exact raw string plus a
  parsed object and validity result.
- `customFonts`: bounded public font metadata from organization `files` whose
  `meta.themeId` matches and whose `meta.cmsFont` is true. It also reports whether
  each URL appears in Head JSON and any matching `@font-face` properties.
- `extraCSS`: the exact persisted `extraCSS` string.
- `defaultTemplates`: the persisted `defaultMenus`, `defaultPages`, and
  `defaultSiteSettings`, plus the referenced template page ids derived from the
  menu/page configuration.

### HTML/CSS Block Builder Workflow

1. Use `cms_find_theme` with the visible name if the theme id is unknown.
2. Confirm the returned `themeId`; use `cms_get_theme` with that exact id.
3. Give the returned Theme JSON, Head JSON, Custom Fonts, and Extra CSS to the
   block builder along with the HTML/CSS source package.
4. Build and validate the block/page import package against the returned theme
   tokens and custom classes.
5. Continue manually importing blocks/pages and pasting any proposed theme
   changes into the Hub UI. These MCP tools cannot save or publish them.

## Data contracts

- `cms_contract`: one of the Hub's data contracts as Markdown, read from the
  checkout the server runs in (`kind`: `blocks`, `operations`, `themes`,
  `sites-and-pages`, `posts`, `webcams`; the list grows with
  `src/contracts.js`). It returns the text, the
  contract's title, its `Last verified` line and the path. Call it for every
  kind a task will write before building, and name in the handoff the
  contract line each written field follows. It reads a file only: no key, no
  network, no Firestore. An unknown kind answers with the known ones, and a
  kind whose file is not in the checkout says which branch to pull. The
  CMS contracts are the shared files under `edge/docs/data-contracts/`, each
  followed by the Hub's own `docs/data-contracts/<folder>/hub.md` as a "This
  Hub" section when the Hub has one; Hub-only kinds (webcams) are under the
  Hub's `docs/data-contracts/`.

## Draft-only CMS operations (agent key)

- `cms_check_operation`: plan an operation (theme, new site, site settings
  and menus, templates, draft page and its SEO, block placement, order and
  content, new block, block draft, posts and custom post type entries) and
  get what would change, any problems, and a checksum. Writes nothing.
- `cms_run_operation`: run a checked operation with its checksum. The Hub
  refuses it if anything the check read changed since, or if it has
  problems. Results are drafts, recorded in the Hub's `cms-operations`
  audit log with the organization and the key.
- Both take the operation inline (`operation`) or as `operationFile`: a
  path to a `.json` file holding the whole operation, read by the server and
  sent exactly as written. Use a file for large operations such as a
  `block.draft` from a generator, so nothing is retyped. Relative paths start
  at the Hub checkout; the file must be inside the checkout, the block
  workspace or the temp directory, and at most 2 MB. Results then include
  `operationFile` (path, bytes, sha256); send the same file to the run.
- `cms_upload_media`: add images and PDFs to the organization's media library through
  the Hub's own upload (same file document, R2 copy, Cloudflare variants and
  tags as a Hub upload): public `url` sources the server fetches, or
  `localFile` sources that return a one-time upload link to PUT the file to.
  JPEG, PNG, GIF and WebP up to 10 MB and PDF up to 25 MB; SVG is refused.
  800 new uploads per organization per day. Deduplicates by source URL and
  content, waits for processing, and records the call in `cms-operations` as
  `media.upload`. A PDF's `url` is its Hub file URL (R2).
- `cms_find_media`: find image and PDF media by file ids, source URL, name,
  `kind`, tags or site, with each file's kind, status and Hub URL.
- `cms_block_base`: a block's current definition (open draft, else released)
  and its fingerprint, which `block.draft` must send as `baseHash`.
- `cms_preview_url`: a 15-minute link to the Hub's preview of one draft page
  (or its published copy), rendered with the Hub's block renderer and the
  site's theme. Open it in a browser and screenshot it to compare with the
  design. By default blocks show their unreleased drafts (`blockDrafts`,
  applied to the page's instances as a release would), so a fix can be
  checked before a developer releases it. `viewport: "mobile"` (or
  `medium`, `large`) renders the phone or tablet layout in any window;
  `width` sets a plain page width. Vue override components don't
  render there. Needs `CMS_PREVIEW_TOKEN_SECRET` in the Hub's Functions
  environment.
- `cms_site_readiness`: what stops a site from being finished (the
  readiness codes are in the operations contract, `cms_contract` kind
  `operations`), with whether the local `emd-cms-front` checkout has each
  override component.
- `cms_list_pages`: a site's menus as a tree (Site Root, other menus, Not In
  Menu, with folders and external links) and each page's `pageId`, slug,
  menu title, URL path and status (`draft`, `published`,
  `unpublished-changes`), with `post` for a page with a post view and
  `customPostType` for the defining page of a custom post type; pages in no
  menu are under `unlisted`.
- `cms_get_page`: one page as an outline: its SEO fields (with
  `structuredDataAiLocked`: `page.update` refuses `structuredData` on a locked
  page, as the Hub's AI SEO leaves it alone), version and status, `postType`
  when the page defines a custom post type (its instances then carry
  `useForCustomPost`), then per area (`main`, and `post` when the page has a post view) its rows
  in order with column spans and each column's instances (`instanceId`,
  `blockId`, name, synced and override flags, `behind` the released block,
  values). Use the ids and row indexes with `page.setValues`,
  `page.moveBlock` and `page.removeBlock`. `source: "published"` reads the
  published copy; `includeSchema: true` adds each instance's schema.
- `cms_list_posts`: a site's posts and events, newest first, each with
  `postId`, `name` (slug), title, type, tags, `publishedAt`, `publishAt`,
  status (`draft`, `published`, `unpublished-changes` as the Hub's post
  editor compares it, or `missing` for a snapshot without a draft) and
  `blockIds`, and `postTypeId` for a custom post type entry. Filter by
  `type` (`post`, `event` or a custom type's `custom-...` key), `postTypeId`
  (a custom type's defining page) or `tag`; page with `limit` and
  `startAfter` (`nextStartAfter`).
- `cms_get_post`: one post's fields (title, blurb, tags, featured image,
  restriction rule, the event for events, publication dates, `imported`)
  with `paths` (the URLs the site's post template pages serve it at) and its
  body as rows, columns and instances like `cms_get_page`. Use the ids and
  row indexes with `post.setValues`, `post.moveBlock` and
  `post.removeBlock`. A custom post type entry has no body; it returns
  `postTypeId` and `values` (every content key of the entry; only the detail
  field paths go back through `post.update` `fields.values`).

Post operations (`post.create`, `post.update`, `post.placeBlock`,
`post.setValues`, `post.moveBlock`, `post.removeBlock`) write draft posts
only. A standard post's kind is `postType` (`post` or `event`), since `type`
names the operation; a custom post type entry is made with `postTypeId` (its
defining page) and `values` instead. Publishing, scheduling, dates and an imported post's
`legacyBlog` stay with the Hub.

The end-to-end workflow that uses these tools is the `edge-design-to-site`
skill (`edge/skills/edge-design-to-site`).

Every operation type and field is in the operations contract: call
`cms_contract` with kind `operations` before the first check, and the
`blocks`, `themes` or `posts` contract for what the operation writes. Results
are the Hub's JSON answer plus `httpStatus`; refusals are returned
(`ok: false`, `code`, `message`), not thrown.

The key comes from a developer: in the Hub, Dev Mode > Agent Keys. It acts as
that developer, in one organization, expires and can be revoked. Give it to
the MCP through `EDGE_CMS_AGENT_KEY`, or save it (one line, `chmod 600`) to
the file named by `agentKeyFile` in the Hub's MCP config (Clearwater:
`~/.config/clearwater/cms-agent-key`). The endpoint defaults to
`https://us-central1-<projectId>.cloudfunctions.net/cms-agentOperation`;
`agentEndpoint` in the config or `EDGE_CMS_AGENT_ENDPOINT` overrides it.

## Developer setup (Claude Code and Codex)

Edge developers get the CMS tools and the Edge skills from the Hub checkout
the session runs in, and nothing Edge-specific from their accounts or user
configuration. Account-level tools load in every session, so another Hub's
remote server (with the same tool names) or an older copy of a skill would
sit next to the Hub's own. One-time setup, the same for everyone. To have
an AI agent run it and confirm it works, give the agent `AGENT-SETUP.md`
in this folder.

1. **Checkouts.** Clone each Hub you work on, with `emd-cms-front` next to
   it (`<parent>/<hub>` and `<parent>/emd-cms-front`); the launcher reads
   that path unless `EDGE_CMS_RENDERER_REPO` is set. A symlink to an existing
   `emd-cms-front` checkout works too.
2. **Node.** Install nvm and the version in the Hub's `.nvmrc`. The launcher
   uses it and installs the server's dependencies itself.
3. **Accounts.** Don't add a Hub's remote CMS endpoint (`…/cms-agentMcp`,
   for example "EMD CMS") as a claude.ai connector, don't install the
   `edge-cms` plugin in Claude or Codex, and keep no Edge skill in a claude.ai
   account or in `~/.claude/skills`, `~/.codex/skills` or `~/.agents/skills`.
   Remove any you have; the `claude` CLI keeps copies of removed org plugins
   and account skills under `~/.claude/plugins/synced/` and
   `~/.claude/skills/synced/`, so delete those folders too. Keep no Hub
   server in `~/.claude.json` or `~/.codex/config.toml`.
4. **Access: two sign-ins, both your own, no shared key files.**
   - **Hub connection, per Hub.** In the Hub, open Agent keys
     (`/app/dashboard/agent-keys`), create a Hub connection named for you and
     this computer, and save the credential it shows once to the file the
     Hub's production MCP config names in `agentConnectionFile` (for example
     `~/.config/clearwater/cms-agent-connection`, `chmod 600`). It acts with
     your own Hub permissions for drafts, media, previews and page and post
     reads, and you renew or revoke it on the same page.
   - **Google sign-in, once.** Run `gcloud auth application-default login`
     with the Google account that has access to the Hubs' Firebase projects.
     The server reads each Hub's database as you (**Credentials**). If a Hub
     refuses, ask for access to its Firebase project.
5. **Claude Code.** Open the Hub folder in the desktop app (Code tab) or run
   `claude` there; in the CLI, approve the project's servers once.
6. **Codex.** Open the Hub folder and trust it: Codex reads a project's
   `.codex/config.toml` only in a trusted folder.
7. **Check.** Run `node edge/tools/dev-check.mjs` in the Hub (it exits 1 on a
   problem and names the fix, including a missing connection or sign-in), then start one new session per client: the
   only CMS servers are the Hub's own (for example
   `clearwater-firebase-readonly` and `clearwater-cms-emulator`) plus
   `chrome-devtools`, and each Edge skill is listed once, without an
   `edge-cms:` prefix.

What keeps it current, with nothing to republish: the skills are committed
links to `edge/skills` (`edge/skills/README.md`), so they follow the
checkout's branch; the servers start from the checkout through `launch.sh`,
which fast-forwards a clean `main` and reinstalls dependencies; shared
changes reach each Hub through the `edge/` subtree.

## Setup

Install dependencies once, in the Hub's main checkout:

```bash
npm --prefix edge/tools/mcp/cms install
```

After that, `launch.sh` reinstalls them (`npm ci`) whenever they no longer
match `package-lock.json`.

### Launcher and freshness

Every Hub's `.mcp.json` (and Clearwater's `.codex/config.toml`) starts the
server through `edge/tools/mcp/cms/launch.sh`:

```json
"command": "sh",
"args": ["-c", "exec sh \"$(git rev-parse --show-toplevel)/edge/tools/mcp/cms/launch.sh\""],
"env": { "EDGE_CMS_MCP_CONFIG": "<hub config>" }
```

Before starting the server it:

- fetches `origin/main` (8 seconds at most; skipped offline) for the Hub
  checkout the server runs from and for the `emd-cms-front` checkout
  (`EDGE_CMS_RENDERER_REPO`);
- fast-forwards a checkout that is on `main`, clean and behind; a feature
  branch, a worktree, local changes or local commits are left alone;
- runs `npm ci` where the server's `node_modules` live when they no longer
  match its `package-lock.json`;
- passes the result as `EDGE_CMS_CHECKOUT_STATUS`. When the Hub or
  `emd-cms-front` checkout is behind, `cms_guide`, `cms_contract` and
  `cms_agent_organizations` carry a `checkoutNotice` naming the branch and
  commit count. Nothing is blocked: writes still go through the Hub's checks.

`EDGE_CMS_FRESHNESS=off` skips the fetch, fast-forward and install;
`EDGE_CMS_FETCH_TIMEOUT` changes the fetch limit. `test/launch.test.js`
covers a clean `main` behind, a dirty `main`, a feature worktree, no network
and a missing renderer checkout.

### Hub config

Each Hub has its own config file, named by `EDGE_CMS_MCP_CONFIG` (relative
paths resolve from the Hub root). Clearwater's are
`tools/mcp/config/clearwater.production.json` (production reads) and
`tools/mcp/config/clearwater.emulator.json` (QA). A config with
`"requireEmulator": true` refuses to start unless `FIRESTORE_EMULATOR_HOST`
points at a local emulator. Fields: `serverName`, `projectId` (required),
`environment`, `defaultOrgId`, `allowedPathPrefixes`, `collectionAliases`,
`agentEndpoint`, `agentKeyFile`, `credentialsFile`, `cmsWorkspaceRoot`,
`cmsRendererRepoPath`, `cmsRendererManifestUrl`, scan limits and redaction
lists.

Every `EDGE_CMS_MCP_*` setting also accepts its older
`CLEARWATER_FIRESTORE_MCP_*` name, and `EDGE_CMS_WORKSPACE_ROOT`,
`EDGE_CMS_RENDERER_REPO`, `EDGE_CMS_AUDIT_ROOT` accept `CLEARWATER_CMS_*`.

### Credentials

The server uses two identities, both the developer's own; no key file is
shared between people.

- **Hub connection** (`agentConnectionFile` in the Hub's MCP config, or
  `EDGE_CMS_AGENT_CONNECTION`): issued per person and computer on the Hub's
  Agent keys page. Every draft operation, media call, preview and page or
  post read goes through the Hub with that person's current Hub permissions
  (**Draft-only CMS operations**, **Hub-managed connections**).
- **Google sign-in** (Application Default Credentials, from
  `gcloud auth application-default login`): the other reads (blocks, themes,
  sites, usage, audits, instance comparison, the Firestore tools) go straight
  to the Hub's Firestore with the `projectId` from its MCP config, as that
  person, limited by their access to the Firebase project. Removing someone's
  project access removes it here. This server has no tool that writes to
  Firestore; writes only go through the Hub connection.

Every tool result includes `credentials: { source, account,
readOnlyServiceAccount }`; for a sign-in the source is `google-sign-in`.

A read-only service account key is optional, for automation without a
person (CI, a scheduled check): name it with `EDGE_CMS_MCP_CREDENTIALS` (or
`CLEARWATER_FIRESTORE_MCP_CREDENTIALS`), `GOOGLE_APPLICATION_CREDENTIALS`, or
`credentialsFile` in the MCP config, in that order. A named path that does not
exist is a startup error; the server doesn't fall back to the sign-in. There
is no default key path, so a server never picks up another Hub's key. The
key's service account should hold only `roles/datastore.viewer`:

```bash
gcloud iam service-accounts create firebase-readonly-mcp --project=<project> --display-name="Firebase read-only MCP"
gcloud projects add-iam-policy-binding <project> --member="serviceAccount:firebase-readonly-mcp@<project>.iam.gserviceaccount.com" --role="roles/datastore.viewer"
gcloud iam service-accounts keys create <file> --iam-account=firebase-readonly-mcp@<project>.iam.gserviceaccount.com && chmod 600 <file>
```

The emulator configs need neither.

### Node version

The server needs Node 22 or newer (`package.json` `engines`): the draft,
preview and readiness tools use the built-in `fetch`. MCP clients start it
without an interactive shell, so nvm's directory hooks don't run and the
client's own `PATH` decides, which can be an old nvm default (Node 16 has no
`fetch`: calls fail with "fetchImpl is not a function"). `launch.sh`
therefore runs the Node named in the Hub's `.nvmrc` when nvm has it
installed (`~/.nvm/versions/node/v<version>/bin/node`), and plain `node`
otherwise. `src/node-version.js` stops the server at startup, with the path of
the Node it got, when that is older than 22.

### Git worktrees

`launch.sh` starts the server from the session's own checkout
(`git rev-parse --show-toplevel`), so the server code always matches that
checkout's `.mcp.json`, whatever branch the main checkout has checked out.
A git worktree, such as the ones Claude Code creates under
`.claude/worktrees/`, has no `node_modules` (they are gitignored), so the
launcher links the server's `node_modules` from the main checkout
(`git rev-parse --git-common-dir`) when it is missing, and points the
renderer path (`../emd-cms-front`) and the block workspace
(`.tmp/cms-block-workspace`) at the main checkout's real locations unless
`EDGE_CMS_RENDERER_REPO` or `EDGE_CMS_WORKSPACE_ROOT` is set. Install the
dependencies once, in the main checkout.

An earlier launcher started the server from the main checkout itself; it
broke every session whose branch didn't match the main checkout's (the
server moved from `tools/mcp/firebase-readonly` to `edge/tools/mcp/cms`).

## Codex MCP Config

Clearwater's checkout ships `.codex/config.toml` with the same two servers
and launcher as `.mcp.json` (production read-only and the emulator). Codex
reads it from the project root; reconnect Codex after changing it. Another
client can run the server directly from the Hub's main checkout, with the
Hub's config:

```bash
EDGE_CMS_MCP_CONFIG=tools/mcp/config/clearwater.production.json node /absolute/path/to/clearwater-hub/edge/tools/mcp/cms/src/server.js
```

Credentials resolve as described under **Credentials**: your Google sign-in and the Hub connection.

## Aliases

The default config includes:

- `@organization` -> `organizations/{orgId}`
- `@blocks` -> `organizations/{orgId}/blocks`
- `@themes` -> `organizations/{orgId}/themes`
- `@listings` -> `organizations/{orgId}/listings`
- `@organizationUsers` -> `organizations/{orgId}/users`
- `@socialTemplates` -> `organizations/{orgId}/socialTemplates`
- `@socialTemplateVersions` -> `organizations/{orgId}/socialTemplateVersions`

Examples:

```text
firestore_sample_collection collectionPath=@listings
firestore_find_field collectionPath=@listings fieldPath=photos mode=missing
cms_find_block docId=clearwater-agent-bio-contact
cms_checkout_block docId=clearwater-agent-bio-contact
cms_status docId=clearwater-agent-bio-contact
cms_diff docId=clearwater-agent-bio-contact comparison=base-local
cms_find_theme query=Clearwater Main
cms_get_theme themeId=ZfAQ5pwetm9j2iXYFnE8-copy
cms_contract kind=blocks
```

## Safety Notes

- Reads use the Firebase Admin SDK. Firestore security rules are not the safety boundary for reads; use a read-only service account.
- No tool calls `set`, `create`, `update`, `delete` or `storeDoc`. The only writes go through `cms-agentOperation` with an agent key, which authorizes as the key's creator and can only create drafts; the Hub records every run.
- An emulator config (`requireEmulator: true`) never talks to a real project.
- `cms_checkout_block` is the only tool that changes local state, and it refuses to overwrite a locally changed checkout.
- `cms_contract` reads only files under `edge/docs/data-contracts/` and the Hub's `docs/data-contracts/`.
- Keep service account JSON files out of git.
- Keep `allowedPathPrefixes` narrow when production data access is enabled.
- CMS block/page/site scans are bounded. Treat `scanTruncated`, `siteScanTruncated`, or `resultTruncated` as an incomplete result, not proof of absence.
- Theme and custom-font reads are bounded. Treat `scanTruncated` on either
  response as incomplete rather than proof that no other theme/font exists.
- Override resolution diagnoses the local renderer checkout. The actually deployed `emd-cms-front` build remains authoritative.
- Sensitive fields matching `redactedFieldNames` or `redactedFieldPatterns` are redacted from returned documents.

## Verification

```bash
npm --prefix edge/tools/mcp/cms test
npm --prefix edge/tools/mcp/cms run check
```

## Hub-managed connections (preferred for multi-org operators)

Create a personal/device connection in **Dev Mode → Agent Keys → Hub connections**.
Store its `cmsac.…` credential in one private file outside Git. Configure:

```json
{
  "agentConnectionFile": "~/.config/your-hub/cms-agent-connection",
  "agentConnectionEndpoint": "https://REGION-PROJECT.cloudfunctions.net/cms-agentConnection",
  "defaultOrgId": "",
  "allowedOrganizationIds": []
}
```

`EDGE_CMS_AGENT_CONNECTION` can supply the credential instead of the file.
Connection mode never falls back to `agentKeyFile` or `EDGE_CMS_AGENT_KEY`.
Existing single-org key configurations continue to work when connection mode
is not configured. Use HTTPS for production endpoints.

1. Call `cms_agent_organizations`. Follow `nextStartAfter` until null, even if
   a filtered page is empty. The Hub checks live permissions; new organizations
   do not require another local key or config edit.
2. Call `cms_open_session` with an exact `orgId`, `scope: "site"` and `siteId`.
   Check the returned organization/site names against the job. For library/theme
   work or creating a site, deliberately choose `scope: "organization"` instead.
3. Pass the returned `sessionId` to check/run/preview/readiness and the page
   and post reads (`cms_list_pages`, `cms_get_page`, `cms_list_posts`,
   `cms_get_post`) along with the
   target org/site. A wrong org/site handle is refused before sending an operation.
   Run still needs the checksum from check.

The client automatically renews short-lived credentials for that handle's exact
original target. Handles do not change the target of another job and tokens stay
private in process memory. After MCP restart, open a new session.

Renew the parent connection in the Hub (7/30/90 days) without replacing its local
credential. Revoke it there to stop all its issued sessions on their next request.
Expired/revoked parents and lost permissions are refused, including for cached
sessions. Expired connections can be renewed by their creator; revoked ones
require a new connection. Each operator/device and each Hub has its own connection.

Deploy shared `cms.js`, `cmsAgentKeys.js`, `cmsAgentConnections.js` and
`cmsOperations.js` together;
there are four connection callables plus the new HTTP endpoint. Make the HTTP
endpoint reachable by MCP clients; credential validation remains inside it.
The shared UI, Functions and MCP need a coordinated Edge pull. No per-Hub copy
of connection logic is necessary. No new security rule or production content
migration is required for activation. Sessions store both ISO `expiresAt` and
native Firestore `expiresAtTimestamp` for the same expiry. Operators can enable
a [Firestore TTL policy](https://firebase.google.com/docs/firestore/ttl) on the
`agent-sessions` collection group using `expiresAtTimestamp`; this implementation
does not enable it. Deletion is asynchronous, so authorization still checks
expiry on every request. Older session records need a Timestamp backfill if
they should be covered by the policy.

Operation audits preserve `agentKeyId` (the session or legacy key ID) and record
`agentConnectionId` directly for connection sessions, alongside the operator's
`runBy` UID. Legacy-key and Hub-callable runs have a null connection ID.
Connection and operator attribution remains available after session cleanup;
historical audit records may lack the connection field.
