# Hub Site Review and archive

Organization admins (including root admins) can choose **Put site in review
mode** in **Site settings → General**. This applies immediately and does not
publish anything. New and existing sites without a saved choice are off.
The callable stores the switch separately from the site's editable and
published documents, and checks it before granting feedback access.

When enabled, **Site Review** in the site header shows feedback from all
accessible published pages in an inbox grouped by page, with independent pagination. Click an
active discussion to open the CMS page in Published review and focus the
original pin. Resolve, reopen, and archive an individual thread in that
preview. Archived feedback stays in the inbox as history. **Archive all
active feedback** is the separate, confirmed site-wide operation. The page
editor's **Draft / Published / Review** control changes only the view, not
the working document or what's live. **Review** shows the published page
with the renderer's Live Review, All Comments, discussions, and original pins.
Turning the switch off hides both entry points and does not clear feedback or
invalidate existing standalone review links. While the site is in review
mode, **Published Site Preview** copies a link with `comments=true`.
On site page routes the preview fills the space beneath the Hub toolbars.
Only the draft canvas or published iframe scrolls; the shell stays fixed.
The Hub validates the iframe window, origin, site, route, page and frame ID
before forwarding replies or archive requests. It never sends credentials or
the standalone admin code. The local bridge uses real Firebase permissions.

## Scoped archive and resolve

Single-thread archive is a distinct action; it requires a valid note ID and
a successful active-thread lookup on the authorized page before forwarding
the request. Enable `CMS_SITE_REVIEW_THREAD_ARCHIVE_ENABLED=true` only after
the configured deployed renderer strictly supports the note-scoped archive
body. Older renderers could ignore an extra note ID and archive the whole
site. The iframe shows archive only when both scopes are authorized. Resolve
and Reopen keep the thread active and are independently authorized.

## Permanent purge

**Purge all comments** is a separate action in the site-wide inbox, above
both Active and Archived. The dialog names the site and requires typing
`PURGE ALL COMMENTS`. The callable checks exact organization-admin or root
admin access and the published site. Purging is not available to the iframe
or the standalone preview, and it never falls back to Archive.

Before enabling it in production, verify renderer migration `0006_purge.sql`
and the deployed endpoint against a disposable site. Set
`CMS_SITE_REVIEW_PURGE_ENABLED=true` on the Hub server. Purge uses the
existing server-only archive credential, distinct from the read credential.
In local dev, pass `--purge-site <orgId>/<siteId>` to the bridge to opt in
for one site. It verifies that the renderer accepts the archive credential
with an empty request before allowing a purge. Use `?siteReviewDemo=1` on a
review-enabled site to test the complete flow on sample feedback only.

The Hub persists the renderer request UUID before sending it; retries after a
timeout or restart use that same UUID and authenticated actor. The inbox
waits as instructed between pending responses and offers **Resume purge**
after interruption. It reports deletion counts only after the renderer
confirms completion. Feedback created after the original purge snapshot is
not deleted by retries.

The Hub passes the persisted element identity, selector, page/block IDs,
relative coordinates and viewport to the shared renderer overlay. Acceptance
case: EMRC's Request A Quote comment sits on the button at the same relative
click point in both previews, not on the next block.

For Site Review in local Hub dev on port 3000, start
`CMS_SITE_REVIEW_FULL_ENABLED=true node edge/scripts/dev-site-review.cjs <firebase-project-id>` with Application
Default Credentials and the ignored `functions/.env.local` settings.
The bridge listens on loopback only, verifies Firebase ID tokens, applies
the same org/site/page checks. Eligible users can join the real live room,
add pins, and post replies; these are shared with the front-end review.
To allow admin moderation of real feedback, set
`CMS_SITE_REVIEW_THREAD_ARCHIVE_ENABLED=true` as well and pass
`--moderate-site <siteId>` after the Firebase project ID. This opts one site
into Resolve/Reopen, discussion archive, and confirmed site-wide archive;
it still requires an authorized Hub admin, and it changes real feedback.

The page editor owns the admin workflow: Active feedback, Archived feedback,
expand replies, and confirm a site-wide archive. Archive is not completion or
deletion. No publishing or AI edits are included.

## Try it in dev

Open the EMRC homepage in the local EMD Hub and choose **Review** in the
page toolbar. Click the Request A Quote pin and check its position
and discussion against the standalone preview. Switch back to **Draft** to
check that any draft work is still there.

To test admin mode without changing live feedback, add `?siteReviewDemo=1` to
the editor URL, then choose **Review** in the page toolbar. The embedded
renderer should show **Admin access enabled** automatically. Use **View All
Comments** to find the sample thread and test Resolve, Reopen, and Archive.
The iframe sample resets on reload. The site-wide Site Review inbox has its
own archive demo stored per site and browser tab. Neither writes to the renderer.

## Renderer contract

The Hub callable `cmsSiteReview-access` checks sign-in, matching UID, and
site/page read access. Site-wide archive additionally requires organization
assignment (admin) permission. It resolves the published pathname itself.
Server settings: `CMS_SITE_REVIEW_ORIGIN`, `CMS_SITE_REVIEW_READ_TOKEN`,
`CMS_SITE_REVIEW_ARCHIVE_TOKEN`. Never configure tokens as public Nuxt settings.
Set `CMS_SITE_REVIEW_FULL_ENABLED=true` only with a compatible renderer to
enable site-wide feedback, Live Review, Resolve/Reopen, and posting for
authorized users. Site-wide reads and presence require read access to the
site's page collection; posting requires page write permission. The iframe
can send text and image uploads, but cannot display saved attachment images
until a short-lived, authorized delivery route is available.

The comments and replies GET endpoints accept `view=active|archived`. The Hub
omits `path` if no published menu path is available, leaving page-ID matching
in place. `POST /api/hub/site-review/archive` uses a separate credential and
accepts `{orgId,siteId,actorUid}` for site-wide archive, plus `noteId` for
single-discussion archive on compatible renderers. The renderer returns
`{archivedCount}` after persisting the archive. The Hub never calls the
clear/delete endpoint. Archived feedback stays in history and is excluded
from the ordinary preview; no new round link is needed.

For production acceptance, test against the actual renderer before deploying
the Hub integration: archive the internal feedback, open the same review link
in a fresh client session, check there is no old feedback, then add a new note
and verify that it is visible. Verify Hub history still includes the originals.
