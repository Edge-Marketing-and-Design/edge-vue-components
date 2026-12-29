---
name: edge-site-launch
description: Launch an Edge CMS site the same way every time - pre-launch checks on the draft site (setup standards, SEO, headings and alt text, links, forms, mobile, media, override components), the launch steps only a person does (real domain, DNS, publishing, Google Analytics, MyStats) with exact instructions, and post-launch checks on the live domain (HTTPS and forwarding, robots and sitemap, crawler rendering, Search Console indexing, analytics hits, Lighthouse mobile and desktop, field data, links and forms) - ending in a launch report and a scheduled search health watch kept with the site's files. Use when asked to launch, go live with, pre-launch check, or post-launch check a site in a Hub (emd-cms, clearwater-hub, iafsc-hub). Never publishes, changes DNS or domains, or edits emd-cms-front; it stops for the person at each launch step.
---

# Edge site launch

Every launch follows `launch-standards.json` in this skill's folder: a
person reads it as the checklist, you work from it as the plan. Three
stages; you stop only where a person must act.

Record every check in `importfiles/<site>/launch-results.json` as
`{ "<item id>": { "ok": true|false, "evidence": "<command and result>" } }`
(the workspace folder without a checkout), and evaluate it any time with:

```bash
node edge/skills/edge-site-setup/scripts/standards-report.mjs \
  --standards edge/skills/edge-site-launch/launch-standards.json \
  --readiness readiness.json --results importfiles/<site>/launch-results.json
```

## Tools

- The Hub's CMS tools (local server from a Hub checkout, or remote):
  `cms_site_readiness`, `cms_list_pages`, `cms_get_page`, `cms_preview_url`,
  `cms_override_component` (local).
- `chrome-devtools` (bundled with the edge-cms plugin,
  `chrome-devtools-mcp`): drives a local Chrome. `navigate_page`,
  `emulate` / `resize_page` for phone width, `evaluate_script`,
  `list_console_messages`, `list_network_requests`, `lighthouse_audit`
  (accessibility, best practices, SEO; it excludes performance) and
  `performance_start_trace` / `performance_stop_trace` /
  `performance_analyze_insight` for performance. For a Lighthouse
  performance score, `npx lighthouse@13.6.0 <url> --only-categories=performance
  --form-factor=mobile --output=json --quiet --chrome-flags="--headless=new"`.
  Needs Node 22 and a current Chrome.
- `scripts/crawl-links.mjs` (links) and `scripts/check-live.mjs` (HTTPS,
  forwarding, robots, sitemap) in this skill's folder.
- The `edge-search-health` skill's scripts: `crawler-render.mjs` (pages
  rendered as Googlebot, with robots.txt applied and failing requests) and
  `audit.mjs` (render plus Search Console, saved with history). Its setup
  section covers Playwright and Search Console access.
- The analytics MCP (`run_realtime_report`) when the property is connected.
- PageSpeed Insights API for field data, no key for occasional calls:
  `https://www.googleapis.com/pagespeedonline/v5/runPagespeed?url=<url>&strategy=mobile`
  (`loadingExperience`). A free key is only needed if keyless calls are
  rate-limited.

## 1. Pre-launch (the draft site)

1. **Setup standards** (`pre.setup`): run edge-site-setup's check (its
   section 3) and record the table. `site.placeholder-domain` is expected
   here.
2. **Readiness** (`pre.media`, `pre.blocks`, part of `pre.seo` and
   `pre.forms`): `cms_site_readiness`, saved as `readiness.json`. Fix
   errors through the operations (drafts), then run it again.
3. **SEO** (`pre.seo`): for every page, meta title about 30–60 characters
   and description about 70–160, none duplicated across pages; structured
   data valid with its tokens. Fix with `page.update`.
4. **Headings and alt text** (`pre.headings`): open each preview link
   (`cms_preview_url`) in `chrome-devtools`; `evaluate_script` counts
   `h1` (exactly one) and images without `alt`; or `lighthouse_audit` with
   accessibility. Fix values with `page.setValues`; markup issues are
   `block.draft`s the developer releases.
5. **Links** (`pre.links`): Hub previews render in the browser, so a plain
   request sees only the app shell. Open each page's preview link
   (`cms_preview_url`; links expire in 15 minutes) in `chrome-devtools`,
   save `document.documentElement.outerHTML` from `evaluate_script` to a
   file once the blocks have rendered, and run
   `node edge/skills/edge-site-launch/scripts/crawl-links.mjs --html
   home.html@<preview url> --html about.html@<preview url> ...`.
6. **Forms** (`pre.forms`): list every form (pages whose blocks have an
   `emailTo` field) with where it routes: its `emailTo`, else the site's
   contact email (sites-and-pages contract, recipient routing). A real test
   submission sends mail, so it uses the Hub's form test
   (`data.formTest: true`): the email goes to the signed-in developer, not
   the recipients, and nothing is recorded. The public form helper forwards
   the flag only after an `emd-cms-front` change (handed off 2026-11-04):
   then open each form's page at `?cms-form-test=1` in `chrome-devtools`,
   signed in on the site as a Hub developer, fill the form and submit; the
   response names `routedTo`, which must match the table. Until it ships, record the routing table as the evidence and list
   "submit each form once after launch and confirm with the recipient" as
   a person step.
7. **Mobile** (`pre.mobile`): each page at phone width (`cms_preview_url`
   with `viewport: "mobile"`, or `chrome-devtools` `emulate` at 390×844):
   `document.documentElement.scrollWidth <= innerWidth`, body text at least
   16px, tap targets at least 44px apart where it matters (navigation,
   buttons). Screenshot each.
8. **Overrides** (`pre.overrides`): readiness `deployedRenderer` for every
   override block; with a checkout, `cms_override_component` for each.
   A missing component blocks launch: hand it off for `emd-cms-front`.
9. **Crawler render** (`pre.crawler-render`): on the published-site
   preview host, one page per template (home, each collection's index and
   one detail page, the landing pages):
   `node edge/skills/edge-search-health/scripts/crawler-render.mjs --base
   https://<project>.pages.dev --preview-site <siteId> --pages /,...`.
   A page that breaks when its own requests fail will be dropped by
   Google as a Soft 404 even though its HTML passes every SEO check: it
   blocks launch; hand it off for `emd-cms-front`.

Stop when pre-launch is clean (or each open item has the developer's
decision), and report.

## 2. Launch (a person)

Give the person these steps, exactly, and wait for them to say each is
done; then verify what you can:

1. **Domain** (`launch.domain`): Hub > the site > Settings > Domains:
   replace `<site-slug>.test` with the real domain (base hostname, no www),
   set the canonical domain and apex forwarding, save, and publish the site
   settings. Verify: the draft site's `domains` (`firestore_get_document`),
   and readiness no longer reports `site.placeholder-domain`.
2. **DNS** (`launch.dns`): in Cloudflare, add the records the Hub's domain
   status shows for the domain; wait until the Hub shows it connected.
   Verify: `check-live.mjs` (section 3) once it resolves.
3. **Publish** (`launch.publish`): release the block drafts the site uses
   (Block Editor), then publish every page and the site settings.
   Verify: readiness has no `page.unpublished` or `block.unreleased`.
4. **Google Analytics** (`launch.analytics`): create or link the property
   and set its measurement id in the site settings if it wasn't set at
   setup (then publish the settings). If the site should have none, turn on
   "No Google Analytics" in the Tracking settings instead. Verify: the site
   settings' `trackingGoogleAnalytics`, and with the real domain set,
   readiness reports no `site.analytics-missing` or `site.analytics-id`. A
   `site.analytics-shared` note means another site uses the same ID: confirm
   it is meant.
5. **MyStats** (`launch.mystats`): set the site up in MyStats through the
   Claude session that works in the `EdgeMyStats` project. Record whether
   the person says it was done; you don't check it.

## 3. Post-launch (the live domain)

For an event registration rollout, confirm the event has its own Inbox
folder. Turn on **Sandbox mode** for the Stripe account (Organization Settings
→ Integrations → Payments) to verify that a cancelled or unpaid checkout
creates no submission, and that a verified payment appears once, marked
Sandbox. Only live payments generate buyer receipts. Check the organization's
Payment Receipt template and the site's sender before accepting payments.
For subscriptions, include `invoice.payment_succeeded` on the Stripe webhook.
Sandbox orders don't use up live tickets. Sandbox mode applies to
every published event on that account, so confirm it is off before launch.
On renderers supporting hosted sandbox preview, test the published event's
actual detail path on the Pages preview host. Only an eligible paid event
using sandbox credentials should allow checkout there. Verify the button
stays disabled for live connections. Editor samples cannot test payments.
Test the configured ticket limits with a multi-ticket order and a second
buyer. An abandoned draft releases its seats after 15 minutes; after a
Checkout Session is attached, verify that only Stripe's final outcome
settles the hold, even if the timer has ended. If
the event collects attendee details, verify that the confirmed order
shows one group of answers per ticket in the Inbox.
The standard Contact Form test does not test payment fulfillment.
Test one event under a folder: Stripe must return to the confirmation
step beneath that event's own URL, not to a site-root registration page.

1. **HTTPS and forwarding** (`post.https`, `post.robots-sitemap`):
   `node edge/skills/edge-site-launch/scripts/check-live.mjs --domain
   <domain>` (add `--canonical <domain>` when the apex is canonical).
2. **Crawler render and Search Console** (`post.crawler-render`,
   `post.search-console`): `node edge/skills/edge-search-health/scripts/audit.mjs
   --host <canonical host> --launch-date <today>`. On launch day Google
   has usually not crawled the pages ("not crawled yet" is fine); the
   sitemap must be submitted (a person step in Search Console > Sitemaps
   if it isn't) and the render must pass. Without Search Console access,
   record that and give the person `reference/search-console-setup.md`
   from that skill.
3. **Watch** (`post.watch`): with the person's yes, schedule the audit at
   3, 7, 14 and 30 days and weekly (edge-search-health, "Watch window and
   weekly audit"). A site that drops out of Google shows it within days;
   this is how it gets noticed.
4. **Analytics** (`post.analytics`): open the site in `chrome-devtools`,
   then `run_realtime_report` for the property: at least one active user.
   Without the analytics MCP, say so and ask the person to look at the
   Realtime report.
5. **Lighthouse** (`post.lighthouse`): the home page and the key pages (a
   page per template), mobile and desktop: `lighthouse_audit` for
   accessibility, best practices and SEO, and the performance score with
   the trace tools or `npx lighthouse`. Record each score and the failing
   audits.
6. **Field data** (`post.field-data`): real-user Core Web Vitals,
   `node edge/skills/edge-search-health/scripts/web-vitals.mjs --host
   <host>` (needs the Chrome UX Report key; else PageSpeed Insights for the
   home page). A new site usually has none yet: record that; the scheduled
   audits pick it up once there is traffic.
7. **Links and forms again** (`post.links-forms`):
   `crawl-links.mjs --start https://<host>/`, and the form tests (or the
   person's test submissions).
8. **Report** (`post.report`): `importfiles/<site>/launch-report.md` with
   the date, the standards table, each check's evidence and scores, the
   person steps and who did them, MyStats, the scheduled search health
   tasks, and what is still open. Keep
   `launch-results.json` beside it so a later re-check can compare.

## Optional transactional email delivery

For organizations using Cloudflare delivery, confirm the first published
domain is the intended visitor sender. Publishing requests the corresponding
`notify` subdomain. Sign-ins and receipts use the connected site sender
automatically or fall back to the organization sender. Both Hub modes
manage delivery only in **Organization Settings → Email Delivery**.
EMD also provisions the sender when settings
are saved for an already connected domain. DNS status is diagnostic, not a
manual activation step; **Send test email** lets a super administrator enter
one address and submits real mail to it through Cloudflare.

## Optional frontend cache integration

Ordinary site publication does not enable outer HTML caching. If the developer
explicitly includes it in a launch, use
`edge/docs/engineering/front-cache-publication.md` as the operator checklist:
verify public receipt replay, the completed site checkpoint, every bootstrap
batch and acknowledgement, authoritative version coverage, and real managed
HIT/purge behavior in staging. Keep fills disabled until all gates pass.
Unverified collection projections or unsupported renderer/provider sources are
incomplete, not healthy. A prelaunch 404 preserves queued delivery; it does not
prove invalidation works. Configuration, secrets and activation are person steps,
not actions this skill takes. Do not opt additional frontends into a rollout.
Each Hub supplies its own server-only `HUB_INVALIDATION_URL` and
`HUB_INVALIDATION_SECRET`; never copy another Hub's values into a block, public
config or tracked environment file. These values alone do not enable delivery:
the per-site registry and delivery mode must also be approved/configured.
Existing public receipts can be replayed with the operator-only
`edge/scripts/backfill-front-cache.cjs` (explicit site allowlist; dry-run by
default). Queueing it is not proof of completion: verify committed receipts and
receiver acknowledgements. It replays already-published projections, not drafts.
For delivery checks, inspect pending/blocked streams and acknowledgement progress.
The scheduled drain checks up to three destinations concurrently and skips an
already-queued matching bootstrap; an idle execution can still take database
round trips. Duration alone does not prove a delivery failure.
Automatic Worker routing is a separate server deployment opt-in:
`CMS_CACHE_ROUTING_ENABLED=true` and `CMS_CACHE_WORKER`, using the deployment's
existing Pages project. It can register newly published sites with the existing
notification outbox; no new frontend registration endpoint is required. Follow
`edge/docs/engineering/cache-worker-routing.md`: wait for published pointers,
bootstrap/purge ACKs, active Pages and proxied managed-zone DNS before attaching
routes. Missing routing readiness leaves the website on Pages. Routing status
is separate from Pages connectivity; this flag does not enable HTML cache fills.
Provider permissions and live warm-cache/cleanup behavior still need a person-led
deployment check; local unit tests are not evidence of a successful live launch.

## Internal-to-client review handoff

When the Hub and renderer support Site Review archive, archive active internal
feedback in the Hub after checking the revised published preview. Verify the
same review link shows no internal feedback in a fresh browser session before
sharing it. Archive keeps history; do not use the legacy destructive Clear
Comments action as a substitute. Keep sample dev feedback out of live reviews.
An organization admin enables **Put site in review mode** under **Site
settings → General**. Use **Site Review** in the site header for site-wide archive and feedback grouped
by page. In the Hub page toolbar, choose **Review** to
see feedback at its original position on the rendered page.

## Do not

- Publish, release, change domains, DNS or site settings that change live
  routing, or ask the tools to.
- Submit a real form without the form test flag before launch.
- Edit `emd-cms-front` or another repository; write a handoff note.
- Commit, push or deploy unless the developer asks.
