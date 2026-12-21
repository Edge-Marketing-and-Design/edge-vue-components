# Posts contract (verified against emd-cms `functions/cms.js` onPostWritten and `edge/components/cms/init_blocks/`, 2026-09-18)

- Published posts live at `organizations/{orgId}/sites/{siteId}/published_posts/{postId}` and are mirrored to KV as collection `posts` with `uniqueKey: "{orgId}:{siteId}"`.
- Indexed (usable in `queryItems`): `name` (slug), `tags` (one key per tag), `type` (`post` | `event` | a custom post type's `custom-...` key), month buckets, event start/end/isPast.
- Each `queryItems` key is a separate KV lookup and the results are unioned (OR). Put the narrowest key in `queryItems` (the slug on a detail page) and narrow further with `query` rules (AND), e.g. `type`. Never pair `type` with `name` in `queryItems`: the type lookup returns every post of that type.
- Metadata (available to lists without `canonical: true`): `title`, `blurb`, `name`, `type`, `featuredImage` (single URL), `doc_created_at` (publish time in milliseconds), `tags`, `event.{startAt,endAt,isPast,locationName}`.
- Hub editor fields: Title (required), Name = slug (generated, editable), Preview text (optional in the Hub editor, max 250 chars; older blurbs are capped at 250 in list metadata), Featured Image (media manager), Publish At (sets `publishedAt`; `doc_created_at` follows it), Tags (free multi-select), Post Type, and a block-based body stored as `content` + `structure` for copied-layout posts. Add New opens Post Details before the page-defined entry editor.

## Listing source

```json
{ "posts": { "type": "collection", "path": "posts", "uniqueKey": "{orgId}:{siteId}",
  "query": [{ "field": "type", "operator": "==", "value": "post" }],
  "order": [{ "field": "doc_created_at", "direction": "desc" }], "limit": 12, "value": [] } }
```

Template: `{{#for post in source("posts")}} ... {{ post.title }} {{ post.blurb }} {{ date(post.doc_created_at) }} <a href="{{ basePath }}/{{ post.name }}"> ... {{/for}}` with a `{{ loading }}` skeleton and a `{{ loaded }}` wrapper. `date()` accepts millisecond timestamps.

## Detail source (post template blocks, `type: ["Post"]`)

```json
{ "postDoc": { "type": "collection", "path": "posts", "uniqueKey": "{orgId}:{siteId}",
  "queryItems": { "name": "{routeLastSegment}" }, "order": [], "limit": 1, "value": [] } }
```

Header: `{{#for post in source("postDoc")}} <h1>{{ post.title }}</h1> ... {{/for}}`.
Body: `{{#for post in source("postDoc")}}{{{#renderBlocks {"field":"post"} }}}{{/for}}` renders the post's own rows. Authors build articles from Post-typed blocks (rich text, callouts, FAQ); the body block itself never contains article text.

Edit listing metadata from Post Details. Invalid post-type page drafts keep
their unpublished badge and remain accessible in preview and history;
publishing still reports the validation error. Publish the defining
index/detail page first. In the entry editor, **Publish Now** uses the
current time; the date picker is for **Schedule Publish**.
For new posts, enable a post type on
an index/detail page and choose Post or Event. Only enabled pages get a
content tab; there is no standalone Posts tab. Draft `postType.legacyPostIds`
can list existing copied-layout entries in that tab without converting them
or changing public URLs. Test all index and detail routes before publishing
the conversion. Use Event Details → Registration to set the method, questions
for the current event, and ticket settings. Free registration has a
**Tickets** tab with a required total capacity and no payment settings.
Pricing is not a form field: for paid registration, use **Tickets & Pricing**
to enter one amount with a total ticket limit or
named tiers with amounts and individual limits. No Stripe catalog product
or price is selected. Choose **Per order** or **Per attendee** for each
question. On the detail layout, use a normal block with the
`data-cms-registration` helper hooks and the site's own styling. Do not use
contact-form hooks for registration. Read `cms_contract` kind `blocks`,
section **Event registration helper** for the authoring example; place with
`area: "post"` and leave `useForCustomPost` off. The renderer reads `eventRegistration.fields` from
the canonical post; it is not index metadata and is not a generic custom field.
External registration links remain valid. Do not
render a normal contact form as a paid registration or infer payment from
a redirect. Free and paid event forms need the renderer integration in the
Hub's event registration handoff.

## Page setup

A post-enabled page has two arrangements: page content (listing at `/route`) and the post template (detail at `/route/<slug>`). Chrome blocks placed on posts must be `type: ["Page", "Post"]`.

## Tables inside a richtext article

Values-only custom posts still reject post.placeBlock. For richtext article
fields, the supported editor can embed static CMS block snapshots alongside
prose while preserving the string-valued field and its post-type schema.
Table array inputs remain editable through the embedded block's normal field
editor. Use the shared cmsEmbeddedBlocks helpers for agent replacements and
post.update fields.values for the existing article field. The blocks contract
owns the encoded snapshot shape and limits. These are local article copies,
not synced library placements. Deploy the preserving Hub editor before
migrating stored articles; the public renderer needs only the saved HTML.
