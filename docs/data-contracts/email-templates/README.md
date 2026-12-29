# Sign-in Link email template

Last verified: 2026-12-28, automatic sender selection and provisioning.

Every organization administrator sees a built-in **Sign-in Link** template
under **Organization → Email Templates**, even when branded delivery is
disabled. Opening the template reads the built-in default if an override is
absent. Saving an override writes `system/edge-sign-in-template:{orgId}`
through `edgeSignIn-template`. The callable enforces organization admin access
for reads and writes, and has no delete action.

The default has a plain-text part, an HTML part, and a sample code of
`123456`. Admins can change the subject, copy, logo, and styling. Keep
`{{signInLink}}` in both bodies, as the complete URL of an HTML anchor in
the HTML body. A custom code section uses `{{#signInCode}}`,
`{{signInCode}}`, and `{{/signInCode}}`. Templates without a code section
inherit the default code copy.

## Enable delivery for a Hub

Set these values for the Functions deployment.

- `EDGE_SIGN_IN_ORIGIN_ORGS` maps exact public HTTPS origins to organization
  IDs. For example, `{"https://example.com":"orgId","https://www.example.com":"orgId"}`.
  An absent or empty map leaves only the template callable enabled.
  A mapped origin cannot issue or redeem a sign-in for the old organization
  once the active published domain belongs to another organization.
- `EDGE_SIGN_IN_CODE_SECRET` is a Firebase Functions secret. Use a dedicated
  random value of at least 32 characters.
- `SENDGRID_API_KEY` and `SENDGRID_FROM_EMAIL` are the existing mail settings.
  `EDGE_SIGN_IN_FROM_NAME` can override the sender display name.

Deploy `edgeSignIn-template`, `edgeSignIn-send`, and `edgeSignIn-redeem`.
The Functions service account must be able to mint Firebase custom tokens.
Configure the mapped origins in Firebase Auth for accounts that use its
built-in email-link flow. Then enable `NUXT_PUBLIC_EDGE_SIGN_IN_ENABLED=true`
on the site's public renderer deployment.

`edgeSignIn-send` accepts `{ email, continueUrl, registrationCode?, includeCode? }`.
It scopes template and registration lookup to the organization configured for
the continuation origin. `edgeSignIn-redeem` accepts `{ email, proof }` or
`{ email, code }` and scopes the request to the mapped HTTP Origin.
The link is valid for 15 minutes. The code is valid for five minutes with
five incorrect attempts allowed. Redeeming either consumes the request.
First-time sign-in checks the existing site audience registration for the
mapped organization. Registered users retain their existing Firebase
account. Unverified and MFA-enabled accounts use the existing Firebase
email-action link. Site access still follows the renderer's existing checks.
The Firebase Auth emulator can return the link and code to test clients
without sending mail.

## Transactional email delivery

Super administrators configure **Organization Settings → Email Delivery**.
Ordinary organization administrators can edit the protected templates but
cannot change the delivery provider or send provider test emails.
The callable `emailDelivery-manage` supports `get`, `save`, `check`, and
`test` with an organization ID and an optional site ID for site actions.
A save writes `organizations/{orgId}.emailDelivery` and the server-owned
`system/email-delivery:{orgId}` in one batch. The server copy governs delivery.
It holds `provider` (sendgrid or cloudflare), `domain`, `fromAddress`, and
`fromName`. Existing organizations without a configured provider continue
to use SendGrid. A Hub can register the `emailDelivery-initializeOrganization`
trigger at its Functions entry point to start new organizations on
Cloudflare without choosing a domain or changing existing organizations.
`EDGE_EMAIL_NEW_ORG_CUTOFF` (UTC) makes the same default effective from the
organization's Firestore creation time, including before the trigger runs.
Cloudflare organizations never fall back to SendGrid.

For Cloudflare, choose a domain on a published site. The Hub checks the
domain registry and current publication. The sender must use
`notify.{domain}`. Save and **Check again** can provision the sending
subdomain and check DNS. **Send test email** prompts the super administrator
for one recipient and passes it to the callable as `recipient`. The
administrator's Firebase email verification and cached DNS status do not
gate the test. The Cloudflare account needs Email Sending
for arbitrary recipients, an active DNS zone and a publishing token with
zone lookup and Email Sending Write access for provisioning and sending.
The Hub reads `CF_ACCOUNT_ID` and `CLOUDFLARE_PAGES_API_TOKEN` server-side.
The Functions emulator skips Cloudflare requests.

Saving settings for an already connected, published site provisions its
sending subdomain in Hubs that register `emailDelivery-setupOnSiteSave`.
A new domain is eligible once publication connects it. Site publication
and domain connection retries also request provisioning. The first
eligible domain becomes the organization sender if none was selected.
In both Hub modes, only **Organization Settings → Email Delivery** exposes
sender controls. Site settings have no override. Legacy `useOrganizationEmail`
values do not affect provisioning or sender selection.
The Hub stores DNS status as diagnostic information; it is not an approval
or a prerequisite for sending. Sender selection still checks current
domain ownership. Moving a domain or unpublishing stops the old site
from using that sender. Existing DNS records are retained.

Invitations and internal form notifications use the organization sender.
Payment receipts and sign-in use the published site sender and then the
organization's Cloudflare sender. Cloudflare accepts or rejects the send.
If no connected sender exists, delivery fails without using another provider.
Existing delivery
records retain the legacy `sendgrid` field and include `provider` on success
where the response is stored.

The sign-in template supports `{{siteName}}` in the subject and body, plus
`{{siteLogo}}` and `{{siteColor}}` in the body. Published settings supply
the name, HTTPS logo and theme primary hex color. Missing logos are omitted.
Custom templates retain their existing copy. In addition to explicit
origins, a Cloudflare-enabled organization can use an active registered
HTTPS domain with published site membership enabled. Generic Hubs still
need the sign-in deployment settings above.

## Payment receipts

Every organization gets the same neutral **Payment Receipt** default.
Administrators use `paymentReceipt-template` to get or save subject, HTML and
text in `system/payment-receipt-template:{orgId}`. Both bodies require
`{{amountPaid}}`. Other available fields are `{{siteName}}`,
`{{description}}`, `{{paidAt}}` (UTC date), and `{{receiptNumber}}`.

Confirmed live paid events write the receipt alongside inventory and Inbox
confirmation. Paid content uses signed, account-bound Checkout events and
`invoice.payment_succeeded` for subscriptions. Subscribe existing Stripe
webhook endpoints to that event to cover renewals. Checkout and invoice
callbacks share the invoice ID when present. One-time payments use the
Checkout Session ID. Free, unpaid, failed, and sandbox orders skip buyer mail.

`cms-private-payment-receipts/{id}` is keyed by a digest of organization,
site and Stripe reference. It records the receipt number, amount in minor
units, currency, description, date, recipient, and delivery state.
`paymentReceipt-deliver` claims a pending record as sending before submission.
Acceptance records the provider and clears the recipient. Check provider
activity for records in review or stuck in sending before considering any
manual resend. Missing addresses are recorded as missing-email. This
workflow is independent of Stripe's own optional receipt emails.
