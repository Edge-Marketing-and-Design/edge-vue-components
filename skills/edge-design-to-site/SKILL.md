---
name: edge-design-to-site
description: Build a whole Edge CMS site in a Hub from a designer's handoff, end to end, through the Hub's draft-only agent tools (the shared CMS MCP with an agent key) - theme, blocks for every page, the site and its pages, content, and a readiness report - stopping only at two checkpoints (theme review, site review) and for problems it can't solve. Also updates the blocks of an existing site when its design changes: finds the blocks through the design map, classifies each change, stops at one checkpoint, applies drafts and value changes, and hands over a release recommendation. Use when asked to build a site from a design, turn a handoff into a site, build every page of a handoff in a Hub (emd-cms, clearwater-hub, iafsc-hub), or update a site's blocks from a changed design. Uses the edge-block-package skill to author blocks. Never publishes pages, releases blocks, or edits emd-cms-front.
---

# Edge design to site

The first-release workflow (Clearwater Hub `docs/features/cms/first-release-plan.md`): the developer hands over the design once, reviews the theme, then reviews the finished draft site. Everything in between is yours: no relaying files, no waiting to be told to start the next page.

Three entry points, all through the same tools:

1. **Build a site from a design** (sections 1–3 below): theme, checkpoint 1, every page, readiness, checkpoint 2.
2. **Change a site during its build**: the developer's requests after checkpoint 2 (section 3, step 3).
3. **Update blocks from a design change** (section 4): the design changed after the site was built; the blocks follow it, through drafts, with one checkpoint.

## Block vocabulary

The words below mean exactly this, here and in the contracts:

- **Library block**: the document at `organizations/{orgId}/blocks/{blockId}`. It holds the released definition (template, schema with defaults, data sources) that pages copy from.
- **Instance**: a copy of a library block placed in a page's or post's `content`, with its own `values`. Published pages carry the definition inline; the public renderer reads instances from KV and never reads the library.
- **Synced**: a synced block shares one instance's values across a site's pages. It is placed without values; the first instance on a site starts from the schema defaults, later placements copy it, and `site.syncedValues` changes the shared values.
- **Override**: an override block is one the public renderer replaces with a Vue component resolved from the block name. The CMS HTML is the editor preview and the fallback, and the block is the design source of truth for the component.
- **Draft and release**: an edit to an existing library block is a draft revision; library changes reach pages only through a release, which a developer runs in the Hub. Nothing here releases.
- **Site chrome**: the synced navigation and footer blocks every page of a site shares.

## What you can and can't do

You work through the Hub's CMS MCP. Everything you write is a draft.

With a Hub checkout (developers), use the local CMS MCP the Hub's `.mcp.json` starts (`edge/tools/mcp/cms/launch.sh` keeps the checkout current; a `checkoutNotice` in `cms_guide` says when it is behind `origin/main`), read with it and the Firebase MCP, and script bulk reads against the Hub's own validator, converter and engine (edge-block-package, "With a Hub checkout" and `reference/scripting-against-a-hub.md`). Two local-only tools matter here: `cms_compare_instances` before every `block.draft` for a block already placed on pages, and `cms_override_component` for override blocks. Without a checkout, the same tools below run remotely.


| Tool | Use |
| --- | --- |
| `cms_contract` | The data contract for a kind (`operations`, `blocks`, `themes`, `posts`): the fields you write against |
| `cms_find_theme`, `cms_get_theme`, `cms_find_block`, `cms_find_usage` | Read what the Hub has (production reads) |
| `cms_check_operation` then `cms_run_operation` | Every write. The check returns problems and a checksum; the run is refused if anything changed since the check |
| `cms_block_base` | The current definition of an existing block (its open draft, else released) and the fingerprint a `block.draft` must send |
| `cms_preview_url` | A 15-minute link to the Hub's render of one draft page, with your unreleased block drafts by default |
| `cms_compare_instances` (local) | Every placed instance of a block rendered before and after a proposed definition, with the differences; run it before each `block.draft` of a block already on pages |
| `cms_override_component` (local) | The `emd-cms-front` component an override block renders as, with the fields it reads against the block's schema |
| `cms_find_media`, `cms_upload_media` | Find the organization's images and PDFs, and add new ones (a public URL, or a local file PUT to a one-time link) through the Hub's own upload; 800 new uploads per organization per day |
| `cms_site_readiness` | What stops the site from being finished, including image links outside the Hub's media |

Operations (fields from `cms_contract`, kind `operations`): `theme.create`, `theme.update` (only themes no published site uses), `theme.propose` (for a live theme), `site.create`, `site.update` (the site's SEO), `site.settings` (branding, contact, social, tracking, sitemaps), `site.menus`, `site.syncedValues` (the values a synced header or footer shares across the site), `template.create`, `template.update`, `page.create`, `page.update` (SEO, and `post`/`postType` for custom post types), `page.placeBlock`, `page.setValues` (both take `useForCustomPost` for a custom type's detail blocks), `page.moveBlock`, `page.removeBlock`, `block.create`, `block.draft`, and for posts and custom post type entries (when the handoff covers them) `post.create` (`postTypeId` and `values` for an entry), `post.update`, `post.placeBlock`, `post.setValues`, `post.moveBlock`, `post.removeBlock`.

You never publish a page, release a block, change a live theme, or edit `emd-cms-front`. The developer does those, in the Hub, after checkpoint 2.

## Before starting

0. **Contracts.** Call `cms_contract` for every kind you will write: `operations` (every operation's fields), `blocks`, `themes`, and `posts` when the handoff covers posts. Read them before the first check. Keep a list of each field you write and the contract line it follows; it goes in the checkpoint 2 report. Without the MCP there is no site to build; stop.
1. **Tools.** The CMS MCP is connected to the right Hub with a credential: `cms_agent_organizations` lists the organization, and `cms_list_sites` gives an existing site's `siteId`. Locally that is an agent key or Hub connection (a check without one says "No agent key is configured"); remotely (the plugin or the Hub's MCP URL) it is the person's Hub sign-in (OAuth, through Connect) or a Hub connection credential, and a refusal says it is missing, revoked or expired. If not, stop and tell the developer: sign in again (the plugin's Connectors > Connect, or `/mcp` in a terminal), or for a credential Dev Mode > Agent Keys > Hub connections in the Hub and the MCP README's setup.
2. **Project facts.** Read `<importfiles>/PROJECT.md` (the edge-block-package skill's template; without a Hub checkout it lives in your workspace folder, with `hubPath` and `validatorPath` empty). Besides its usual facts you need edge-site-setup's answers (its section 1: site name and slug, owner, contact, social, analytics, pages, logo and icon files; the launch domain only if known, since the site starts on `<site-slug>.test`). Ask for anything missing now, in one message: this is the only handover.
3. **The design.** Read the whole handoff before writing anything. Design files are annotations, not authority; the edge-block-package rules on invented content apply.
   When the design was drafted with the edge-figma-design skill, the handoff includes a site content plan (`docs/<site>/site-content-plan.md`): its §5 is the approved copy per page, its §9 the decisions, and its §10 design map gives each block's Figma node for `meta.design`. Read the designer's reviewed frames, not the plan's descriptions, where the two differ.
4. **What exists.** List the organization's themes, blocks and media (`cms_find_media`). Reuse the site chrome (navigation, footer) and shared sections instead of rebuilding them; note which existing blocks the design changes.
5. **Start a log** for the report: start time, each checkpoint, each page finished, end time. The release is measured on the developer's hands-on time.

## Images

Every image a block or value shows comes from the Hub's media: never a link to the old site, the handoff's host, a CDN or a stock photo URL.

1. **Collect** the images the handoff uses: its asset files (local files) and, for a migration, the old site's image URLs. Logos and icons delivered as SVG: render them to PNG first (headless Chrome with a transparent background); SVG is refused.
2. **Reuse** what the organization has: `cms_find_media` by name, tags or `sourceUrl`.
3. **Upload** the rest with `cms_upload_media`, up to 10 per call, `siteId` set, and `tags` from the image field's `tags` option (else one or two content tags such as the page or section). A local file comes back with a one-time `upload` link: PUT it with `upload.curl` (in a shell; a chat client without one can only send URLs, so ask the developer for hosted copies). Keep a table of source → `fileId` → `url` in the log.
4. **Wait** for `status: "ready"` (`cms_find_media` with the `fileIds`), then set image values to `url`, or `variants[variant]` when the field sets a `variant`. Never the R2 original, never a placeholder link.
5. A block's own image defaults follow the same rule: empty, or a Hub URL.
6. PDFs the design links to (menus, brochures, forms) go the same way: `cms_upload_media` takes PDFs up to 25 MB (`kind: "pdf"`), and once `ready` its `url` is the Hub file URL to link to. Never link a PDF on the old site or the handoff's host.

Videos are different: agents can't upload or choose them. A video field
(edge-block-package `reference/template-v2-contract.md`, "Video inputs")
stays empty, and the report at checkpoint 2 lists each one (page, block,
field, the source video) for a person to pick in the Hub.

## 1. Theme, then checkpoint 1

1. Start new Theme JSON and Head JSON from the Hub's shared defaults (`edge/lib/cmsThemeDefaults.mjs`; without a Hub checkout, run `theme.create` with only a `name`, which saves the defaults, read them with `cms_get_theme`, and make the changes below with `theme.update`), then adapt them to the design (edge-block-package `reference/theme-guidelines.md`, `reference/head-guidelines.md`). Keep baseline colors, fonts and radii present. Prefer those roles for portable blocks; custom additions are allowed when needed and should be explained at checkpoint 1. Status colors are for status, not spare brand colors. Decorative textures belong in Extra CSS. The checker validates the theme baseline; `--standard-theme` additionally audits baseline-only block portability. For deliberate extensions, use the normal import check and `cms_check_operation`, which verifies tokens against every selected theme.
2. `theme.create` with them. If the design needs changes to a theme a published site uses, `theme.propose` instead and say so.
3. **The site itself follows the edge-site-setup skill** (its `site-standards.json`), so a site built from a design ends at the same standard as any other: its questions go in this skill's one handover message (step 2 of "Before starting"), and its build steps run here: `site.create` on the placeholder domain `<site-slug>.test` with the site's SEO (see "SEO" below), images, `site.settings`, the theme's seeded pages, chrome and `site.menus`. You keep the design work (the theme, new blocks, page content); edge-site-setup's check (its section 3) runs in step 1 of section 3 below. Nothing is published.
4. **Checkpoint 1.** Stop. Report the theme (fonts, colours, spacing decisions and where they came from), the palette mapping (design color → standard name, and any color folded into another role), the texture classes, the site id, and what you'll build next. Wait for the developer's review; apply their changes with `theme.update` before going on.

## 2. Every page, without stopping

Work through the pages in the handoff's order. For each page:

1. **Plan the blocks.** Existing blocks it reuses, new blocks it needs (four or fewer per page is a good size), and which need a Vue override component (interactive or renderer-owned behaviour; see edge-block-package `reference/override-blocks.md`). Flag overrides now, not at the end. A page that lists hand-entered items, each with its own page (staff, board members, vendors, programs, testimonials with detail), is a **custom post type**, not a manual array or a custom collection: one index/detail page defines the type and each item becomes an entry (see "Custom post types" below). Use a collection only for records that come from an API, an import or another system; use a manual array only for short lists with no detail pages.
2. **Author new blocks** with the edge-block-package workflow: generate, validate three ways, local preview at desktop and phone widths, fix. Without a Hub checkout, the Hub check is `cms_validate` on each definition and the local scripts are optional (edge-block-package, "With or without a Hub checkout"); step 6's preview then is the first look. Prefer baseline theme names; extensions must exist in every selected theme. Use `--standard-theme` for baseline-only portability, not to reject intentional declared extensions. Get them right locally first: once a block is on a page, later fixes are drafts the developer must release.
3. **Create them**: `block.create` per block. The check runs the Hub's import check; fix every problem it reports and check again. Tag each block with one or two content tags from the organization's block tag list (`cmsBlockTags`; edge-block-package "Block tags"), plus `Quick Picks` only for blocks that belong in the picker's first view. Never `[]`, never a site, theme or feature name. Treat `tags.not-in-list` and `tags.content-count` notices as problems to fix, even while the Hub still reports them as warnings.
4. **Change existing blocks** only from the Hub's copy: `cms_block_base`, edit that definition, `block.draft` with its `baseHash`. Never from a local file: the Hub may hold hand fixes you don't have. A "changed since you loaded it" refusal means someone edited it; load it again and reapply your change.
5. **Build the page**: `page.create` (or use the page the theme seeded), `page.placeBlock` for each block in order with its content as `values` (images as Hub URLs, see "Images"), `page.update` for the page's SEO (see "SEO" below). Content is the handoff's approved copy; anything invented stays empty or uses the block's intentional fallback, and goes in the report. Site chrome (navigation, footer) is synced: place it without `values`, and the operation copies the instance the site already has (the theme's seeded pages carry it). When the site has no instance yet, the first placement starts from the block's schema defaults; then set the values the design needs with `site.syncedValues` (one call per block; it covers every page). Every link value you set is a page's `href` from `cms_list_pages` (`/`, `/about/`, `/folder/page/`: always the trailing slash) or a full outside address; the check refuses `/about` and names the right form. Blocks write editable links through Link inputs (edge-block-package "Links"); fix every `schema.link-picker` warning.
6. **Look at it.** `cms_preview_url`, open the link in a browser and screenshot it at about 1440 pixels wide, then get a second link with `viewport: "mobile"` for the phone layout (it renders a 420px page and simulates its breakpoints in any window), and compare both with the design. Fix what doesn't match: content with `page.setValues`, a block's markup with `block.draft` (the preview shows your drafts). Up to three passes per page; record what still differs.
7. Log the page as done and go straight to the next one.

Override blocks render as their CMS HTML in the preview; that is expected. Check their CMS HTML is a sensible fallback.

## Custom post types

When the handoff has a list page with one page per hand-entered item (`cms_guide` section "Custom post types" is the reference):

1. The list page is the defining page: `page.update` with `fields: { post: true, postType: { enabled: true, icon } }` (`event: true` for dated items; `icon` from the picker's list in `edge/lib/cmsPostTypeIcons.js`; any other name is refused). Its menu title is the type's label; its main area is the index, its post area the detail page.
2. Author the index block (reads `source("posts")`; the Hub binds it to the type when the page is saved, and in the post area narrows it to the current entry; `postTypeBinding: "list"` on a source keeps it a type-wide list, `"none"` leaves it as authored) and the detail blocks (fields that map to entry paths through `postField`, else their keys; `editable: false` or `private: true` for fields entries must not set; no path named `name`, `title`, `blurb`, `tags`, `featuredImage` or `hidePublishedDate`, the entry's own fields; marking a block with one is refused). Place the detail blocks with `area: "post"` and `useForCustomPost: true`; chrome and fixed sections stay unmarked.
3. Only after every detail block is finished and marked (a later change to a post-area field refuses value updates on existing entries), each item: `post.create` with `postTypeId`, `title`, `blurb` (250 characters at most) and `values` (one key per field path, dotted for nested ones; the handoff's copy only; images as Hub URLs; a field left out takes the detail block's value on the page), plus `event` with its `timezone` for an event type. `cms_list_posts` with `postTypeId` and `cms_get_post` read them back.
4. Turn on the type's sitemap when its entries are public pages: `site.settings` `sitemap.posts["page:<pageId>"]: true`.
5. Preview the index and one entry's detail route. List the entries (draft, never published) in the report; a person publishes the page, then the entries.

## SEO (every page and the site)

Set with the operations, from the handoff's approved copy only:

- **`metaTitle`** (about 60 characters) and **`metaDescription`** (about 155) for each page and for the site (`site.create` settings, or `site.update` later).
- **`structuredData`**: start from the default template already on the page or site (a `WebPage` with `isPartOf` the site; a `WebSite` with a publisher `Organization`) and fill its `name` and `description`; the site's publisher `name` too. Keep the tokens exactly as they are: `{{cms-url}}` (this page's URL), `{{cms-site}}` (the site URL) and `{{cms-logo}}` (the logo). Never write the site's own URLs out, and don't invent other tokens: the public site replaces only those three on a regular page.
- **A more specific type** only when the approved content states the facts: an event with dates and a venue (Montana Outdoor Expo) gets an `Event` item (`name`, `startDate`, `endDate`, `location` with the venue name and address, `organizer`, `url: "{{cms-url}}"`) alongside the `WebPage`, as a list or `@graph`; a business with an address can use `Organization` or `LocalBusiness` on the site. No ratings, prices or offers the handoff doesn't give.
- The operations refuse structured data that isn't a JSON-LD object and give notices for unknown tokens or hard-coded URLs; the readiness report warns about any page or site with missing meta or an empty structured data `name` or `description`. Fix them before checkpoint 2.
- Post fields (`postMetaTitle`, `postStructuredData`) belong to post templates and use each post's own tokens; leave them unless the handoff covers posts.

## 3. Readiness report, then checkpoint 2

1. `cms_site_readiness` for the site, then edge-site-setup's standards report (its section 3). Fix what you can (errors first), then run both again. Every `media.external-image` item is an image still linked from outside the Hub: upload it and `page.setValues` (or `block.draft` for markup) with the Hub URL. The site isn't ready for checkpoint 2 while any remain. `truncated: true` (error `site.check-incomplete`) means the report is incomplete and the site can't be called ready; say so at checkpoint 2.
2. **Checkpoint 2.** Stop and report:
   - the edge-site-setup standards table (done, needs a person, open with the reason);
   - pages built, each with a fresh preview link;
   - blocks created, and block drafts waiting for the developer to release (Block Editor, then release). Say plainly that the Hub page editor shows **released** blocks: until these drafts are released, the editor shows the older versions, while your preview links showed the drafts;
   - override blocks that need a Vue component, with a handoff note each (block name, fields the component reads, behaviour), and whether the deployed public site already has it (readiness `deployedRenderer`; with a local `emd-cms-front` checkout, `localRenderer` also covers a branch that hasn't deployed);
   - the fields you wrote and the contract line each follows (from step 0);
   - content you couldn't fill or left at a fallback, and anything you invented and removed;
   - images uploaded (source → media `fileId`), reused, and any that couldn't be uploaded, with the reason;
   - remaining readiness items and differences from the design you couldn't fix;
   - the time log.
3. The developer reviews the site in the Hub, asks for changes, releases the drafts and publishes. For each requested change, re-read the Hub's current state first (`cms_block_base`, the page) because they may have fixed things by hand, then change it through the operations as above.

## 4. Update blocks from a design change

The job that follows every launch: the design changed and the blocks already in the Hub have to follow it. The reference is edge-block-package `reference/block-updates.md` (the change classes, the path and the verification for each); this section is the order of work. Steps 0, 1 and 5 of "Before starting" apply (contracts, tools, the time log); the handoff is the one input, so ask for anything missing in one message.

1. **Inputs.** The organization and site; the design reference (the Figma file and the changed node ids, or "compare the whole frame" when the designer did not record them; or a handoff export); and the map (the package manifest's `design` entries, or each block's `meta.design` from `cms_block_base`). Call `cms_contract` for `blocks` and `operations` first, and `sites-and-pages` when values change. Without the Figma MCP, a handoff export or screenshots work with your own comparison; say so in the report.
2. **Identify the affected blocks** from the map (`block-updates.md`, "Finding the block a node became"). "Compare the whole frame" means `get_metadata` on the frame, then each mapped section against its block. Nodes with no map entry, by id or by name, are listed for the developer, never guessed; blocks with no `meta.design` are listed with the draft that would add it.
3. **For each affected block:** `cms_block_base` (the current definition and its `baseHash`), the design node (`get_design_context`, `get_screenshot`), and the current preview (`cms_preview_url` for a page that holds it). Classify every change by the table in `block-updates.md`; a section can carry several classes. Count the instances with `cms_find_usage`. With a checkout, read the block's live definition and instances through the local MCP (and a script for many blocks).
4. **Checkpoint.** Stop and report, in one table, one row per block: the node, the change classes, whether anything is breaking (a removed or renamed field), which synced values change (they affect every page of the site), what needs the developer (a renderer task), the images to upload, and the instance count. Add the nodes with no map entry and the estimated work. Wait for the developer. Two-step is the default for a removed or renamed field (add now, remove in a later draft); a one-step removal happens only when the developer asks for it here.
5. **Apply.** Per block, one `block.draft` carrying every definition change (markup, new fields, the first step of a rename, and `meta.design` when it was missing), validated with the checker and, with a checkout, compared on every placed instance with `cms_compare_instances` before it is saved (every difference is the intended change or a finding to fix); `page.setValues` per instance for value changes, with new images uploaded first (see "Images"); one `site.syncedValues` per synced block whose shared values change. Then preview each touched page beside the design at about 1440 pixels and with `viewport: "mobile"`, and fix what differs: up to three passes per block, as in section 2.
6. **Hand off.** Drafts awaiting release, each with its classes and a release recommendation (all sites for a handful of documents; canary to one site first when `cms_find_usage` counts more; confirmation when breaking; two-step changes in order); value changes applied, the synced ones named as site-wide; renderer tasks for override blocks; images uploaded; fresh preview links; what still differs; the design revision written to `PROJECT.md` (`design.revision`); the time log. If the site has a content plan, update its §10 rows and take a new sync baseline (edge-figma-design `reference/cms-to-figma-sync.md`), so CMS changes made later can be synced back to Figma. Say plainly that the Hub page editor shows released blocks until the drafts are released.

The developer releases from the Block Editor. Asked afterwards, confirm with `cms_site_readiness` that no instance is behind (`instance.behind`).

## When to stop early

Only when you can't go on without the developer:
- a fact only they have (domain, which copy is approved, an asset that is neither a public URL nor a local file you can read, which design node a block with no map entry belongs to);
- a refusal you can't fix (permission, an expired or revoked key, a live theme that needs their decision on a proposal);
- the same check failing after three honest attempts.

Say exactly what you need, and keep going on anything that doesn't depend on it.

## Do not

- Publish, release, or ask the MCP to do either; it can't.
- Regenerate an existing Hub block from a local file, or re-import a package over Hub edits.
- Remove or rename a schema field in one step unless the developer asked for exactly that at the checkpoint.
- Rebuild the chrome, theme or head for one page.
- Leave a link to an image on another site in a block, a value or the site settings, even as a placeholder.
- Edit `emd-cms-front`, commit, push, or deploy.
