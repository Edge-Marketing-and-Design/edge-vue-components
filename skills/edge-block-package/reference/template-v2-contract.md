# Portable Edge CMS Template v2 contract

This is the compact contract supplied to a block-generating agent. The active
public renderer's full authoring guide remains authoritative when this document
and the live system differ.

## Library block document

Every generated library block must have this shape:

```json
{
  "docId": "example-block",
  "name": "Example Block",
  "content": "<section>{{ heading }}</section>",
  "templateVersion": 2,
  "template": "<section>{{ heading }}</section>",
  "schema": {
    "heading": {
      "type": "text",
      "label": "Heading",
      "value": "Example heading"
    }
  },
  "dataSources": {},
  "values": {},
  "Instructions": "Edit the heading in the page editor.",
  "aiInstructions": "Keep the heading factual. Do not invent claims.",
  "tags": ["Content"],
  "themes": [],
  "type": ["Page"],
  "previewType": "light",
  "isOverrideBlock": false,
  "synced": false,
  "version": 1
}
```

Required rules:

- `docId` is stable, lowercase kebab case, and unique within a package.
- `templateVersion` is exactly `2`.
- `content` and `template` are identical.
- `schema`, `dataSources`, and `values` are objects.
- Library `values` is `{}`. Input defaults live in `schema[field].value`.
- New Input definitions use `label`, not legacy `title`.
- `themes` contains real CMS theme document IDs, not theme names. Leave it
  empty when the ID is unknown.
- A normal Template v2 block has `isOverrideBlock: false`.

## Supported starter grammar

```handlebars
{{ heading }}
{{{#if {"cond":"item.eyebrow"} }}}
  <p>{{ eyebrow }}</p>
{{{/if}}}
{{ richtext(body) }}
{{#for card in cards}}
  {{ card.title }}
  {{{#if {"cond":"card.link"} }}}
    <a href="{{ card.link }}">{{ card.linkLabel }}</a>
  {{{#else}}}
    <span>{{ card.linkLabel }}</span>
  {{{/if}}}
{{/for}}
```

- Plain placeholders are escaped.
- Use `richtext(value)` only for trusted CMS rich-text Inputs.
- Use plain `#for` loops for manual Input arrays.
- Template v2 conditions use triple braces and a JSON object.
- A condition reads data only through `item` or an enclosing `#for` or
  `{{{#entries:alias}}}` alias (including ancestor loops, `card.link` above).
  An entries condition can test `folderEntry.key` inside that entries body;
  the alias is not in scope after its closing `{{{/entries}}}`. Outside loops `item` is
  the block's values, so test a field as `item.eyebrow`; a bare `eyebrow` is
  always false and the `else` branch renders (`grammar.condition-scope`).
  Inside a loop `item` is the current entry and the block's own fields can't
  be tested: move the condition outside the loop, or render the field in an
  element with `empty:hidden` (`grammar.condition-loop-item` warns). Verified
  in the public renderer, the Hub preview and the page editor canvas
  (2026-11-04).
- Do not use JavaScript operators such as `&&` or `||` in conditions.

Dynamic sources, when a later workflow explicitly adds them, must be declared
and called:

```handlebars
{{#for item in source("items")}}
  {{ item.name }}
{{/for}}
```

A configured Data Source does not run merely because it exists. Activate it
with `source("name")` or a collectionFilter, collectionOptions or paired
collectionResults helper. For interactive filtering/pagination, use the complete
configuration and single-template example in
[interactive collections](interactive-collections.md). Keep the normal condition
scope rule in results: an empty-result condition is `item.total == 0`.
Hub preview and public frontend interactions remain separate verification paths.

The authenticated Hub canvas loads collection records from Firestore, including
saved draft site settings, menus and posts, without changing the block. Public rendering still reads published posts. Do not
change a source path or embed sample values to enable this preview behavior.

## Input mapping

In event Detail layouts, registration helper attributes are markup hooks,
not schema inputs. Ticket amounts, capacity and registration questions come
from the published event, not from the block's editable values. Read
`cms_contract` kind `blocks`, section **Event registration helper**, for
the copyable markup. Use a normal Post block, leave Override Block off, and
keep its live controls hidden or disabled until the renderer activates them.

Use `boolean` for on/off choices. The Hub renders a checkbox and stores a true or false value. Label the field with what checking it does.

Use these classifications:

- fixed structural copy: keep literal in the template;
- editable scalar: `text`, `textarea`, `richtext`, `image`, video (below),
  `number`, or `option` Input;
- editable link (a button, call to action or card link): a Link Input, below;
- repeated editorial content: `array` Input with a nested `schema`;
- collection/API content: Data Source, outside this starter kit;
- site/theme-controlled content: theme token, Site Data Source, or runtime
  helper, not duplicated text;
- interaction requiring client state: supported CMS helper or a separately
  reviewed Vue override, outside this starter kit.

### Video inputs

A video in the design (a player, or a background behind other content)
becomes a video input: a `richtext` input with `picker: "video"`, empty by
default. The blocks contract ("Input types") is the full reference.

```json
{
  "heroVideo": {
    "type": "richtext",
    "label": "Hero Video",
    "picker": "video",
    "value": "",
    "tags": ["Videos"],
    "videoOptions": { "layout": "background" }
  }
}
```

- Render it with `{{ richtext(heroVideo) }}`, also inside array items. A bare
  `{{ heroVideo }}` is escaped on the public site.
- `videoOptions` only sets the picker's starting choices for a new
  selection; leave it out for an ordinary player. Don't add schema fields
  for autoplay, sound, loop, controls, start time or poster: the editor picks
  those in the video picker and they live in the stored value.
- A background video covers its nearest positioned ancestor. Render it
  inside an element with `relative` (or another positioning class), and give
  content that sits on top its own `relative` and a `z-` class.
- Agents can't upload or choose videos: `cms_upload_media` takes images and PDFs only,
  and a value must be a processed Cloudflare Stream iframe from the Hub's
  picker. Leave the value empty, and list each video for a person to pick in
  the Hub (field, block, page, the source video). Never put a YouTube, Vimeo,
  R2 or old-site video URL in markup, a default or a value.
- The Hub preview doesn't run the video's inline guard script. Check
  autoplay and background behavior on the published site.

Do not invent records, testimonials, statistics, prices, dates, credentials,
contact information, links, or media. Keep unresolved items out of final import
JSON until a source of truth is supplied.

## Links

Every link an editor sets is a Link Input: a `text` Input with
`"picker": "link"`. The Hub shows a page picker for it; the stored value is
the page's address with a trailing slash, the form the public site serves
(`/`, `/about/`, `/team/leadership/`). Typed site paths are corrected to that
form; outside addresses (`https://`, `mailto:`, `tel:`, `#section`) are kept.

```json
{
  "ctaUrl": { "type": "text", "label": "Button Link", "picker": "link", "value": "" },
  "cards": {
    "type": "array",
    "label": "Cards",
    "value": [],
    "schema": {
      "title": { "type": "text", "label": "Title", "value": "" },
      "link": { "type": "text", "label": "Link", "picker": "link", "value": "" }
    }
  }
}
```

```handlebars
{{{#if {"cond":"item.ctaUrl"} }}}<a href="{{ ctaUrl }}">{{ ctaLabel }}</a>{{{/if}}}
```

- The value is a plain string; render it with `{{ field }}`, never
  `richtext()`. To hide a link left empty, condition on it: a root Input is
  `item.<field>` in a condition (`{"cond":"item.ctaUrl"}`), a loop field
  `card.link`.
- A default is a site path in that form (`"/contact/"`) or empty. Never an
  invented address.
- Values written by `page.setValues` must already be in that form; the check
  refuses `/about` and names `/about/`.
- Literal internal page links in markup also use the trailing slash, for example
  `href="/{{ menuItem.name }}/"`. Slashless markup produces `links.trailing-slash`;
  schema defaults and block/page values produce `links.value-trailing-slash`
  warnings. File URLs, API paths and Nuxt-internal paths are exempt.
- A plain `text` Input written as a whole `href` gets the
  `schema.link-picker` warning. `mailto:{{ email }}` and `tel:{{ phone }}`
  stay `text`.
- The address doesn't follow a page renamed or moved later; the picker shows
  a warning for an address no page uses.

### Embedded article blocks

In a detail block's current-post loop, the Hub orders editable inputs by
where the template first references them. A named current-post source and
the loop's `item` references use the same ordering.

A custom post's marked detail block can expose a `postContent` input, such as
`articleLayout`. Use `{{{#renderBlocks {"field":"articleLayout"} }}}` to render
its entry-owned block snapshots and rows. This layout is available on the
canonical detail entry and excluded from list metadata. In the full-screen
Post Content editor, authors use the page row layout picker to insert single
or split columns and can drag article blocks between columns.

A richtext Article field can interleave prose with static Template v2 block
snapshots. Use the article toolbar's Insert or edit CMS block; array fields
stay editable in the normal block field editor. Reopening an embed edits its
saved definition and values, not the latest library revision. The richtext value remains
an HTML string containing visible rendered HTML and a versioned, URI-encoded
snapshot attribute. Use the shared cmsEmbeddedBlocks helpers rather than
inventing the serialization. Only static, non-synced, non-override blocks are
supported; no data sources, scripts, forms, players or nested embeds. The
blocks contract's Embedded article blocks section defines bounds and editing
behavior. Public output uses saved HTML and does not follow library releases.
Deploy the Hub editor support before migrating existing posts. No template
engine or public renderer change is needed.

## Markup and accessibility

- Preserve semantic landmarks and heading order.
- Give meaningful images editable, accurate alternative text.
- Mark purely decorative images with `alt=""` and `aria-hidden="true"`.
- Use real links for navigation and buttons for actions.
- Include `type="button"` for non-submit buttons.
- Preserve visible focus behavior and readable contrast.
- Keep utility class names literal; do not assemble class fragments through
  placeholders.

## Behavior: helpers first, then a scoped inline script

Use the CMS runtime helpers for the behavior they cover, exactly as the
renderer guide's "Client helper contracts" specify (`cms_contract` kind
`renderer`): carousels and sliders (`data-carousel`), navigation including
sticky and shrinking headers (`cms-nav-*`), forms (`cms-form`), scroll reveal
(`sr`). For behavior no helper covers (tabs that switch on hover, a
before/after toggle, a counter), a block may carry one inline `<script>` after
its root element. The public renderer runs inline block scripts once per
route, on first load and after client navigation; the Hub validates them
(`script.syntax`, `script.dom-content-loaded-only`). Write them so they work
there:

- Run immediately; never wait for `DOMContentLoaded` (it has already fired).
- Scope to the block's own markup: `document.currentScript.previousElementSibling`,
  checked with `matches('[data-your-block]')`. Never query the whole document.
- Guard against running twice on the same element
  (`if (root.dataset.ready === 'true') return; root.dataset.ready = 'true'`).
- No external libraries, no network calls, no globals; keep it short.
- Render a sensible state without the script (the Hub preview does not run
  it): all panels visible, the first item shown, nothing hidden that the
  script alone reveals.
- Toggle state with attributes (`data-active`, `hidden`, `aria-selected`) and
  literal utility classes keyed to them (`data-[active=true]:bg-accent`).
- Keep it accessible: real buttons, keyboard and focus support, ARIA roles
  for tabs and disclosures.
- Swapping an image: the public renderer adds a responsive `srcset` and
  `sizes` to every `<img>`, and `srcset` wins over `src`, so change both (the
  same image-service URL with the other image id) and preload the other
  version at the same `srcset`/`sizes`. Changing only `src` shows nothing on
  the public site (the validator checks).
- Content a script shows later (a tab panel, an accordion body) gets no
  scroll reveal: the reveal helper sets hidden elements up and never runs
  them. Play the entrance from the script when the panel opens (for example
  `el.animate(...)`, ending visible).

## Pitfalls the renderer won't warn about

- Inside `{{#for x in list}}`, `item.` in a condition is the loop entry, not
  the block: put block-level conditions outside the loop (for example on
  the track or list element, with arbitrary variants like
  `lg:[&>*]:flex-[0_0_20%]`), or use the loop variable. The validator checks.
- Number fields render with thousands separators (`3,000`): don't use them
  inside attributes a script parses (`data-carousel-interval`); use an
  option or text field.
- A `posts` Data Source reads the published post index, whose records hold
  `title`, `blurb`, `name`, `featuredImage`, `type`, `tags`, `event` and
  `doc_created_at` (set to the publish time when a post is published), not
  `publishedAt`. Order post lists by `doc_created_at` and show the date with
  `date(post.doc_created_at, {...})`; `publishedAt` is empty there, so lists
  ordered or dated by it come out unsorted and dateless.
- Place a block with every field's value, defaults included: a field left
  out of an instance's values can render a value from the page context
  instead of the schema default (an unset `title` showed the newest post's
  title).
- The Hub refuses a placement whose manual array is empty. Give every
  manual array a default item, and hide optional content (a form, a row of
  buttons) with an option field rather than an empty list. The validator
  checks.
- Percentage grid columns that add up to 100% overflow once there is a
  `gap` (`grid-cols-[22%_20%_...]` plus `gap-6` pushes the last column off
  the page): use `fr` units.
- An image sized only by `max-w-full` collapses to zero width inside a
  shrink-to-fit parent (`mx-auto block` in a grid cell, a flex item): give
  the wrapper the width and the image `w-full`.
- Fonts load only from Google Fonts, Typekit, Edge's file host or `data:`
  URLs (the renderer's content security policy). A custom font (one that
  isn't on Google Fonts) goes into the theme CSS as `@font-face` with a
  `data:` URL; icon fonts (Font Awesome) don't load, so icons are inline
  SVG.

## Prohibited output

Do not emit:

- `<script>` tags beyond the one scoped inline script described above, and
  never a `src` script or a script that waits for `DOMContentLoaded`;
- Vue directives (`v-if`, `v-for`, `v-model`, `@click`);
- JSX or React component syntax;
- inline event handlers such as `onclick` (bind them in the scoped script);
- unapproved external JavaScript dependencies;
- Firebase SDK access;
- a Vue override disguised as a Template v2 block.

## Theme boundary

Theme JSON defines reusable design tokens and theme application classes. Head
JSON loads fonts and other approved head resources. Selector CSS and animations
belong in Theme Extra CSS. A block should use existing tokens where available
and must disclose any class or font dependency it introduces.

## Validation boundary

Theme type roles are no longer validated. Use the saved theme tokens and
styles; do not expect a `type.section-role` warning.

Local generation and validation do not import, publish, deploy, or prove
production rendering. Advanced blocks must additionally verify Hub preview,
the public renderer, runtime helpers, and any collection/API contracts.
