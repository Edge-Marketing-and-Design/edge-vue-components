# Export, snapshot and layout formats

## The plugin (Edge CMS Export)

Source: the `edge-wp-export` repository (WordPress plugin, PHP 7.4+, WordPress
5.9+). Read-only REST routes under `/wp-json/edge-export/v1/` (or
`?rest_route=/edge-export/v1/` without pretty permalinks), all `GET`, all
needing an import code:

| Route | Returns |
| --- | --- |
| `compat` | `builders` (elementor/divi/gutenberg/classic counts), `elementor` (version, pro, layout `sections`/`containers`/`mixed`), `divi` (product, version, `formats` [4, 5]), `widgets` (Elementor widgetType → count), `diviModules` (module or block → count), `shortcodes`, `features` (`{ kind, name, plugin }`; kinds `commerce`, `membership`, `community`, `lms`, `events`, `multilingual`, `builder`; each gets a plan, nothing blocks), `addonPacks`, `formPlugins`, `acf`, `customPostTypes`, `comments`, `counts`, `media`, `activePlugins` |
| `site` | name, description, url, language, timezone, `permalinkStructure`, theme, `frontPage`, `postsPage`, `logo`, `siteIcon`, `postTypes`, `taxonomies` (with terms), `acfFieldGroups`, `menus` (items with parent, order, kind, objectId, url; locations), `elementor` (version, pro, `kit`: system/custom colors and typography, container width, breakpoints), `divi` (product, version, `options`: accent/text/heading/link colors, fonts, content width, button radius; `globals`: global colors and Divi 5 variables), `blockTheme`, `globalStyles` (theme.json palette, gradients, font families and sizes, layout sizes, element styles), `themeMods` (customizer settings and known theme option sets: Astra, GeneratePress, Kadence, OceanWP, Avada), `multilingual`, `seoPlugin` |
| `items?type=&page=&per_page=&since=&html=` | Published items of one public post type, by id: slug, title, link, path, parent, menuOrder, dates, author, excerpt, pageTemplate, featuredImage `{ id, url, alt }`, terms, `contentRaw`, public `meta` (plus product and event meta: `_price`, `_sku`, `_EventStartDate`, `_Venue*`...), `acf` values, `seo` `{ plugin, title, description, canonical, noindex, ogImage }` (stored Yoast/Rank Math values when the plugin is inactive), `elementor` `{ data, pageSettings, templateType, version }`, `divi` `{ format: 4\|5, version, blocks (Divi 5), pageLayout }` (Divi 4 layouts are the shortcodes in `contentRaw`), `blocks` (block-editor items: `[{ name, attrs, html, innerBlocks }]`), `builder` (`elementor`, `divi`, `gutenberg`, `wpbakery`, `beaver`, `oxygen`, `bricks`, `avada`, `brizy`, `themify`, `siteorigin` or `classic`), `language`, `restricted` (a membership plugin keeps it from visitors), `product` (WooCommerce: type, SKU, prices, currency, stock, short description, gallery, attributes, external URL), and with `html=1` the rendered `html`. `since` (ISO date) returns only items modified after it. `per_page` at most 100. Every language of a multilingual site. |
| `media?page=&per_page=` | Attachments: id, url, alt, mime, image, title, caption, description, width, height, filesize, parent, date |
| `templates` | Reusable layouts, each with a `source`. `elementor`: library documents (`templateType` `header`, `footer`, `single`, `archive`, `section`, `page`, `popup`, `loop-item`, `kit`, `widget`), `conditions`, `pageSettings`, `data`. `divi`: Theme Builder layouts (`templateType` `header`, `body`, `footer`, with the template's `conditions`, `excludes`, `default`) and Divi Library items (`section`, `row`, `module`, `layout`; `global`), with `contentRaw` and `divi`. `blocks`: block-theme template parts (`header`, `footer`) and synced patterns (`pattern`, by `wp_block` id), with `blocks`. |

Only published content is returned; drafts, private posts, users, comments
and settings outside the lists above are not.

### Import codes

`edgewp1.<base64url JSON { v: 1, site, rest, id }>.<secret>`, generated under
Tools > Edge CMS Export for 1, 7 or 30 days, shown once. The site stores an
HMAC of the secret, compares in constant time, checks expiry and revocation,
rate-limits each code (600 requests a minute) and answers only over HTTPS
(local `.test`/`.localhost`/`127.0.0.1` hosts excepted). Requests send
`X-Edge-Export-Key: <id>.<secret>` (some hosts strip `Authorization`;
`Authorization: Bearer <id>.<secret>` also works). Errors: 401
`edge_export_no_key`, `edge_export_bad_key`, `edge_export_revoked`,
`edge_export_expired`; 403 `edge_export_https`; 429 `edge_export_rate`.

## The crawl (`crawl.mjs`)

For a site without the plugin: sitemaps (robots.txt, `wp-sitemap.xml`,
`sitemap_index.xml`, `sitemap.xml`; indexes followed) or, without one, links
from the home page, same host only, assets, feeds, logins, carts and
tag/author/category archives skipped. Writes the same files: `site.json`
(`format: "crawl"`, name, url, language, `frontPage`, `siteIcon`, `menus`
from the header and footer navigation, `postTypes` page and post), items
(`builder: "html"`, title from the h1, SEO from the meta tags, featured image
from `og:image`; posts by `og:type` article or a dated path; parents from
paths), `compat.json` (`source: "crawl"`, `builders` by the markup each page
shows), empty `templates.json` and `media.json`, and `pages/`.

## Full pages (`pages.mjs`)

`pages/index.json`: item key (`page:12`, or `home`) → `{ url, finalUrl,
status, file }`, with each page's full public HTML in `pages/<file>`.

## The snapshot (`snapshot.mjs`)

`site.json`, `compat.json`, `templates.json`, `media.json` (every
attachment), `items/<post type>.json` (every published item, with `html`
unless `--no-html`), and `snapshot.json`: `{ site, keyId, fetchedAt, since,
format, plugin, counts: { <type>: { total, fetched } }, media, templates,
history? }`. With `--since`, fresh items replace the same ids.

## The analysis (`analyze.mjs`)

- `tokens.json`: `{ colors: { <id>: { title, color, system, source } }, fonts: { <id>: { title, family, weight, source } }, containerWidth, breakpoints: { mobile, tablet }, sources }`.
- `tokens.json`: as above, merged from every source the site has, with `sources` and each entry's `source` (`elementor`, `divi`, `theme.json`, `theme settings`).
- `scope.json`: `status` (always `ready`), `features` (each with its `plan`), `notes`, `converters` (converter → document count), `fallbacks` (`{ html, settings, embed, empty }`), `convertedViaFallback` (`{ origin, docs }`), `shortcodes`, `customPostTypes`, `acfFields` (types without a direct field, each with its `plan`).
- `layouts/<type>-<id>.json` and `layouts/template-<id>.json`: `{ key, kind, type|templateType, source?, id, title, path|conditions, builder?, converter, sections, fallbacks }`. Without a header or footer template, `layouts/page-header.json` and `page-footer.json` come from the rendered front page.
- `patterns.json`: `[{ id: "p01", signature, count, widgetTypes, variants: { background, fullWidth }, occurrences: [{ doc, title, sectionId, index, hasBackground, width }] }]`, most used first, from pages and saved sections only (posts and entries become posts; header, footer, popup, single, archive and loop templates are the chrome and the post layouts).
- `styles.json` (step 4 of the skill, not the script): the style probe's result.
- `media.json`: `[{ url, wpId, alt, caption, title, mime, width, height, svg, aliases, usedIn }]`: images in use only, keyed by the original upload URL; `aliases` are the resized copies and other URLs that point at it.
- `urls.json`: `[{ path, type, id, slug, title, parent? }]` for items and term archives.
- `plan.md`: the summary in step 2 of the skill.

## Normalized layout (`elementor.mjs`, `divi.mjs`, `blocks.mjs`, `html.mjs`)

```
section { kind: 'section', id, source: 'section'|'container'|'wrapped', layout, style, columns: [column] }
column  { kind: 'column', id, size (percent), sizeOn: { tablet?, mobile? }, style, items: [widget | row] }
row     { kind: 'row', ...section }                 inner section or nested container
widget  { kind: 'widget', id, type, origin, converted, via?, content, style, review? }
```

- `layout`: `width` (`boxed`/`full`), `contentWidth`, `minHeight`, `gap`,
  `verticalAlign`; containers add `direction`, `justify`, `align`, `wrap`,
  `grid`.
- `style`: `background` `{ type, color, colorToken, image, gradient, video }`,
  `overlay`, `padding`/`margin`/`borderRadius` as `{ desktop, tablet?,
  mobile? }`, `border`, `shadow`, `animation`, `cssClasses`, `anchor`,
  `hiddenOn`.
- Colors are `{ value, token }`: `token` names the kit color when the
  setting is bound to one, so blocks use the theme name, not the hex.
- A row container whose children are all containers becomes columns; any
  other container is one column, its nested containers rows.
- `origin` is the Elementor widget, Divi module or block it came from; `via`
  is `html` or `settings` when `fallback.mjs` converted it. After the
  analysis no widget is `custom`: every one is converted.
- `signature(section)` is `cols<n>[*]:[types]|[types]`; `*` means every
  column has the same widgets.

## Ledger (`ledger.mjs`)

See the header of `scripts/ledger.mjs`. `mediaMap(ledger, media)` and
`linkMap(ledger, urls, { postsBase })` feed `content.mjs` `rewriteHtml`;
`redirects()` lists the old paths whose new path differs.
