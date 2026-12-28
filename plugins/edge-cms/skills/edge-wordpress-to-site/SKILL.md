---
name: edge-wordpress-to-site
description: Rebuild any existing website as a draft Edge CMS site in a Hub, as close to the original as the CMS allows, converting everything automatically: WordPress built with Elementor, Divi 4 or 5, the block editor, a classic theme or any builder (through the Edge CMS Export plugin's read-only import code), or any other site (by crawling its public pages). Snapshots the site, converts every page, post, template and element, then builds the theme, chrome, a block library from repeated sections, pages, posts, custom post types (products, events, courses, team), menus, forms and SEO through the Hub's draft-only tools, compares screenshots and reports with redirects. Use when asked to copy, duplicate, migrate, import, clone or rebuild a website, WordPress, Elementor or Divi site into a Hub (emd-cms, clearwater-hub, iafsc-hub), or to re-sync one before launch. Never writes to the old site, publishes, releases blocks, sets domains or edits emd-cms-front.
---

# Edge website to site

Any site we're given gets rebuilt; nothing is refused and nothing is left
for a person to convert. A WordPress site installs the Edge CMS Export
plugin and gives you an import code; any other site (or a WordPress site
that can't take the plugin) is crawled from its public pages. Either way you
end with the same snapshot, convert all of it, and build the draft site in
the Hub without stopping except for the one handover at the start, the theme
review and the final review. The old site is never changed; nothing in the
Hub is published.

## How everything converts

Every page, post, entry and template is converted into one layout format
(`reference/export-format.md`) by the converter its data calls for:

| Source | Converter |
| --- | --- |
| Elementor (sections, containers, Pro, Elementor 4 atomic) | `scripts/elementor.mjs` from the layout JSON |
| Divi 4 | `scripts/divi.mjs` from the shortcodes |
| Divi 5 | `scripts/divi.mjs` from the blocks, flattened to Divi 4's names |
| Block editor, block themes, synced patterns | `scripts/blocks.mjs` from the blocks |
| Classic content, WPBakery, Beaver, Oxygen, Bricks, Avada, any other builder, crawled pages | `scripts/html.mjs` from the rendered HTML |

Then `scripts/fallback.mjs` converts every element those had no dedicated
mapping for (an add-on widget, a third-party module or block, custom HTML, a
shortcode): first from its rendered HTML (found by its Elementor id, Divi
module class or block markup), else from its stored settings (the text,
headings, links and images in them). Scripts in custom HTML become embeds.
The analysis lists what went through a fallback so you compare those
elements closely in step 15, where you fix any difference yourself. Nothing
is handed to a person to convert.

Features beyond pages and posts each have a plan (`FEATURE_PLANS` in
`scripts/analyze.mjs`): products become a catalog custom post type, events an
event custom post type, courses and lessons custom post types, members-only
content drafts marked for access settings, other languages a listed second
pass, comments a count in the report, popups a section or CTA block.

## Block vocabulary

The words below mean exactly this, here and in the contracts:

- **Library block**: the document at `organizations/{orgId}/blocks/{blockId}`. It holds the released definition (template, schema with defaults, data sources) that pages copy from.
- **Instance**: a copy of a library block placed in a page's or post's `content`, with its own `values`. Published pages carry the definition inline; the public renderer reads instances from KV and never reads the library.
- **Synced**: a synced block shares one instance's values across a site's pages. It is placed without values; the first instance on a site starts from the schema defaults, later placements copy it, and `site.syncedValues` changes the shared values.
- **Override**: an override block is one the public renderer replaces with a Vue component resolved from the block name. The CMS HTML is the editor preview and the fallback, and the block is the design source of truth for the component.
- **Draft and release**: an edit to an existing library block is a draft revision; library changes reach pages only through a release, which a developer runs in the Hub. Nothing here releases.
- **Site chrome**: the synced navigation and footer blocks every page of a site shares.

## Rules

- **The import code is a credential.** Never ask for it in chat, never print
  it, never put it in a file inside a repository. It lives in
  `~/.config/edge-wp-import/<site-slug>` (owner-only). The scripts read it
  from there.
- **Read-only on the old site, drafts in the Hub.** You never publish,
  release, set a domain, or change a live theme (edge-design-to-site, "What
  you can and can't do").
- **Convert everything.** Every element of every page ends up in a block
  with its content. When a converter's output is wrong, fix it (values,
  block markup) until the page matches its screenshot; don't leave it for
  the person.
- **The old site is the approved copy.** Its text, images and links are the
  content; don't rewrite, shorten or "improve" them. Fix only what is plainly
  broken (an empty heading, a link to a page that no longer exists) and list
  each fix in the report.
- **Images come from the Hub's media.** Every image is uploaded with
  `cms_upload_media` and placed as its Hub URL; nothing links to the old
  site (edge-design-to-site, "Images").
- **Blocks are sections, not pages.** One library block per repeated
  section design, filled with each page's values. `page.placeBlock` adds
  full-width rows, so a section with columns is one block whose template
  lays out the columns.
- **Record everything in the ledger** (`scripts/ledger.mjs`) as you go, so a
  stopped run resumes and a re-sync updates instead of duplicating.
- **Run independent work side by side.** Posts, custom post type entries
  and pages don't depend on each other once the pages exist: don't queue
  posts behind a long page fill. Report progress per stage, and treat a
  stage that stops as a failure to fix, not to wait out.
- **Verify writes; never retry blindly.** On a large site a write can take
  longer than the call (a client timeout or an HTTP 500) and still land. A
  `409` (changed since it was checked) means nothing was written: check and
  run again. Any other failure: read the page back (`cms_get_page`, its
  `areas`) and record the instance if it landed, before trying again;
  otherwise a retry places a duplicate. Give the MCP client a long request
  timeout (several minutes) for writes, and start each page's fill from the
  instances the Hub really has, not from the ledger alone.
- **Crawl only sites the person controls or may copy.**

## Files

Everything for one import lives in the Hub checkout's `importfiles/<site>/`
(or your workspace folder without a checkout):

| Path | What |
| --- | --- |
| `wordpress/` | The snapshot: `site.json`, `compat.json`, `templates.json`, `media.json`, `items/<type>.json`, `snapshot.json`, `pages/` (full public pages) |
| `wordpress/analysis/` | `plan.md`, `scope.json`, `patterns.json`, `media.json`, `urls.json`, `tokens.json`, `layouts/<doc>.json`; from the live pages `behavior-<slug>.json`, `layout-<slug>-original.json`, `layout-<slug>-rebuilt.json`, `compare-<slug>.md` |
| `wordpress/screenshots/` | The original pages at desktop and phone width, then the Hub previews beside them |
| `ledger.json` | Old id or URL → Hub id, for media, blocks, pages, posts, types and terms |
| `PROJECT.md`, block packages | edge-block-package's files for the blocks you author |
| `import-report.md`, `redirects.csv` | The hand-over |

Formats: `reference/export-format.md`. Conversion to blocks:
`reference/conversion-mapping.md`. Measuring the live pages:
`reference/animation-recorder.js`, `reference/behavior-probe.js`,
`reference/layout-probe.js`, `reference/style-probe.js`; comparing:
`scripts/compare-layout.mjs`.

## 0. Contracts and tools

1. `cms_contract` for `operations`, `blocks`, `themes`, `posts` and
   `sites-and-pages`. Build every operation from those fields.
2. `cms_agent_organizations` lists the organization; the Hub connection works
   (edge-design-to-site, "Before starting", step 1).
3. The `chrome-devtools` MCP for screenshots and the style probe.

## 1. Access

**A WordPress site where the plugin can be installed** (best: it exports the
real layouts, templates, global styles, custom fields and products). If
`~/.config/edge-wp-import/<site-slug>` doesn't exist, send the person these
steps and wait:

1. Install the **Edge CMS Export** plugin (`edge-wp-export.zip` from the
   `edge-wp-export` repository) on the site: Plugins > Add New > Upload
   Plugin, then Activate. Administrator access is needed.
2. Tools > Edge CMS Export > Generate code (7 days is enough for most
   imports), click **Copy**.
3. Run, then click "I've stored it" in WordPress:

   ```bash
   mkdir -p ~/.config/edge-wp-import && pbpaste > ~/.config/edge-wp-import/<site-slug> && chmod 600 ~/.config/edge-wp-import/<site-slug>
   ```

Check it without printing it: `grep -c '^edgewp1\.' <file>` prints `1`.

**Any other site**, or WordPress without admin access: crawl it (step 2). Say
in the step 3 message that the plugin would carry more over on a WordPress
site (templates, custom fields, products, unpublished structure).

**A site whose source code you have** (a Nuxt, Vue, React or static front
end in a local folder): read its pages, components and data files first;
they are the exact copy, layout, links and behavior, so author blocks and
values from them (a copy file such as `approved-copy.json` fills values
directly) and use the live site only to measure and compare.

**A site already in a Hub** (a separate front end that reads its posts from
the CMS, an old test site with real posts): rebuild inside that site rather
than a new one, so posts keep their ids, publish dates and addresses. Never
run a post operation; replace the pages' blocks in draft, reuse pages whose
slugs match, create the rest, and move pages that won't survive to Not In
Menu for the person to delete (you never delete). Keep every block the posts
use. Before changing anything shared, find what the existing front end reads
from the CMS (a theme by name, KV keys, the posts' blocks): the agent tools
can't switch a site's theme, and a theme a published site uses changes only
through `theme.propose`, which a person applies. Propose add-only changes
(new color and font names, CSS appended after the old) so nothing the live
front end uses changes, and say which proposal they need to apply before
the preview looks right.

## 2. Snapshot and plan

With the plugin:

```bash
node <skill>/scripts/snapshot.mjs --code-file ~/.config/edge-wp-import/<site-slug> --out importfiles/<site>/wordpress
node <skill>/scripts/pages.mjs --snapshot importfiles/<site>/wordpress
node <skill>/scripts/analyze.mjs --snapshot importfiles/<site>/wordpress
```

Without it:

```bash
node <skill>/scripts/crawl.mjs --url https://<site> --out importfiles/<site>/wordpress
node <skill>/scripts/analyze.mjs --snapshot importfiles/<site>/wordpress
```

`pages.mjs` saves every page's full public HTML: the header and footer come
from it when there is no Theme Builder or block-theme template, and pages
without layout data convert from it. A site that blocks it (a coming-soon
page, basic auth): ask the person for access in the step 3 message; the
snapshot alone still converts.

Read `analysis/plan.md` in full, then `scope.json`, `patterns.json` and the
layouts of the front page and one inner page. A 401 means the code is
wrong, expired or revoked: ask for a new one (step 1).

## 3. The one handover

Send the person a single message, then wait:

- **What you found and how it will come over**: `plan.md` "How it
  converts": the converters, the features with their plans, the elements
  that convert through fallbacks, the custom post types and ACF fields with
  how each is stored. This is information, not a question; nothing waits on
  it.
- **Site setup answers** (edge-site-setup section 1), filled in from the
  snapshot and marked "from the site": site name, logo and icon, contact
  email and phone (footer, contact page, form recipients), social links,
  pages, which post kinds get sitemaps. Ask only for what the snapshot
  doesn't have: the organization, the site slug, and anything missing.
- **Choices only the person can make**, asked once with your default:
  multilingual sites (which language is this site; default the site's
  default language), stores (catalog only, the default).

Everything after this runs without stopping until the theme review.

## 4. Screenshots, styles and behavior of the original

For every page in `analysis/urls.json` (and two posts and one entry of each
custom type), with the chrome-devtools tools: open the live URL and save a
full-page screenshot at 1440 px and at 390 px to
`wordpress/screenshots/<slug>-desktop.png` and `-mobile.png`. Note cookie
banners and popups; don't dismiss anything that changes the page.

On the front page and one inner page, run `reference/style-probe.js` with
`evaluate_script` and save the result to `wordpress/analysis/styles.json`:
the fonts, sizes, colors, button and link styles and content width the site
really renders. It decides the theme where `tokens.json` is thin (crawled
sites, classic themes) and checks it everywhere else.

Screenshots don't give sizes. On every page, run `reference/layout-probe.js`
(`evaluate_script` with `filePath`) at 1552 px, the width the Hub preview
renders desktop at, and at 390 px, and save
`wordpress/analysis/layout-<slug>-original[-mobile].json`: every image's
rendered size and alignment, every text's font, size, weight, case, color
and alignment, and every section band's height and background. Author blocks
from these numbers and from each widget's `style.design` in the layouts (the
builder's own font sizes, colors, icon/image widths, margins and custom CSS),
never from a guess at the screenshot. A text's `font` is the font that
actually renders; when it differs from `declaredFont`, the site's web font
fails to load on the live site (a dead font URL) and visitors see the
fallback. Match what visitors see, and say in the report which font the
original meant to use, so the person can switch the theme to it.

Screenshots show how a page looks, not how it behaves. On every page, load
the page with `reference/animation-recorder.js` as `navigate_page`'s
`initScript` (so the first screen's animations are recorded too), then run
`reference/behavior-probe.js` (it scrolls, so run it before the screenshot
or reload after) and save `wordpress/analysis/behavior-<slug>.json`:
`animations` lists every animation that actually ran (the builder's own
settings and its built-in effects, such as Divi's slide captions fading up
and blurb icons dropping in) with the element, image or text it ran on and
the matching `sr` classes; whether
the header sticks and shrinks on scroll (and the logo), the bars pinned at
the top (`pinnedLayers`: top bar and main header, with heights and
backgrounds; all of them go in the one pinned `cms-nav-main`), every slider with its
slide count, arrows, dots, autoplay, interval and fade, colored overlays
over images and slides, and elements with hover/click behavior (jQuery
handlers, with their code) or `:hover` rules that show, hide or swap content.
Hover over and click what it lists, and screenshot the changed states too.
The layouts carry the builder's own behavior settings as well (`behavior` on
sliders and sections, `site.json` header options; `plan.md` "Behavior").

## 5. Media

From `analysis/media.json` (images in use only; the rest of the library stays
behind):

1. `cms_find_media` with `sourceUrl` first: an image already uploaded is
   reused.
2. `cms_upload_media`, up to 10 `sources` per call as `{ url }` (the original
   URL), `siteId` set, `tags` from the image field's `tags` option or one or
   two content tags (the page or section); `waitSeconds` is at most 60.
   JPEG, PNG, GIF, WebP and PDF are accepted (800 new uploads per
   organization per day). Upload each PDF the pages link to the same way and
   point the link at its Hub `url`; other downloads (Word, Excel, ZIP) stay
   where they are, and the report lists each one, since they break when the
   old host goes away. SVG: render to PNG first
   (headless Chrome, transparent background) and upload as a local file. A
   site that blocks the Hub's fetch, or a private one: download the
   originals and upload them as local files. Background images in CSS
   (rarely in the snapshot) come from the screenshots' page: read their URLs
   with `evaluate_script` and add them.
3. Wait for `ready`, then record `{ wpId, fileId, url }` under the original
   URL in `ledger.media`. `mediaMap()` also maps resized copies to the same
   Hub image.
4. Keep the alt text from `media.json`. An image with none gets a short,
   factual alt text from its context, listed in the report.

## 6. Theme, then checkpoint 1

Start from the Hub's shared theme defaults (edge-design-to-site section 1) and
map `analysis/tokens.json` (its `sources` say where each value came from:
the Elementor kit, Divi's theme options and global colors, theme.json, the
customizer) checked against `analysis/styles.json`:

- Colors → the baseline roles: the brand/accent color (`primary` in an
  Elementor kit, `accent` in Divi, the theme.json primary) → `primary`; the
  second brand color → `secondary`; body text → `text` (and `heading`
  unless headings use another color); a highlight → `accent`; set each
  `on*` color for readable text on it. Section backgrounds map to `canvas`,
  `surface` and `surfaceAlt`, link colors to `link`/`linkHover`. Other
  named colors (kit custom colors, Divi `gcid-*` global colors, palette
  entries) become extra named colors when the layouts use them (`colorToken`
  in the layouts says which); repeated colors from the style probe too;
  one-offs map to the nearest role. `success`, `warning` and `danger` stay
  status colors.
- Fonts → `display` (headings), `sans` (body) and `accent` (a third font,
  when there is one), loaded as Google Fonts in Head JSON. Radii → `card`,
  `panel`, `button` from the probe's button and the boxes in the
  screenshots.
- Content width → the content width; breakpoints map to Tailwind's (phone
  ≤767 is below `md`, tablet ≤1024 below `lg`).
- Fonts load only from Google Fonts, Typekit, Edge's file host or `data:`
  URLs (the renderer's content security policy). A font that isn't on
  Google Fonts (a custom upload in Elementor or the theme; the style probe
  shows its `@font-face` source) is embedded in the theme's extra CSS as
  `@font-face` with `data:` URLs of its woff2 files. Icon fonts (Font
  Awesome, ElementsKit icons) don't load: icons become inline SVG (Font
  Awesome Free's SVGs, by class name).

`theme.create`, then **checkpoint 1**: report the mapping (source → theme
name), the fonts and what you folded together, with a preview of a page
using the theme's default blocks. Apply the person's changes before going
on.

## 7. Site, settings and chrome

Follow edge-site-setup section 2 with the step 3 answers: `site.create` on
`<site-slug>.test`, `site.settings` (logo and icon from the ledger, contact,
social, menu position), sitemaps. Then the chrome, from `plan.md` "Site
chrome": Elementor or Divi Theme Builder header and footer, a block theme's
template parts, or the header and footer of the rendered front page
(`source: page-html`). Author them with edge-block-package
(`reference/chrome-and-helpers.md` for the nav helper classes). The menu
comes from `site.menus`, so the nav block reads the site's menu rather than
hard-coding links.

## 8. The behavior pass

Before authoring blocks, list every behavior from `plan.md` "Behavior" and
the behavior probes, and decide how each one is built. Read the renderer
guide's "Client helper contracts" (`cms_contract` kind `renderer`) and
edge-block-package `reference/chrome-and-helpers.md` first; use them exactly.

| Behavior on the original | Build it with |
| --- | --- |
| Header fixed or sticky on scroll; shrinks; logo shrinks | Nav root `cms-nav-sticky`; one `cms-nav-main fixed inset-x-0 top-0 z-40` holding every bar that stays on screen (top bar included) with the header's measured background; an in-flow spacer of the full top height; `data-cms-nav-top-row-class` / `data-cms-nav-scrolled-row-class` with the measured heights on a `cms-nav-layout` that has no height classes of its own (edge-block-package `chrome-and-helpers.md`) |
| Header hides scrolling down | `cms-nav-hide-on-down` |
| Any slider, carousel or rotating testimonials | The carousel helper's full structure (`data-carousel`, `data-carousel-track`, slides `min-w-0 shrink-0 flex-[0_0_100%]`), with the original's arrows (`data-carousel-prev`/`-next`), dots (`data-carousel-dots`), autoplay and interval, loop and fade. Arrows and dots go inside the `data-carousel` element (the helper only finds controls there); put padding on the slides, not on the root. A slider with one slide never gets `data-carousel-autoplay` (it doesn't rotate on the original, and on the public site autoplay on one slide stops every carousel on the page); give slider blocks an autoplay option, off unless the original rotates two or more slides |
| Overlay color over a slide or background | An overlay layer in the theme color closest to it at the same opacity (`bg-accent/70`), not a guess |
| Entrance animations (slide or fade in on scroll) | The `classes` each reveal in `plan.md` "Behavior" lists (from the builder's direction, duration and delay; `scripts/reveal.mjs`), on the same element that moves on the original (the divider line, the icon, the image, not the whole section), checked against the probe's `entrances`. `sr-origin-left` means it comes in from the left. Never drop an animation |
| Tabs, hover cards, before/after, toggles, anything else interactive | One block with a scoped inline script (edge-block-package `reference/template-v2-contract.md`, Behavior): content in fields, the script only switches state |
| Accordions | `<details>`/`<summary>` (no script needed) |
| Images that open larger on click (gallery or image lightbox; `lightbox` behaviors, the probe's `lightboxes`) | The gallery or image block with the original's layout, hover overlay and captions, plus one scoped inline script that opens a `<dialog>` with the full image, its caption, previous/next, Escape and click-outside to close. Link each thumbnail to the full image so it still works without the script |
| A grid or slider fed by posts or a portfolio (`postList`; Divi blog/portfolio, Elementor posts/loop grid) | Posts (or a custom post type for projects/portfolio) and a block that reads them with a `posts` Data Source, not a manual array, so new entries appear by themselves. A hand-picked set of a few images with no detail pages stays a manual array |
| Popups | A section or CTA block where the popup's content belongs; say so in the report |

Record each decision in the build log; every behavior on the original is
either built or explained in the report.

Match the original's layout and look even where it is dated or plain: the same
column count and widths, alignment (a gallery left-aligned in two 317px
columns stays that way), image proportions (natural or cropped), titles under
images, spacing and colors. Don't modernize or tidy a page during the import;
improvements are a separate request.

## 9. The block library

`analysis/patterns.json` groups every page section by its structure, whatever
builder made it (an image + text section from Divi 4, Divi 5 and the block
editor is one pattern). For each pattern:

1. Look at two or three of its occurrences (layouts and screenshots). Same
   structure with different looks (a background image on one, a dark
   background on another) is still one block with an option field; a
   different arrangement is a different block.
2. Patterns used once may share a block with a close relative (a heading +
   text section and a heading + text + button section are one block with an
   optional button). Aim for the smallest library that rebuilds every page
   faithfully; usually 8 to 20 blocks. A site with very many one-off
   sections (an Elementor site with 100+ patterns) is better served by one
   flexible section block (background, columns with widths and
   backgrounds, and an items array of headings, text, images, buttons,
   icons and media, each with its measured style) filled from each
   section's layout by a converter script, plus dedicated blocks for
   behavior (carousels, posts, forms, accordions, galleries).
3. Author it with edge-block-package (steps 0 to 6: contracts, scaffold,
   generate, validate three ways, preview). A field per widget content, per
   `reference/conversion-mapping.md`; styles as Tailwind classes with theme
   names; columns and their phone stacking in the template. Defaults are
   neutral placeholders, never one page's content.
4. Copy the original's measurements exactly (`layout-*-original.json` and
   each widget's `style.design`): font family, size, weight, line height,
   case and color of every text; every image and icon at its rendered size
   (an icon the original stretches to 60px stays 60px; per-item sizes become
   a number field); column count, column widths, gaps and the order items
   fill them (two columns filled top to bottom stay that way); section
   padding and band heights. Use arbitrary values (`text-[27px]`,
   `w-[148px]`) where the theme scale has no match.
5. Reuse the original's graphics: dividers, icons, image tiles, quote marks,
   hover versions and other theme or plugin images (`media.json` entries
   with `asset`) are uploaded and used as images, never redrawn as SVG or
   replaced by CSS shapes. An image the original swaps on hover or click
   keeps both versions as fields.
6. `meta.design`: `{ "source": "handoff", "path": "wordpress/analysis/patterns.json", "section": "<pattern id>", "name": "<block name>" }`.
7. `block.create`, tags from the organization's list, record
   `ledger.blocks[<pattern id>]`.

Build every behavior as the behavior pass (section 8) decided. Embeds
(`embed` widgets: booking, calendars, chat, maps from scripts) become an
iframe embed field where the provider has one; a third-party script widget
becomes a block that links to the provider's hosted page, and the report
says so. The old site's own scripts are never copied; their behavior is
rebuilt as a scoped block script.

## 10. Pages

In the order of `plan.md`'s page tree (parents first):

1. `page.create` with the old slug; the front page is the site's home page
   (the seeded `home`), the posts page becomes the posts index (section 11).
   Nested pages go in a menu folder of their parent (section 13).
2. For each section of the page's layout, `page.placeBlock` with the
   pattern's block and the section's content as `values`: text as it is,
   images as Hub URLs (`mediaMap`), links through `linkMap` (internal
   links to the new paths; links to pages not imported stay relative and go
   in the report). `scripts/content.mjs` `rewriteHtml` does both for rich
   text.
3. `page.update` with SEO: `metaTitle` and `metaDescription` from the item's
   `seo` (the SEO plugin's values, resolved where it gave them; otherwise the
   title and the first paragraph, at most 60 and 155 characters), structured
   data per edge-design-to-site "SEO".
4. Record `ledger.pages[<wp id>]` with the page id, slug and path.

## 11. Posts

1. The posts page becomes a posts index page (`post: true`) using the
   theme's post template, or the template site's.
2. Each post: `post.create` with `name` (the old slug), `title`, `blurb`
   (`content.mjs` `blurb`, 250 characters at most), `tags` (categories and
   tags, recorded in `ledger.terms`), `featuredImage` (Hub URL), then its
   body: the converted layout (a builder-made post) or its rendered `html`
   through `rewriteHtml` as a rich text block (`post.placeBlock`).
3. A post's date can't be set by an operation. Record each post's original
   date (`ledger.posts[<wp id>].date`, ISO 8601) and whether it is a
   migration stamp. An organization admin then publishes the posts with those
   dates through `cmsPublishImportedPosts` (posts contract), in batches of
   50, dry run first; agents never call it. Without it, list the dates in the
   report for the person.
4. Record `ledger.posts[<wp id>]`.

## 12. Custom post types (and products, events, courses)

Each type in `scope.customPostTypes` becomes a page-defined custom post type
(`cms_guide` "Custom post types"; edge-design-to-site "Custom post types"):

1. The defining page at the type's `rewriteSlug`, `page.update` with `post:
   true` and `postType: { enabled: true, icon }` (the closest picker icon, by its exact name from the Hub's list: `Users`,
   `Heart`, `CalendarDays`, `Newspaper`, `BookOpen`, `Store`…;
   `event: true` for events).
2. Detail fields from the type's ACF field group (`site.json`
   `acfFieldGroups`, matched by location), its public meta, or for products
   the item's `product` (price, regular and sale price, SKU, gallery,
   attributes, short description) and for events the `_Event*`/`_Venue*`
   meta (start, end, time zone, venue, cost, URL). Field types map as
   `scope.acfFields` and `ACF_PLANS` say. Never name a field `name`,
   `title`, `blurb`, `tags` or `featuredImage`.
3. The index and detail blocks, matching the type's archive and single
   templates (Elementor or Divi Theme Builder templates when present, else
   the screenshots). Mark the detail blocks `useForCustomPost: true` and
   finish them before any entry.
4. Each entry: `post.create` with `postTypeId`, `title`, `blurb`, and
   `values` (plus `event` with its `timezone` for an event type). Record
   `ledger.postTypes` and `ledger.posts`.

Restricted items (`restricted: true`) are imported like the rest and listed
in the report: their access is set in the Hub before publishing. Other
languages: import the step 3 language; list every other language's items
with their translations' slugs for a second pass.

## 13. Menus

`site.menus` from the menu at the primary location (`site.json` `menus`;
crawled sites: the header navigation): page items to the imported pages'
slugs in order, children as a folder of their parent, custom links as
external links (old-site URLs rewritten to new paths). Other menus (footer)
go into the footer block's links, or a second menu when the theme has one.
Every draft page appears once; pages in no menu go under Not In Menu.
Send `menus` with only the menu lists (`Site Root`, `Not In Menu`, any
second menu), not the rest of what `cms_list_pages` returns. The front page
is in Site Root; a nav that mirrors an original menu without a Home link
skips it in the loop (`menuItem.name != 'home'`).

## 14. Forms

Every form (`plan.md`, "Forms": Elementor, Divi, Contact Form 7, Gravity
Forms, WPForms or any HTML form) becomes a form block with the CMS form
helper (`cms-form`, edge-block-package `reference/chrome-and-helpers.md`): the
same fields, labels, required flags, options and submit text, and the
success message. The recipient is the form's `emailTo` when the source has
one, else the site's contact email, set where the Hub keeps form recipients
(readiness `form.no-recipient` until it is). Nothing is sent: delivery is
tested at launch (edge-site-launch).

## 15. Compare and fix

For every page: `cms_preview_url` at desktop and with `viewport: "mobile"`,
run `reference/layout-probe.js` on the preview (it measures inside the
preview frame) and compare it with the original's:
`node scripts/compare-layout.mjs --original layout-<slug>-original.json
--rebuilt layout-<slug>-rebuilt.json --ledger ledger.json --out
compare-<slug>.md`. It lists missing images and text, images at another
size or alignment, text in another font, size, weight, case or color,
section bands of another height, and reveal elements that never became
visible. Fix every high and medium difference (values with
`page.setValues`, markup with `block.draft`) and measure again until none
is left or each remaining one is explained (a font the theme can't load
yet, a slider measured on another slide). Then screenshot beside the
original screenshots for what numbers don't show.

The Hub preview isn't the public renderer: it doesn't run block scripts and
renders the site header with signed-out data. Once a person has released
the blocks (you never release them), check the public renderer at
`https://emd-cms-front.pages.dev/?siteId=<orgId>-<siteId>` (it shows the
published pages with released blocks): run `layout-probe.js` there too, and
read the console (`list_console_messages`): any error can stop the page's
carousels and block scripts. Every carousel must report `initialized`, every
reveal must end visible (`stuckHidden` empty), and every hover and click
behavior must work. Test interactions the way a visitor does: a real hover
or click (the `hover` and `click` tools, not a dispatched event), then a
screenshot beside the original's screenshot in the same state, for every
item (each tab, each panel, each slide), not just the first. Check what is
displayed (`currentSrc`, computed styles), not the attributes a script set. Then check behavior on
the frontend preview (the Hub preview doesn't run block scripts): scroll
(sticky and shrinking header; screenshot both sites scrolled down too and
compare the pinned header's background, layers and spacing: nothing may
overlap the top bar or show through the header), let each slider autoplay and click its arrows
and dots, hover and click every interactive block, and compare with the
behavior probe. Look hardest at the
elements `scope.convertedViaFallback` lists and at pages converted from HTML
or Divi 5. Keep going until each page matches, up to five passes; record
any difference that remains and why the CMS can't match it. Then
`cms_site_readiness` and edge-site-setup's standards report; fix every
error.

## 16. Report, then checkpoint 2

1. `node <skill>/scripts/ledger.mjs --ledger importfiles/<site>/ledger.json --urls importfiles/<site>/wordpress/analysis/urls.json --redirects importfiles/<site>/redirects.csv --posts-base <posts index slug>`
2. Write `importfiles/<site>/import-report.md`: what was imported (counts
   from the ledger against the snapshot), the block library (pattern →
   block), the converters and fallbacks used, how each feature came over,
   every content fix and generated alt text, differences that remain and
   why, restricted items, other languages, comment counts, the redirect
   list, and the person's steps: review, publish pages then posts and
   entries in the Hub, set post dates and access, the domain and redirects
   at launch (edge-site-launch), and **revoke the import code** (Tools >
   Edge CMS Export) or deactivate the plugin.
3. **Checkpoint 2.** Hand over the report and the preview links; apply
   changes the person asks for.

## Re-sync before launch

When the old site's content changed during the build:

```bash
node <skill>/scripts/snapshot.mjs --code-file ~/.config/edge-wp-import/<site-slug> --out importfiles/<site>/wordpress --since <last fetchedAt>
node <skill>/scripts/pages.mjs --snapshot importfiles/<site>/wordpress --refresh
node <skill>/scripts/analyze.mjs --snapshot importfiles/<site>/wordpress
```

(A crawled site: crawl again into a new folder and compare.) Items changed
since then are replaced in the snapshot. Through the ledger, update their Hub
pages (`page.setValues`, `page.placeBlock` for new sections), posts
(`post.update`, body values) and entries (`post.update` `fields.values`);
create what's new. Never re-create something the ledger already has.

## Do not

- Redraw an original image (an icon, divider, tile or quote mark) as SVG or CSS, or resize anything by eye instead of from the measurements.
- Put scroll-reveal classes on an `<svg>`: it never reveals.

- Ask for, print or store the import code anywhere but its file.
- Leave an element unconverted or hand it to the person.
- Ship a static block where the original moves: a slider without the
  carousel helper, a sticky header without the nav helper, hover tabs
  without their script.
- Link to the old site's images or pages in blocks or values.
- Copy the old site's CSS or builder class names into blocks; rebuild with
  Tailwind and theme names.
- Put one page's content in a block's defaults.
- Publish, release, set the domain, or delete anything on the old site or in
  the Hub.
