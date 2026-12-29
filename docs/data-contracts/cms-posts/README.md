# CMS posts data contract

Status: in use for every post and event a site publishes.

Last verified: 2026-12-29, hosted sandbox preview intake. Previously checked: per-entry Post Content, full-screen row and column
editing, draft rendering, ticket limits, and post-type publication status.

A post is a dated entry (a post or an event) that a post template page
renders under its route. Drafts live with the site; publishing copies a
draft into a published collection the public renderer reads from KV. This
contract covers the post document, its published snapshot, scheduling, the
`posts:` KV dataset and how post blocks read it. The page that renders posts
is in `edge/docs/data-contracts/cms-sites-and-pages/`; the blocks in
`edge/docs/data-contracts/cms-blocks/`.

## Storage

| Documents | Path |
| --- | --- |
| Draft posts | `organizations/{orgId}/sites/{siteId}/posts/{postId}` |
| Published posts | `organizations/{orgId}/sites/{siteId}/published_posts/{postId}` (the same id as the draft) |

The Hub's post editor (`edge/components/cms/posts.vue`) writes both through
`edgeFirebase.storeDoc` and `changeDoc`; the wrapper adds `last_updated`,
`uid` and `doc_created_at`. The scheduled publisher, a Hub's own
importer where it has one, and `cmsPublishImportedPosts` write them from the
Functions. `cmsPublishImportedPosts` (`edge/functions/cmsPostImport.js`,
organization admins only) publishes imported drafts with their original
dates: per post `{ postId, publishedAt, hidePublishedDate? }`, at most 50 a
call, a dry run unless `dryRun: false`. It builds the snapshot as the
scheduled publisher does (custom post type entries through their published
type page), sets the same `publishedAt`, `doc_created_at` and
`hidePublishedDate` on the draft, removes a schedule, skips a post already
published with the same date and leaves one published with another date
unless `republish: true`. Events are refused. The CMS operations (`post.*`,
`edge/docs/data-contracts/cms-operations/README.md`) write drafts only, shaped as
the editor saves them.

## Fields

<!-- fields: post generated from CMS_DOCUMENT_FIELDS -->

`hidePublishedDate` (boolean, optional) is `true` when the post's
publication date is not public. Its `publishedAt` and `doc_created_at` are
then ordering-only values: no date is shown and the JSON-LD has no
`datePublished`/`dateModified`. There is no editor control; an importer,
`cmsPublishImportedPosts` or a backfill script sets it. Operations never write it.

The published snapshot is the draft with its synced instances resolved to
the library's current definition, `publishAt` and `publishAtTimezone`
removed, and `publishedAt` and `doc_created_at` set to the configured public
publication date/time.

## Public projection

### Publishing

- **Publish now** (`posts.vue` `publishPost`): the saved draft is resolved
  and stored as `published_posts/{postId}` using the edited publication date,
  otherwise the scheduled or existing publication date, otherwise the current
  time. The draft takes the same `publishedAt` and `doc_created_at` and loses
  its schedule.
- **Publish at** (`publishPostAt`, or a saved `publishAt`): the same, with
  the chosen time as the public publication date/time. `publishScheduledPosts` runs
  every minute over every site's `posts` and publishes each draft whose
  `publishAt` has passed; a draft that cannot be published keeps the reason
  in `publishAtError` and loses its schedule.
- **Unpublish** removes the snapshot only. **Delete** removes the snapshot,
  then the draft.
- The snapshot's existence is the publication state. The Hub shows
  **Published (Unpublished Changes)** when the saved draft, resolved the same
  way as publication, differs from the snapshot; `publishedAt` and
  timestamps are metadata and do not count as changes
  (`tests/cmsPostPublishStatus.test.mjs`).
- **Past events:** `syncPastPublishedEvents` runs every minute over every
  site's `published_posts`, keeps `event.isPast` current on the snapshot and
  the draft, and deletes the snapshot of an event that has ended while
  `event.unpublishPastEvent` is true. Publishing such an event is refused in
  the Hub and by the scheduler.

### KV dataset

`onPostWritten` (`functions/cms.js`) mirrors every snapshot write.

| Key | Value |
| --- | --- |
| `posts:{orgId}:{siteId}:{postId}` | The published post document, serialized as stored |
| `idx:posts:name:{orgId}:{siteId}:{name}` | Direct lookup by slug |
| `idx:posts:tags:{orgId}:{siteId}:{slug(tag)}:{postId}` | One per tag |
| `idx:posts:type:{orgId}:{siteId}:{type}:{postId}` | `post`, `event` or a custom post type's `custom-...` key |
| `idx:posts:dates:{orgId}:{siteId}:{yyyyMM}:{postId}` | Archive bucket of `publishedAt` (else `doc_created_at`) |
| `idx:posts:startAt:…`, `idx:posts:endAt:…`, `idx:posts:isPast:…` and the `event.`-prefixed twins | Event start, end (ISO strings) and `true`/`false` |

Index metadata, the fields a list renders without a canonical read:
`title`, `blurb`, `name`, `type`, `featuredImage`, `doc_created_at`,
`event.{startAt,endAt,isPast,locationName}`, `hidePublishedDate` (only when
`true`) and `tags`, with tags dropped
from the end until the metadata fits KV's 1,024-byte limit
(`functions/helpers/cmsPostKvMetadata.js`). Editor and agent operations limit blurbs
to 250 characters. KV metadata also caps legacy blurbs at 250 characters,
then shortens them further when needed to fit the byte budget before adding tags.
This never changes the stored post or full canonical document. Other oversized
metadata fields can still require reducing index fields or canonical lookups. `cms-reindexPublishedPostsToKv` (any
signed-in Hub user) rewrites every snapshot's keys.

### What the renderer reads

A post template page (`post: true`) serves `/{page-slug}/{post-name}` from its
`postContent`. Blocks read the dataset as a Template v2 collection source
with `path: "posts"` and `uniqueKey: "{orgId}:{siteId}"`:

- **Lists** query the indexes (`type`, `tags`, month buckets, event fields),
  order by `doc_created_at` and read the index metadata; a card links to
  `{{ basePath }}/{{ post.name }}`.
- **Detail blocks** (`type: ["Post"]`) look the post up with
  `queryItems: { name: "{routeLastSegment}" }`, `limit: 1`, and render the
  body with `{{{#renderBlocks {"field":"post"} }}}`, which draws the post's
  own rows from Post-typed blocks. The body block never holds article text.
- The post view's SEO comes from the page's `postMetaTitle`,
  `postMetaDescription` and `postStructuredData` with the post's own tokens.
  Use `{{publishedAt}}` (ISO 8601) for `datePublished`; `{{doc_created_at}}`
  is milliseconds. For a post with `hidePublishedDate`, emd-cms-front removes
  `datePublished` and `dateModified` from the post structured data
  (`shared/cmsPostStructuredData.js`). It reads the flag from the route's
  merged token data, whose first post record is the post-content renderer's
  own post; a post template with another top-level block listing posts could
  supply the flag from a different post.
- Date surfaces hide the date with
  `{{{#if {"cond":"post.hidePublishedDate"} }}}{{{#else}}}…{{{/if}}}` (`item.`
  in a post's own blocks); list blocks read the full record through
  `canonical: true`, and metadata-only lists read the index metadata flag.

The field names and the listing and detail sources are spelled out in the
`edge-block-package` skill's `reference/posts-contract.md`.

## Embedded blocks in article fields

A string-valued richtext Article field can contain editable static CMS block
snapshots interleaved with normal prose. This does not turn a custom post into
a copied-layout post or permit post.placeBlock on values-only posts. Use
post.update fields.values to update the existing richtext field. The blocks
contract's Embedded article blocks section owns snapshot encoding, bounds,
sanitization and editor requirements. The whole field continues to render via
richtext(); no library lookup, post-type schema migration or renderer change
is added. Deploy the preserving Hub editor before migrating content.

## Consumers

- **Hub:** `edge/components/cms/posts.vue` (editor, publish, schedule,
  unpublish, status), `page.vue` (post template pages, the post preview
  surface), `edge/lib/cmsPostRoutes.js` and `cmsPostStructure.js`.
- **Functions** (`functions/cms.js` and its `edge/functions/` copy):
  `onPostWritten`, `publishScheduledPosts`, `syncPastPublishedEvents`,
  `cms-reindexPublishedPostsToKv`, the release worker (post drafts and
  snapshots are release targets), `cms-getPreviewRenderPayload` (post
  collections for previews). A Hub's own importers are in its "This Hub"
  section.
- **Public renderer:** `emd-cms-front` reads the `posts:` dataset through
  block Data Sources.
- **Agents and tooling:** the CMS operations read posts (`cms-agentOperation`
  actions `posts` and `post`; the MCP's `cms_list_posts` and `cms_get_post`)
  and write draft posts (`post.create`, `post.update`, `post.placeBlock`,
  `post.setValues`, `post.moveBlock`, `post.removeBlock`), never
  `published_posts` or the publication fields; see
  `edge/docs/data-contracts/cms-operations/README.md`. The MCP's
  `cms_find_usage` scans `posts` and `published_posts` for a block's
  instances. The readiness report counts posts as pages' targets; the
  `edge-block-package` and `vue-to-block-migrator` skills author post
  blocks.

## Invariants and validation codes

- **Required:** `name`, `title` and `blurb` (at most 250 characters) on
  every save.
- **Slugs** are unique within the site's posts and are generated from the
  title until edited.
- **Events** carry computed `startAtUtc`, `endAtUtc` and `isPast`; an event
  that has ended cannot be published while `unpublishPastEvent` is true, and
  its snapshot is removed when it ends.
- **Publication date:** the draft and snapshot share `publishedAt` and
  `doc_created_at`. Manual publication uses the edited publication date,
  otherwise the scheduled or existing publication date, otherwise the current
  time. Scheduled publication uses its scheduled time; published imports use
  their import-publication time. Republishing a hidden-date post keeps its
  ordering-only date. Snapshots omit `publishAt` and
  `publishAtTimezone`.
- **Snapshots are full copies** with synced instances resolved; a release
  updates both the draft and the snapshot (`edge/docs/data-contracts/cms-blocks/`,
  Releases) and raises no page version for posts.
- **Template columns** carry `span: 6` for a full-width column; a `null`
  span renders at one sixth in the public template engine. Rows the post
  editor adds (`createPostRow`) carry `span: 12` and `mobileOrder: 0`; the
  editor's grid clamps 12 to the full six columns. A post made from a
  template keeps the template's rows.
- **Imported posts** keep their `legacyBlog` audit fields through edits and
  republishing.
- The readiness report's `page.*` codes apply to post template pages; the
  block checks' `page.*` codes cover post template scaffolds
  (`validatePageDocument`).

### Checks that enforce this contract

Each Hub lists the tests in its own checkout under "This Hub". Shared:

- `node --test edge/tools/mcp/cms/test/*.test.js`

## Related contracts

- `edge/docs/data-contracts/cms-sites-and-pages/README.md`: the post template
  page, its `postContent` and SEO fields.
- `edge/docs/data-contracts/cms-blocks/README.md`: the instances a post holds,
  releases and the block checks.
- `edge/docs/data-contracts/cms-operations/README.md`: the readiness report, the
  post reads and the draft-only `post.*` operations.

## Event registration

Registration placement uses a normal Detail block with the
`data-cms-registration` helper hooks. The block controls the markup and
styling; the event controls prices, capacity, and questions. There is no
built-in picker entry or required Vue override. See the event registration
helper handoff for the exact attributes.

Both editors keep title, slug, preview text, tags, type, and featured image
in **Post Details**, leaving the main canvas for content. Event posts also
have a separate **Event Details → Registration** tab. For Free and Paid
events, add, edit, or reorder the questions there. The form belongs to
that event, not its detail layout. Set each question to **Per order** or
**Per attendee**. The field builder is hidden for No
registration and External link.

The canonical post carries `eventRegistration`: `mode` (`none`, `external`,
`free`, or `paid`), `url`, ordered `fields` (`id`, `label`, `type`,
`scope` (`order` or `attendee`), `required`, and dropdown `options`). Free
events have a **Tickets** tab with one required total `maxTickets`
(1–100,000), no price, and no Stripe account. The same limit applies
across all orders, including tickets on active holds. Paid tickets have a
separate **Tickets & Pricing** tab in the editor:

- `pricingMode: "single"` is the default: `connectionId`, `currency`,
  a decimal-string `amount` in major currency units, and total `maxTickets`.
- `pricingMode: "tiered"` uses the same account and currency with an
  ordered `tiers` array; each tier has a stable `id`, a unique `label`,
  an `amount`, and its own `maxTickets`. One order can mix tiers.
  A tier `amount` of `0` is free. An order whose total is 0 skips Stripe
  (`paymentStatus: "not_required"`) and still counts toward `maxTickets`.
  A single price can't be 0; use Free registration instead.

This is not list metadata and does not contain credentials or
attendee data. Existing `event.registrationUrl` remains an external link
for posts without a new configuration. Changing schema labels does not
change the event post ID or the inbox folder. The editor owns registration
settings; generic post agent operations do not configure payments.
A confirmed live paid event queues one [payment receipt](../email-templates/README.md#payment-receipts)
for the buyer in the order confirmation transaction. Free and sandbox
registrations skip buyer mail. The internal Inbox notification is separate.

Free and paid events require their own fields. No registration form can be
published or accepted using fields from a detail block, even for an
already-published event.

The Hub validates answers against the published event before accepting a
registration. Active scheduled events only; restricted posts must use an
external link. Paid events use the amount entered in the Hub, not a
Stripe catalog item. Registration is a multi-step order kept privately in the
Hub. Starting one copies the event's questions and prices and holds its seats
for 15 minutes. Drafts without a Checkout Session can release seats by
timeout. After a session is attached, neither the hold nor the order
expires locally: Stripe must confirm payment, expiration, or failure.
Answers are saved at
each step. Payment uses Stripe embedded checkout, so the account needs a
publishable key. The Hub builds Stripe's return URL under the saved,
validated event path: `<eventPath>/registration/<orderId>/confirmation/`.
The `startPayment` response includes that `returnUrl` only when it matches
the Checkout Session's configured destination. Only confirmed orders reach
the Inbox, with `tickets` (label
and quantity) and, per attendee, `ticketLabel`. When the selected Stripe account is in sandbox
mode, published paid events use its sandbox keys: those orders have separate
ticket counts and `data.sandbox: true` in the Inbox. Each order stays in
the mode it started in. Keep the pricing mode and tier IDs stable once
sales start. Orders support 1–20 tickets. Order questions are asked once and
attendee questions once per ticket, on separate steps. The renderer
must adopt the event registration contract before these forms go public.

Hosted preview is opt-in for the authenticated renderer. On the existing
Event Registration intake, `previewEligibility` checks `siteId`, `postId` and
`eventUrl` without writing an order. Only a published paid event with an
active sandbox connection at its published menu path on the configured
Pages preview host qualifies. Pass `preview: true` and those same fields
on every hosted preview order request. Checkout rechecks the published
route and connection before issuing or resuming a session. This does not
enable payments in the block editor or change ordinary published orders.

## Page-defined custom post types

Publish badges compare the prepared draft to the published layout. Invalid
drafts count as unpublished changes. Page history can show and restore an
invalid draft, and detail previews show the normal block without binding a
sample post if preparation fails. Publishing still reports the validation error.

An ordinary site's index/detail page (`post: true`) can opt into
`postType: { enabled: true, icon: 'BookOpen' }`. Its stable page ID identifies
the type. The site-local Content sidebar uses the first nonempty matching
`menuTitle` in the saved site menus (including folders and Not In Menu),
falling back to the page name or ID. Display labels do not change the page's
route slug or type identity. It shows its selected supported icon and a
filtered list. **Add New** opens Post Details first. Enter a title, confirm
the generated URL slug, and continue to the values-only editor built from
the page's marked detail blocks. Preview text is optional in the Hub editor,
with a 250-character maximum. If required details are missing on save, the
typed editor reopens Post Details and identifies the fields to fix.
The site header shows a content tab only for an enabled index/detail page;
there is no generic Posts or Legacy posts tab. Existing copied-layout posts
are not moved or deleted, and their published URLs and rendering are unchanged.
For a staged conversion, `postType.legacyPostIds` on the draft defining
page can explicitly list existing, site-local post document IDs in that
page's Hub tab. Those entries open the copied-layout editor; entries already
assigned to any page-defined type are not reassigned by this list. It is
Hub-only metadata: it does not alter the public post query or assign a type
to the existing documents. Keep the defining page unpublished until the
public index, detail layout, and other consumers are ready for the cutover.
Enabling a type on a legacy section scopes its published post sources to the
new type, so migrate its entries and verify its routes before publishing the
converted page.

The Hub prepares each published post source on a post-type page. Every
`queryItems` key is its own KV lookup and the results are unioned, so the type
is never paired with another lookup key. A marked detail block gets
`queryItems: { name: "{routeLastSegment}" }` with the type as a
`query: [{ field: "type", operator: "==", value: "custom-..." }]` filter, and
`limit: 1`. A listing with no other lookup keys uses `queryItems: { type }`;
one with other keys (such as `tags`) keeps them and gets the type filter.

Page Settings opened from either the site menu or the page preview exposes
the Index/Detail checkbox. **Enable as a post type** is shown only while that
page's `post` checkbox is checked, with its icon and **Post** or **Event**
selection bound to the same working page's `postType`. Unchecking
Index/Detail hides the control without deleting its saved options. Post-only
template definitions retain their existing checkbox exclusion.

Each placed Detail block opts in with instance-owned `useForCustomPost: true`,
edited through Use for Post Editor in its field editor. Only marked blocks
contribute editable/inferred entry fields and appear in the entry editor.
Unmarked blocks (including header/footer) remain in the full public detail
layout and retain their ordinary page-owned inputs. Empty entry rows are
removed, while selected blocks keep their columns, spans and row settings.
Existing instances are not automatically opted in; mark the intended content
blocks and save the page.

For a marked block, the page's normal inputs and AI content action are hidden.
Its left-hand preview uses the earliest post of that type (creation time, then
document ID), or the explicitly selected preview slug; without a matching post
it uses placeholders. Sample values never become page defaults or saved post
values. Cancel leaves the flag unchanged; Save block then Save page persists it.
Library releases and synced content do not own or propagate this placement flag.

Custom entries show a named Edit content header above each editable block
preview, including when its template renders no visible content. The shared
block component's `preview-edit-header` slot opens the same field editor.
Boolean fields use a labelled checkbox.
Editing a block's content inside a custom entry reuses the page's actual
block editor: live preview on the left, fields on the right, with the same
resizing, viewport controls and field-focus highlighting. A content adapter
maps semantic post paths to the shared editor's schema and detached values;
there is no separate custom-entry form or sheet. Save changes copies only
that block's declared fields into the entry's working document; the entry
still needs Save. Cancel, Escape and closing the sheet discard detached edits.
Preview placeholders and page layout definitions are never copied into posts.

When site restrictions are enabled, the custom editor's Access dropdown uses
a nonempty UI-only value for Public, mapped to an empty `restrictionRuleId`
in the working document. Existing rule IDs pass through unchanged; the UI
value is never stored as a restriction.

Custom post drafts use the same `posts` collection and published snapshots use
`published_posts`. Additive fields:

- `postTypeId`: the defining page ID in this same site.
- `type`: `custom-` followed by the defining-page ID UTF-8 bytes encoded as
  unpadded lowercase base32. This keeps case-distinct IDs distinct through existing
  lowercase/slug-based `idx:posts:type` readers. Labels never define identity.
- `postTypeSchema`: a compact versioned fingerprint of the detail field definitions,
  used to reject saves/publication against incompatible detail definitions.
- Content values live at their named paths on the post itself, alongside the
  standard title, slug, blurb, tags, image, restriction and publication fields.
  Page layout and sources stay on the defining page. An explicit Post Content
  field can hold an independently authored article layout.
- `postTypeProjection` on a published snapshot: `{ fields, schema }`, the index
  page's compiled post dependencies and detail schema signature. This allows
  the normal post mirror to include dynamic values in index metadata without
  changing the public renderer's post-source contract.

Detail block schemas define editable text, richtext, image, number, boolean,
option, repeated content and Post Content fields. `postField` optionally binds a local schema
field to a semantic post path; otherwise its schema key is the field identity.
`editable: false` and `private: true` fields are not editable. Post-source field
references in detail templates supply additional inferred fields. Page-owned
layout/theme/source configuration, bookkeeping and permission fields cannot
be stored as content paths. Existing values remain stored if a schema changes;
incompatible changes block saving/publication until explicitly resolved.
Ownership flags are excluded from that fingerprint, so checking/unchecking
alone does not invalidate existing entries. The fingerprint still covers all
detail field definitions, including inactive fields, to protect reactivation.
The open editor separately checks for changed block selections before saving.
Inactive content is retained from the existing stored record on saves,
operations and manual/scheduled publication, but new unmarked input is ignored.
Fields explicitly marked private in the current detail schema remain in drafts
but are stripped from manual/scheduled public snapshots.

For marked blocks the Hub prepares the inline detail template using the engine's existing
`source("posts")` loop, canonical lookup, route slug and type filter. Explicit
record bindings avoid block defaults overriding the post's values. No frontend
or template-engine package changes are required. Manual and scheduled
publication validate against the published defining page; publication fails
with a visible reason if the page/type/schema is unavailable or incompatible.
History, compare, draft restore, discard, scheduling and unpublish remain source
versus snapshot operations. No migration/backfill of legacy posts is performed.

### Post Content fields

A marked detail block can expose a `postContent` input under a semantic field
key such as `articleLayout`. Its value is `{ content, structure }`, the article's
block snapshots and rows using the same layout shape as a standard post.
The field starts empty. Editors can add Post blocks, configure their values,
move them and remove them without editing the defining page. A block with a
single Post Content input opens the article editor directly. Blocks with
additional fields use the standard field editor to open it. The full-screen
article editor shares the page editor's row layout picker and sortable block
lists. **Add Row** supports single and split columns, and blocks can move
between columns or rows in the same article. Empty columns remain available
as drop targets. Nested Post Content inputs are unsupported. Changes to these
blocks are staged until the post is saved.

Render the input with `{{{#renderBlocks {"field":"articleLayout"} }}}`. The
detail binding selects that value from the canonical entry. The public
renderer uses the existing nested block renderer, while the Hub preview uses
the entry's draft value. Shared header, related articles and site chrome
remain detail blocks. The layout counts toward the existing 200 KB post
limit. Index templates cannot project it into KV metadata.

### Type-specific index metadata

In the authenticated Hub, an enabled custom type's Index preview and its
small site-page preview resolve post sources from that site's saved draft
`posts`, restricted to the defining page's `postTypeId`. This includes the
latest saved draft of already-published entries. The preview's read-only
in-memory source uses the template engine's query, sort, canonical lookup
and limit handling. Empty drafts stay empty, without published or sample
fallback. Draft changes invalidate the small preview's cache. Detail previews
retain their existing single-entry selection. Blocks, their source settings
and values are not modified or saved by this preview override; public sites
and standalone preview routes continue using published sources.

`cmsPostTypes` compiles post-source dependencies from template expressions,
conditionals, loops, nested arrays and source sort/query field declarations.
Computed field names fail explicitly rather than omitting data. Private detail
fields cannot be index dependencies. The usual routing/order metadata envelope
is retained; only referenced dynamic post values are added. Projected values
are never truncated (only the blurb is shortened to fit): the exact UTF-8 envelope, including `canonical`, must fit
KV's 1,024-byte limit. Use existing canonical post lookups for larger cards.

`cms-refreshPostTypeMetadata` handles published-page writes with Firestore
retries. It skips unchanged projections, scans only that site's published posts
with the matching `postTypeId`, and uses paginated reads and per-post
transactions. Each transaction rereads the current published page and snapshot;
old events cannot restore an older projection or resurrect unpublished posts.
Already-current projections are skipped, so retries resume safely. It writes
only `postTypeProjection` on affected snapshots; the existing mirror provides
stale-source guards, retries and public collection-cache invalidation. Drafts
and unrelated types/sites are untouched. Progress/completion are recorded in
Function logs. KV convergence remains eventual. Custom post sources use existing canonical
reads, keeping cards usable while metadata converges; this does not add any
request-time block-library lookups.

### Sitemap controls

Site Settings owns the sitemap preferences and generated entries. See the
site/page contract's post-sitemap section. There are no sitemap hooks on post
publication, and no automatic enabling based on whether posts exist.


### Custom event entries and editor controls

A defining index/detail page may set `postType.event: true`. Its entries retain
`postTypeId` and their existing `custom-…` type index; they do not become the
shared `event` type. `event` is an independent standard post envelope with the
same dates, IANA timezone, location/virtual flag, registration/meeting URL,
capacity, status and `unpublishPastEvent` fields as regular events. The shared
normalizer computes UTC dates and `isPast`; custom event saves require valid
start/end dates, an end after the start, and location details for in-person
entries. Event fields are edited through Event Details, not inferred as text
fields from the page template. Turning the page's event option off removes the
event envelope on the next entry save; it does not rewrite existing records.

The existing scheduled publication guard and past-event job include custom
entries carrying event data, while preserving their custom type index. With
`unpublishPastEvent` enabled, publication at/after the end time is refused and
published past events are removed through the existing job. Standard posts
and regular events retain their existing publication behavior.

Both editors use the same Publishing panel in a dialog opened from the top
bar. It includes publication status, last-published date, Publish At,
Publish Now, Schedule Publish, clearing a schedule, and Unpublish. Event Details
uses a separate dialog; changes remain part of the unsaved entry until Save.
The standard editor retains its existing copied content/layout and history;
its list and content-first/right-details layout now align with custom entries.
No public renderer changes or content backfill are required.
