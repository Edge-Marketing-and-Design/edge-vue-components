---
name: edge-block-package
description: Build Edge CMS Template v2 block import packages from a Claude Design handoff or a content plan, one page at a time, for any Hub (emd-cms, clearwater-hub, iafsc-hub). Use when asked to create blocks, a block package, an importfiles package, a site setup package, post/article blocks, or to turn a design handoff into CMS blocks. Reads the project's importfiles/PROJECT.md first, scaffolds a package with generator, validator, and preview scripts, and enforces the Hub-is-source-of-truth workflow. Do not use for Hub application UI, Nuxt pages, or renderer code; overrides in emd-cms-front are a separate task this skill only hands off.
---

# Edge block package

Repeatable process for producing Template v2 library blocks that a human uploads into a live Edge CMS Hub. Proven on The Mule (emd-cms, September 2026). The vue-to-block-migrator skill owns the block grammar; this skill owns the packaging workflow around it.

**With the Hub's agent tools** (the CMS MCP with an agent key), building a whole site follows the edge-design-to-site skill: author and validate blocks here (steps 0–6), then create them in the Hub with `block.create` instead of handing files over, and keep going to the next page. Its two checkpoints replace the per-package review in step 8 and the one-page limit below.

## With a Hub checkout (the developer path)

Hub developers work from the Hub repository. Its `.mcp.json` starts the local CMS MCP through `edge/tools/mcp/cms/launch.sh`, which fetches `origin/main` for the Hub and the `emd-cms-front` checkout, fast-forwards a clean `main`, installs the server's dependencies when they change, and otherwise reports how far behind the checkout is. Writes still go through the Hub's agent endpoint (check, run, `baseHash`, drafts only); a stale checkout only makes reads, docs and local checks out of date.

- **Current?** When `cms_guide`, `cms_contract` or `cms_agent_organizations` returns a `checkoutNotice`, the checkout (or `emd-cms-front`) is behind `origin/main`: merge or pull, restart the server, then continue.
- **What exists and the live definition:** `cms_find_block`, `cms_block_base` (the open draft, else the released definition, with its `baseHash`), `cms_find_usage`, `cms_list_pages`; the Firebase MCP (`firestore_get_document`, `firestore_sample_collection`) for anything the tools don't summarize, such as the organization's tag list or a page document.
- **Scripts against the Hub's own code** for bulk reads and checks: the validator, the Template v1 → v2 converter, the revision hash and the template engine. Import paths and an example: `reference/scripting-against-a-hub.md`.
- **Before drafting a change to a block already on pages:** `cms_compare_instances` with the proposed `definition` (or `useDraft: true` for the open draft). It renders every placed instance, draft and published, on every site, before and after with its own values, and lists each difference, instances whose markup copy has drifted, and values in fields the new schema drops. Every difference is either the change you intended or a finding to fix before the draft is saved. Then `cms_preview_url` for API sources and the Hub preview's own source loading, which the comparison doesn't cover.
- **Override blocks:** `cms_override_component` reads the Vue component the public site renders from the local `emd-cms-front` checkout, with a field comparison (`reference/override-blocks.md`).
- **Import check:** `node scripts/cms/validate-import.mjs .` (`validatorPath` in `PROJECT.md`).
- **One CMS server per Hub:** keep the plugin's remote server off in a developer session (plugin README, "Developer setup"), so the local tools are the only CMS tools loaded.

## Without a Hub checkout (the editor path)

Editors with the plugin or the Hub's remote MCP URL: the Hub's CMS tools run on the deployed Hub. Keep the package and its `PROJECT.md` in your own workspace folder, leave `hubPath` and `validatorPath` empty, and use the replacements below. The Hub's checks are the same; only where they run differs. `cms_compare_instances`, `cms_override_component` and the Firebase reads are local only.

| With a checkout | Remote |
| --- | --- |
| Local MCP and Firebase MCP reads of blocks, pages, tags | `cms_find_block`, `cms_block_base`, `cms_list_pages`, `cms_audit_blocks` (`summary.blockTags.list` for the tag list) |
| `node <validatorPath> .` (the Hub import check) | `cms_validate` with each block's definition inline, then the `cms_check_operation` of its `block.create`, which runs the Hub import check |
| `cms_compare_instances` before a draft | `cms_render_block` with an instance's values (`cms_get_page`), one instance at a time, and `cms_preview_url` |
| Theme defaults from `edge/lib/cmsThemeDefaults.mjs` | `theme.create` with only a `name` fills the shared defaults; read them back with `cms_get_theme` |
| Data contracts (`cms_contract`, or by path) | `cms_contract` |

The package scripts (generator, package validator, preview) are optional remotely. They need Node and, for the validator and preview, `npm install @edgedev/template-engine` in the workspace folder. Without them, write each block's JSON directly and validate with `cms_validate`.

## Block vocabulary

The words below mean exactly this, here and in the contracts:

- **Library block**: the document at `organizations/{orgId}/blocks/{blockId}`. It holds the released definition (template, schema with defaults, data sources) that pages copy from.
- **Instance**: a copy of a library block placed in a page's or post's `content`, with its own `values`. Published pages carry the definition inline; the public renderer reads instances from KV and never reads the library.
- **Synced**: a synced block shares one instance's values across a site's pages. It is placed without values; the first instance on a site starts from the schema defaults, later placements copy it, and `site.syncedValues` changes the shared values.
- **Override**: an override block is one the public renderer replaces with a Vue component resolved from the block name. The CMS HTML is the editor preview and the fallback, and the block is the design source of truth for the component.
- **Draft and release**: an edit to an existing library block is a draft revision; library changes reach pages only through a release, which a developer runs in the Hub. Nothing here releases.
- **Site chrome**: the synced navigation and footer blocks every page of a site shares.

## Boundary

- Output is an import package under the project's `importfiles/` folder: block JSON files, a manifest, a README with upload steps, and support scripts. Never Hub application code, never renderer code.
- The Hub is the source of truth. Package files deliver **new** blocks. An existing Hub block is edited from its live document: `cms_block_base`, edit that definition, compare it on every placed instance (`cms_compare_instances` with a checkout), and `block.draft` with its `baseHash`; without the agent tools, pull it through the Firebase MCP, edit that copy, and re-import with Overwrite. Never regenerate an existing block from a local file. A git-based flow once cost the operator about 60 hours; do not reintroduce it.
- Shared renderer changes (Vue override blocks) are a separate task in `emd-cms-front`. This skill writes the handoff note and flags `rendererChanges: true`; it never edits that repository.

## Read first

1. `<importfiles>/PROJECT.md` (remotely, `PROJECT.md` in your workspace folder). It carries the organization, site, and theme ids, the block prefix, the block tag list (`tags`, a mirror of the organization's list in the Hub), the chrome block names, the override folder, and where approved copy lives. If it is missing, gather those facts from the operator and write it before building anything (template: `templates/PROJECT.template.md`).
2. The precedent package for that Hub (PROJECT.md names it). Match its file shape exactly.
3. The design handoff or content plan, in full, before writing a block. Design files are annotations, not authority.

## Workflow

0. **Receive the contracts.** Call `cms_contract` (the CMS MCP) for every kind the package will write: `blocks` always, `themes` when it carries Theme or Head JSON, `posts` for post blocks, `operations` when blocks are created through the agent operations. Read the returned text before writing a block. In the handoff (the package README and the completion summary), list each field the package writes and the contract line it follows (section and field name). Without the MCP (a package-only session in a repository with no Hub), read the file by path from the Hub checkout `PROJECT.md` names (`edge/docs/data-contracts/cms-<kind>/README.md`) and say in the handoff that the contract was read by path, with the Hub commit.
1. **Review before build.** Compare the design with the live site and any existing packages. List what to keep, what to correct, and what is invented. Invented people, quotes, headshots, job openings, statistics, promises, and stock image URLs never persist in a block; they become editable inputs that default to approved copy or stay empty with an intentional fallback.
2. **Establish what exists.** List the Hub's current blocks and the site's pages (with a checkout, the local MCP and Firebase reads, or a script for bulk reads; remotely, `cms_find_block` and `cms_list_pages`). Decide per stable id: overwrite, new, or retire. Record it in the package README.
3. **Scaffold** one package per page with `node <skill>/scripts/scaffold.mjs <package-name> --dir <importfiles/project>`. Four blocks or fewer per package; quality drops beyond that.
4. **Write the blocks** in `generate-package.mjs`: template markup in `String.raw`, a `schema` object with every editable value, `makeBlock` for the document shape (with each block's `design` node: the section's node id and layer name in the design), and the manifest. Follow `reference/template-v2-contract.md` and the migrator skill for grammar.
5. **Validate three ways**: `node generate-package.mjs && node validate-package.mjs && node <validatorPath from PROJECT.md> .` The package validator renders every block through `@edgedev/template-engine` with its defaults and asserts the project's content rules. `validatorPath` should be the Hub's shared import check, `scripts/cms/validate-import.mjs` (relative to `hubPath`): it runs the exact check the Hub import runs, so a package that passes imports without rejections. Remotely, the third check is `cms_validate` on each block's definition (the same validator, run by the Hub); fix every error and warning it reports before `block.create`.
6. **Preview** with `node preview.mjs`, serve the folder, and look at desktop and phone widths. Remotely without the scripts, preview in the Hub instead once the block is on a draft page (`cms_preview_url`, desktop and `viewport: "mobile"`). Fix what you see. Common catches: figures wrapping on phones, three-column grids at 375px, design-board labels baked into renders, duplicate headlines between a section heading and an image.
7. **Write the README**: block table with responsibilities and synced flags, facts baked into defaults, the fields written against their contract lines (step 0), validation commands, files to upload in order with import modes, page assembly order, manual verification. Support files are not upload inputs; say so.
8. **Stop.** Hand the package over and wait for the operator to upload and review before starting the next one. Corrections carry forward.

## Rules the validator should enforce

- `templateVersion: 2`, `content === template`, library `values: {}`, defaults in `schema[field].value`, inputs use `label` (never `title`), `themes: [themeId]`, one or two content tags from the project's list (Block tags, below), `type` includes `Post` only where authors may place the block in posts.
- Links: every link an editor sets (a button, a call to action, a card or menu-style link) is a **Link input**, `{ "type": "text", "picker": "link", "label": "...", "value": "" }`, written as `href="{{ field }}"` (inside loops `href="{{ card.link }}"`, with `"picker": "link"` on the item input). Editors pick a site page in the Hub and the field stores its address with a trailing slash (`/`, `/about/`, `/team/leadership/`); typed site paths are corrected to that form and outside addresses (`https://`, `mailto:`, `tel:`, `#section`) are kept. A plain `text` input written as a whole `href` gets the `schema.link-picker` warning: treat it as a problem to fix. A default value is a site path in that form or empty, never an invented URL. `mailto:{{ email }}` and `tel:{{ phone }}` stay `text` inputs.
- Site data: a Data Source for the site record (logo, social links, contact) uses `path: "sites"` with `canonicalLookup: { key: "{orgId}:{siteId}" }`, never the site's literal id, so the block works on any site (the checker warns `sources.site-id`).
- Public collection sources still need the established KV indexes and metadata; cache receipts do not create them or prove a mutable list is current. The optional frontend-cache producer requires verified collection coverage and projection readiness before its authority can call a collection-backed page current (`edge/docs/engineering/front-cache-publication.md`). Do not enable caching, opt in private mirrors, or change block sources to work around an incomplete authority response.
- The operator's public-receipt backfill replays existing published mirrors only. It does not change block sources, create indexes, publish drafts or establish collection projection readiness; keep those checks separate.
- Automatic cache Worker routing is server infrastructure, not block data. Do not add Worker names, route settings or notification credentials to a block or Site schema; its notification registration does not create collection indexes or change what a Data Source can query.
- Theme names: start brand-new themes from the Hub's shared defaults (`edge/lib/cmsThemeDefaults.mjs`, or remotely `theme.create` with only a `name`, then `cms_get_theme`); retain its baseline. Prefer baseline classes for portability, but custom tokens are allowed if every selected theme declares them (`reference/theme-guidelines.md`). `--standard-theme` is a baseline-only portability audit; deliberate extensions use normal import validation plus `cms_check_operation` with real theme context. No hard-coded colors. Each block sets its base font and text color (`font-sans text-text`); new themes leave `apply` empty because the public renderer ignores it.
- Balanced HTML; at most one scoped inline `<script>` (no `src`, runs immediately, scoped through `document.currentScript`; `reference/template-v2-contract.md`, Behavior) and only for behavior no runtime helper covers; no Vue directives or inline handlers; conditionals as `{{{#if {"cond":"..."} }}}`; every declared data source called with `source("name")` and vice versa; literal utility classes only; no JSON-LD in blocks.
- Rendered defaults contain no unresolved `{{ }}`, no exclamation points, none of the project's banned phrases, and no claim the project has ruled out.
- Every image input has a paired alt input; renders and compositions are called illustrations, never screenshots.
- Images come from the Hub's media. An image default is empty or a Hub URL (`imagedelivery.net`, or the Hub's R2 host passed as `mediaHosts`); never the old site, the handoff's host, a CDN or a stock photo URL, not even as a placeholder. Upload what the package needs with `cms_upload_media` (a public URL, or a local file through its one-time upload link), wait for `status: "ready"`, and use its `url`. An image input that limits its picker with `tags` uses the same tags as the upload. The validator fails on any image URL outside the media hosts in rendered defaults.
- Numbers come from a source the validator can recompute (a shared model, a fixture); hand-typed figures fail.
- Override blocks: name normalizes (camelCase) to an existing Vue file; schema carries every value the Vue component reads; `isOverrideBlock: true`; manifest `rendererChanges: true`. The block is the design source of truth and the override matches it (`reference/override-blocks.md`).
- Design map: every manifest block entry carries `design` (`{ "source": "figma", "file": "<fileKey>", "node": "<nodeId>", "name": "<layer name>" }`, or `{ "source": "handoff", "path": "...", "section": "..." }`), and the block carries the same object as `meta.design`: a library-only field that `block.create` and `block.draft` accept and a release never copies to instances (cms-blocks contract). `PROJECT.md` keeps the file-level reference and the design revision date. The validator warns when an entry has no `design`; a later design change is traced through this map (`reference/block-updates.md`).

## Block tags

- **The list.** Each organization keeps one flat list of block tags in the Hub: `cmsBlockTags` on `organizations/{orgId}`, edited by an organization admin under Blocks → Block Actions → Block Tags. Read it before tagging (with a checkout, the Firebase MCP `firestore_get_document` on the organization; remotely, `cms_audit_blocks` → `summary.blockTags.list`). `PROJECT.md`'s `tags` mirrors it; when they differ the Hub wins, so update `PROJECT.md`. No list in the Hub means tags are unrestricted; use `PROJECT.md`'s set.
- **The rule.** One or two tags for the generic kind of content the block shows (Hero, Content, Cards & Grids, Form, Footer...), plus `Quick Picks` only when the block should appear in the block picker's first view; `Quick Picks` doesn't count toward the two. Never an empty array.
- **What a tag is not.** No feature, collection, theme, site, version or page tags (`clearwater-main`, `Website v2`, `careers`, `webcams`). What the block shows stays in its name, which library search finds.
- **Enforcement.** The package validator refuses tags outside `PROJECT.md`'s list and content tag counts other than one or two. The Hub's import, Block Editor checks and `block.create` report `tags.not-in-list` and `tags.content-count` (warnings now, errors once every block is retagged).
- **Existing blocks.** Tags are block metadata, not part of the definition: `block.draft` ignores `definition.tags` and a release never changes tags. Change an existing block's tags in the Block Editor (or an Overwrite import), which saves them directly with no page changes.

## Package layout

```text
importfiles/<project>/<NN-package-name>/
  generate-package.mjs     templates, schemas, manifest; writes blocks/ and manifest.json when run directly
  validate-package.mjs     package-specific assertions on top of validate-common.mjs
  validate-common.mjs      shared assertions (copied in by scaffold so the package is self-contained)
  preview.mjs              renders blocks into preview/index.html with the project's theme tokens
  README.md                block table, upload order, import modes, page assembly, manual checks
  manifest.json            generated; each block entry's design maps it to the design node it was built from
  blocks/<id>.json         generated, one file per block, descriptive kebab-case ids with the project prefix
  media/                   local image files, uploaded with cms_upload_media; the manifest's media lists each source, tags, fileId and Hub url
  values/                  instance values for existing blocks placed on a page (not uploads)
```

Numbering packages (`00-site-setup`, `01-global-chrome`, `02-home` ...) keeps upload order obvious.

## Interactive collection blocks

For indexed collection filtering, dynamic options and bounded pagination, prefer
the generic collection helpers over filtering scripts or Vue overrides when they
fit. Read `reference/interactive-collections.md` for the complete dataSources
and single-template example. It covers union candidate lookups, final AND query,
public projected fields, fallbackQueryItems, array filters, dynamic distinct
options, explicit bounds, server pagination and the Hub/public preview boundary.
Keep tested migration source settings as supplied. Do not invent tab counts.

## Site chrome, posts, overrides

- Navigation and footer are synced blocks that read the Site record through `siteDoc` (see `reference/chrome-and-helpers.md`). Never replace Site menu links or the Site logo with static content. New pages reuse the existing chrome blocks. Through the agent operations, `page.placeBlock` copies the site's existing synced instance onto a new page; the site's first instance starts from the schema defaults, so put the chrome's content in the defaults, or set it afterwards with `site.syncedValues`.
- Post-enabled pages: listing blocks read `source("posts")` index metadata; detail blocks look up `queryItems.name = {routeLastSegment}` and render the body with `renderBlocks` (see `reference/posts-contract.md`).
- Custom post types (hand-entered items with an index and a detail page; posts contract, Page-defined custom post types): prefer them to a custom collection for content editors maintain by hand. The detail blocks are ordinary blocks whose schema fields become the entry's fields: name each field's entry path with `postField` (else the schema key is the path, so keep keys stable and semantic: `fullName`, `role`, `photo`, `bio`; never an entry's own field names: `name` is the entry's slug and overwrites the value without a problem, and `title`, `blurb`, `tags` and `featuredImage` are the entry's standard fields), mark `editable: false` or `private: true` for fields entries must not set, and supported types are text, textarea, richtext, image, number, boolean, option, array and `postContent`. Leave the canonical `posts` Data Source to the Hub: the Hub binds a marked block (`useForCustomPost`) to the entry when the page is saved. The index block reads `source("posts")` like any post list; fields it shows must fit the type's index metadata (KV's 1 KB envelope), so show title, image, blurb and one or two short fields, and read longer ones through a canonical lookup.
- A marked detail block can declare `articleLayout: { type: "postContent", label: "Post Content" }` in its schema and render it with `{{{#renderBlocks {"field":"articleLayout"} }}}`. This gives each post its own freeform Post blocks within the shared detail layout. When Post Content is the only editable field in the block, its edit button opens the full-screen article block editor directly. Use the shared page row picker for single or split columns and drag blocks between them. Keep the field out of index templates.
  Give each editable detail block a clear display name, and label Boolean fields with the effect of checking them. In the post editor, the named Edit content header stays visible when the detail block renders no content.
- Override blocks and the emd-cms-front handoff: `reference/override-blocks.md`.
- Changing blocks that already exist in the Hub after the design changes: `reference/block-updates.md` (the change classes, their paths through `block.draft` and `page.setValues`, and what each needs verified). The edge-design-to-site skill's "Update blocks from a design change" entry point drives it.

## Do not

- Without the agent tools: build more than one page or four blocks before the operator has reviewed the previous package.
- Rebuild chrome, theme, or head for one page.
- Put a page JSON in a package unless the precedent package for that Hub does; pages are assembled in the Hub.
- Edit `emd-cms-front`, commit, publish, or deploy.
