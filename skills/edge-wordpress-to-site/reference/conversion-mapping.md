# Converting to Template v2

How a normalized section (`reference/export-format.md`), from any converter,
becomes a library block and an instance's values. The block grammar is the
vue-to-block-migrator skill's; the package workflow is edge-block-package's.

## Sources

| Source | Section | Columns | Widgets |
| --- | --- | --- | --- |
| Elementor | section, or container | columns, or a row container's child containers | widgets (table below) |
| Divi 4 | `et_pb_section` (`fullwidth="on"`: one column of fullwidth modules; `specialty="on"`: its columns hold inner rows) | the row's `et_pb_column type="1_3"` (33%); several rows become rows in one column | `et_pb_*` modules |
| Divi 5 | `divi/section` | `divi/row` / `divi/column` (`columnStructure`, `type`) | `divi/*` modules, their attributes flattened to Divi 4 names (`flattenDivi5`) |
| Block editor | `core/group`, `core/cover`, `core/columns`, `core/media-text`, `core/row`; runs of other blocks, split at h1/h2 | `core/column` (`width`), media-text's two sides, a row's children | core blocks |
| HTML (any other builder, classic, crawled pages) | the main content's children, single-child wrappers skipped; loose text, headings and images grouped, split at h1/h2 | children of a flex/grid/row element with column classes (`col-md-4`, `vc_col-sm-6`, `fl-col`, `wp-block-column`, `et_pb_column_1_3`, `width: 33%`) | headings, rich text, images, buttons, embeds, forms, galleries, nav, accordions, social links |
| Fallback (no dedicated mapping) | n/a | n/a | the element's rendered HTML through the HTML converter, else its settings' text, links and images (`via: "html"` or `"settings"`) |

Divi global colors (`gcid-*`, Divi 4's `global_colors_info`, Divi 5's
`$variable(...)$`) and theme.json presets (`var:preset|color|x`, a block's
`backgroundColor` slug) resolve to `{ value, token }` like Elementor kit
globals, so blocks use the theme name.

## Sections and columns

| Elementor | Block template |
| --- | --- |
| Section / container `width: boxed` | Outer `<section>` full width (background), inner `max-w-*` wrapper at the kit's content width (1140 px ≈ `max-w-6xl`) |
| `width: full` | No inner max width |
| `minHeight` `{ unit: 'vh', size: 80 }` | `min-h-[80vh]` with flex centering when `verticalAlign` is set |
| Columns with sizes | `grid grid-cols-1 md:grid-cols-12` and each column `md:col-span-N` (size% × 12, rounded); equal columns `md:grid-cols-N`. Phones stack (Elementor's default); `sizeOn.mobile` other than 100 keeps columns on phones |
| `gap` (`default`, `narrow`, `extended`, `wide`, `wider`, `wided`) | `gap-4`, `gap-2`, `gap-6`, `gap-8`, `gap-10`, `gap-12` |
| Container `direction: row` with widgets | `flex flex-col md:flex-row` with the `justify`/`align`/`gap` |
| Container grid | `grid` with the `grid.columns` per device |
| Row (inner section, nested container) | A nested grid inside the column |
| `padding` per device | Nearest Tailwind spacing per breakpoint (`py-20 md:py-10`...); 80 px ≈ `20`, 40 px ≈ `10`, 16 px ≈ `4` |
| `background.image` | An `image` field (the section's background), rendered as a cover `<img>` behind the content or `bg-cover` style; an option field when only some uses have one |
| `overlay` | An absolutely positioned layer `bg-black/50` (opacity × 100) |
| `background.colorToken` | `bg-<theme name>` from the step 6 mapping; a hex without a token maps to the nearest theme color |
| `animation` (Divi `animation_style` + direction/duration/delay/intensity; Elementor `_animation` such as fadeInUp, slideInLeft) | `scripts/reveal.mjs` turns it into `sr` classes: `sr-origin-<from>` (Divi `slideLeft` and `slideInLeft` come from the left; `fadeInUp` from the bottom), `sr-dist-*`, `sr-dur-*`, `sr-delay-*`, `sr-scale-*` for zooms. Put them on the element that moves |
| `hiddenOn` | `hidden md:block` style visibility classes |
| `anchor` | `id` on the section (menu links to `#anchor` keep working) |

## Widgets

The `origin` names the Elementor widget, Divi module (`et_pb_blurb`) or block
(`core/image`) a widget came from.

| Normalized type (sources) | Fields | Notes |
| --- | --- | --- |
| `heading` (heading, text-path, e-heading; et_pb_heading, an et_pb_text that is only a heading; core/heading; h1-h6) | `text` | Keep the tag level; one `h1` per page. Link → wrap in `<a>` with a `link` field |
| `richtext` (text-editor, e-paragraph; et_pb_text; paragraphs, lists, tables; HTML text) | `richtext` | Through `rewriteHtml` |
| `image` (image, e-image) | `image` + alt `text` | Caption field when used; link field when `link` is set |
| `button` (button, e-button) | `text` + `url` | Variant → theme button classes; icon dropped unless every use has one |
| `hero` (Divi fullwidth header) | `title`, `subtitle`, `html`, `buttons` array, `image`, background | A full-width banner block; `fullscreen` → `min-h-screen` |
| `person` (Divi team member) | `name`, `role`, `image`, `html`, social links | Several in a row → array, or a team custom post type when they have their own pages |
| `quote` (blockquote, core/quote) | `quote`, `author` | |
| `embed` (scripts, unknown iframes) | `url` or `scripts`, `html` | An iframe embed field where the provider has one; else a link to the provider's hosted page |
| `icon` (icon, e-svg) | `text` (icon name) | Font Awesome names map to the block's icon helper or an inline SVG; SVG icons upload as PNG images |
| `iconBox` (icon-box), `imageBox` (image-box) | Repeated in columns → an `array` of `{ icon/image, title, text, url }` | `cols3*:[iconBox]` is one array block, not three fields |
| `list` (icon-list) | `array` of `{ text, url }` | Shared icon in the template |
| `testimonial` | `quote`, `name`, `role`, `image` | Several in a row → array |
| `gallery` (image-gallery, gallery, Divi gallery, core/gallery) | `array` of images with `title`/`caption` | The original's grid or masonry layout, column count and width, image proportions, titles and captions (Divi shows each attachment's title unless `showTitles` is false); `lightbox: true` adds the scoped lightbox script (SKILL.md step 8) |
| `carousel` (image-carousel, media-carousel), `slider` (slides; Divi slider, fullwidth slider, fullwidth gallery) | `array` of slides (image, alt, heading, text, button) | The carousel helper's full structure (edge-block-package `chrome-and-helpers.md`): the widget's `behavior` gives arrows → `data-carousel-prev`/`-next`, dots → `data-carousel-dots`, autoplay → `data-carousel-autoplay` with `data-carousel-interval`, loop, fade → `data-carousel-transition="fade"`. A slide's `overlay` color becomes an overlay layer in the nearest theme color at that opacity |
| `testimonials` (testimonial-carousel, reviews; Divi slider of quotes) | `array` of `{ quote, name, role, image }` | Same carousel helper and controls; a single testimonial stays static |
| `video` | `url` | Responsive 16:9 iframe from the YouTube/Vimeo id; self-hosted video stays a link (videos are uploaded in the Hub by a person) |
| `form` | none; the fields are template markup | CMS form helper (`cms-form`), same fields/labels/required/submit text; success message in the helper's attribute |
| `postList` (posts, archive-posts, loop-grid, loop-carousel; Divi blog, portfolio, post slider) | Data source `posts` (or the custom type) with `limit` | Posts or custom post type entries plus a block that reads them, never a manual array (new entries must appear by themselves). Card design from the screenshot or the `loop-item` template; a slider layout uses the carousel helper |
| Sticky or fixed header (Divi fixed navigation, Elementor `sticky`, the behavior probe) | n/a | Nav root `cms-nav-sticky`; a fixed `cms-nav-main` with the header's background holding the top bar and the logo/menu row; a spacer of the full top height; measured top/scrolled row classes on a `cms-nav-layout` without its own height classes |
| Hover/click interactions with no helper (behavior probe `interactions`) | The content as fields | One block with a scoped inline script (edge-block-package `template-v2-contract.md`, Behavior); never copy the old site's script |
| `navMenu`, `siteLogo`, `siteTitle` | Chrome only | Nav block reads the site menu |
| `map` | `address` | Google Maps embed iframe from the address |
| `socialIcons` | `array` of `{ network, url }` | Or the site's social settings in chrome |
| `stat` (counter) | `value`, `prefix`, `suffix`, `title` | Static number |
| `accordion`, `tabs` | `array` of `{ title, html }` | `<details>` for accordions |
| `cta`, `pricing`, `rating`, `alert`, `quote` | The content fields shown | |
| `spacer`, `divider` | none | Spacing classes / `<hr>` |
| `postTitle`, `postContent`, `postFeaturedImage`, `postMeta` | Post template only | From Elementor `single` templates |
| `html`, `shortcode` | converted by `fallback.mjs` before you see them | Custom HTML through the HTML converter (scripts → `embed`); shortcodes from their rendered HTML |
| `templateRef` (Elementor global widgets and template widgets, core/block, core/template-part) | Look up the template (`templates.json` by id, or the template part by slug) and use its converted layout in place | A synced pattern used on many pages can be its own block |

## Values

An instance's values are the widget content, unchanged: text as written,
rich text through `rewriteHtml` (links to new paths, images to Hub URLs),
images as Hub URLs from the ledger with their alt text, links through
`linkMap`. Empty Elementor fields stay empty; the block's template handles
an empty optional field without leaving empty markup.

## Design settings (every widget)

Each widget's `style.design` carries the builder's own design settings: Divi
`*_font` (family|weight|italic|uppercase|underline), `*_font_size` per device,
`*_text_color`, `*_line_height`, `*_letter_spacing`, `image_icon_width`,
`max_width`, `module_alignment`, `custom_margin`/`custom_padding` and every
`custom_css_*`; Elementor every `*typography_*` group, colors, widths, sizes,
spacing and `custom_css`. Use them for the block's classes (sizes as
arbitrary values when the theme scale has no match) and per-item values (an
icon width field), and confirm against `layout-probe.js`.
