# Site chrome and CMS runtime helpers

## siteDoc source (navigation, footer)

```json
{ "siteDoc": { "type": "collection", "path": "sites", "canonicalLookup": { "key": "{orgId}:{siteId}" }, "order": [], "value": [] } }
```

Inside `{{#for site in source("siteDoc")}}`: `site.name`, `site.logo`, `site.logoLight`, and `site.menus.Site Root` (array of `{ name, menuTitle, item }`; `item` is a page id, `{ type: 'external', url }`, or an object of folder children). Menu loop that handles all three, copied from the M4RL and Mule navigation blocks:

```handlebars
{{#for menuItem in site.menus.Site Root}}
  <li class="cms-nav-item">
    {{{#if {"cond":"menuItem.name"} }}}
      {{{#if {"cond":"menuItem.item.type == 'external'"} }}}
        <a href="{{ menuItem.item.url }}" class="cms-nav-link ..." data-cms-nav-current-class="...">{{ default(menuItem.menuTitle, menuItem.name) }}</a>
      {{{#else}}}
        <a href="/{{ menuItem.name }}/" class="cms-nav-link ..." data-cms-nav-current-class="...">{{ default(menuItem.menuTitle, menuItem.name) }}</a>
      {{{/if}}}
    {{{#else}}}
      {{{#entries:folderEntry {"field":"menuItem.item"} }}}
        <a href="/{{ folderEntry.key }}/" class="cms-nav-link ...">{{ default(menuItem.menuTitle, folderEntry.key) }}</a>
      {{{/entries}}}
    {{{/if}}}
  </li>
{{/for}}
```

Internal page links end in `/`: the public site serves every page at its trailing-slash URL and 301-redirects the slashless form, so `href="/{{ menuItem.name }}"` costs every visitor and crawler a redirect per link. The validator warns on slashless root-relative page links in a template (`links.trailing-slash`) and on author-entered values such as `buttonUrl: "/sell-with-us"` (`links.value-trailing-slash`). Files (a dot in the last segment), `/api` and Nuxt-internal paths are exempt. A folder is served at `/<folder>/` with its first child's content, and `/<folder>/<first-child>/` redirects there; the template engine has no loop index, so a menu loop cannot single out the first child and that one link still redirects.

Navigation hooks: root `cms-nav-root` (+ `cms-nav-sticky`, `data-cms-nav-root`, `data-cms-nav-position`, `data-cms-nav-close-on-link`), `cms-nav-main`, `cms-nav-layout`, `cms-nav-logo`, `cms-nav-desktop`, `cms-nav-toggle`, `cms-nav-overlay`, `cms-nav-panel`, `cms-nav-close`, `cms-nav-link`, `cms-nav-item`. Wrap in a `{{ loading }}` skeleton header and a `{{ loaded }}` root. The runtime owns open/close; blocks ship no JavaScript.

The runtime also rewrites layout classes: on `cms-nav-layout` it sets `flex flex-nowrap items-center gap-6` and the justify for the position (removing `flex-wrap` and other justify classes), and on `cms-nav-desktop` it removes `ml-auto`, `items-center`, `gap-6`, `md:flex-1` and `md:pl-6`, then adds `ml-auto` (right), `md:flex-1 md:pl-6` (left) or `items-center gap-6` (center). Don't rely on those classes there: center the menu items on each `li` (`flex items-center`), or a link next to a taller item (a dropdown, a button) sits at the top.

## Interactive collection filters and pagination

Use collectionFilter for control bindings, collectionOptions for escaped dynamic
options, and paired collectionResults for an inline refreshable result region.
These helpers activate sources without a source() loop. Prefer them to custom
scripts or Vue overrides when bounded indexed filtering fits the behavior.
The complete source configuration, single-template example, field projection,
limits, browser/server pagination and preview boundary are in
[interactive collections](interactive-collections.md). No state-tab counts are
provided by distinct options; do not invent them.

## Forms

`form.cms-form` or `data-cms-form`; required controls `data-cms-required="true"` and `aria-required="true"` (never native `required`, it blocks page saves); `data-cms-form-submit`; `data-cms-form-message`; optional `data-cms-success-message`, `data-cms-error-message`, class hooks. Endpoint is the shared `/api/contact`; delivery is verified separately.

## Reveals and carousels

Reveal: `sr` plus `sr-origin-top|bottom|left|right` (where it comes from;
`sr-left` means it moves left, so it comes from the right), `sr-dist-*` (px),
`sr-dur-*`, `sr-delay-*` (ms), `sr-scale-*`, `sr-opacity-*`; `sr-group` with
`sr-item` children and `sr-interval-*` staggers. Put them on the element that
moves, and only on HTML elements: on an `<svg>` the helper can't measure it and
it stays invisible (the validator checks); wrap the SVG or use an `<img>`.

Carousel (renderer guide, "Carousel"; `cms_contract` kind `renderer`):

```html
<div data-carousel class="relative overflow-hidden" data-carousel-autoplay data-carousel-interval="5000" data-carousel-loop>
  <div data-carousel-track class="flex">
    <div class="min-w-0 shrink-0 flex-[0_0_100%]">...</div>
  </div>
  <button type="button" data-carousel-prev aria-label="Previous">...</button>
  <button type="button" data-carousel-next aria-label="Next">...</button>
  <div data-carousel-dots class="flex justify-center gap-2"></div>
</div>
```

Root attributes are presence flags or values: `data-carousel-autoplay`,
`-interval` (ms), `-loop`, `-transition="fade"`, `-fade-duration`, `-no-pause`,
`-slides-to-scroll` (and `-md`, `-lg`, `-xl`). Slides need `min-w-0 shrink-0`
and an explicit basis (`flex-[0_0_100%]`, `md:flex-[0_0_33.333%]`). The runtime
builds the dots (`cms-carousel-dot`); color them with
`--carousel-dot-color` / `--carousel-dot-active-color` on the dots element.
Match the original's arrows, dots, autoplay, interval and fade.
Arrows and dots must be inside the `data-carousel` element (the helper only
finds controls there; the validator checks). Pad the slides, not the root.
Never put `data-carousel-autoplay` on a carousel that can have one slide: on
the public site the autoplay setup fails on it and stops every carousel after
it. Make autoplay an option field, off by default.

Sticky and shrinking headers: `cms-nav-sticky` on the nav root pins
`cms-nav-main` (the Hub canvas adds `fixed inset-x-0 top-0` to it; give it
those classes yourself so the public site matches). So:

- `cms-nav-main` is the whole visible header: every bar that stays on screen
  (a top bar with phone, hours or social links, then the logo and menu row)
  sits inside it, and it carries the background (`bg-surface`, never
  transparent unless the original is) and `z-40`. Anything outside it scrolls
  away or is covered by it.
- Because it is fixed, put an in-flow spacer before it with the header's full
  top height (`<div class="h-[198px]" aria-hidden="true"></div>`), and size the
  `{{ loading }}` skeleton the same, so content starts below the header.
- The runtime swaps `data-cms-nav-top-class` / `data-cms-nav-scrolled-class` on
  `cms-nav-main` and `data-cms-nav-top-row-class` /
  `data-cms-nav-scrolled-row-class` on `cms-nav-layout` past
  `data-cms-nav-scroll-threshold` (default 10px). Keep height classes off
  `cms-nav-layout` itself (a static `md:h-[164px]` overrides the scrolled
  `h-[54px]`); put the logo `h-full` inside it with small fixed padding so it
  shrinks with the row.
- `cms-nav-hide-on-down` hides it while scrolling down.

Anything no helper covers (hover tabs, toggles): one scoped inline script
(`template-v2-contract.md`, Behavior).

## Apple App Store badge (any app site)

Use Apple's official badge SVG unmodified (geometry untouched). Inline it; remove only the root `id` and `<title>`, add `role="img" aria-label="Download on the App Store"`. Never recolor or redraw. Do not show two store entry points in one viewport.

### Saved draft data in the Hub canvas

CMS canvas collection sources load authorized Firestore records, not published
KV. Site lookups show saved draft settings and menus; post lookups show saved
draft posts. Keep the authored source configuration pointed at the published
delivery contract: the Hub handles draft loading without changing the block.
This is a visual preview, not a functional public-site runtime. Use the frontend
preview links for interaction testing. Unsaved settings are not included.
