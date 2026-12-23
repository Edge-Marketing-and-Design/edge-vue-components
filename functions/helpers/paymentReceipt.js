const { createHash } = require('node:crypto')
const defaults = require('../assets/payment-receipt.json')
const { sendEmail } = require('./emailDelivery')

const templateRef = (db, orgId) => db.collection('system').doc('payment-receipt-template:' + orgId)
const token = /{{\s*(\w+)\s*}}/g

function validateReceipt(input) {
  const fields = {}
  for (const [key, max] of Object.entries({ subject: 200, html: 50000, text: 10000 })) {
    const value = input?.[key]
    if (typeof value !== 'string' || !value.trim() || value.length > max || (key === 'subject' && /[\r\n]/.test(value)))
      throw new Error('Enter a valid receipt subject, HTML and plain-text body.')
    const unknown = value.replace(token, (match, name) => Object.hasOwn(defaults.sampleData, name) ? '' : match)
    if (unknown.includes('{{')) throw new Error('Use the receipt fields shown in Sample Data.')
    if (key !== 'subject' && !/{{\s*amountPaid\s*}}/.test(value))
      throw new Error('Include {{amountPaid}} in both receipt bodies.')
    fields[key] = value.trim()
  }
  return fields
}

async function getTemplate(db, orgId) {
  const override = (await templateRef(db, orgId).get()).data()
  return { ...defaults, ...validateReceipt(override || defaults) }
}

function renderReceipt(template, payment, siteName) {
  const currency = payment.currency.toUpperCase()
  const format = new Intl.NumberFormat('en-US', { style: 'currency', currency, currencyDisplay: 'code' })
  const digits = ['ISK', 'UGX'].includes(currency) ? 2 : format.resolvedOptions().maximumFractionDigits
  const fields = {
    siteName,
    amountPaid: format.format(payment.amount / 10 ** digits).replace(/\u00a0/g, ' '),
    description: payment.description,
    paidAt: new Date(payment.paidAt).toLocaleDateString('en-US', { dateStyle: 'long', timeZone: 'UTC' }),
    receiptNumber: payment.receiptNumber,
  }
  const escape = value => value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;').replaceAll("'", '&#39;')
  const render = (key) => template[key].replace(token, (_, name) => key === 'html' ? escape(fields[name]) : fields[name])
  return { subject: render('subject').replace(/[\r\n]/g, ' '), text: render('text'), html: render('html') }
}

function receiptRecord(db, { orgId, siteId, reference, email, amount, currency, description, paidAt }) {
  if (!reference || !Number.isSafeInteger(amount) || amount <= 0 || !/^[a-z]{3}$/i.test(currency || '')) return null
  const id = createHash('sha256').update(JSON.stringify([orgId, siteId, reference])).digest('hex')
  const recipient = String(email || '').trim()
  const ref = db.collection('cms-private-payment-receipts').doc(id)
  const data = {
    orgId, siteId, amount, currency, description, paidAt: paidAt || Date.now(),
    receiptNumber: id.slice(0, 12).toUpperCase(),
    status: /^[^\s@]+@[^\s@]+$/.test(recipient) ? 'pending' : 'missing-email',
    recipient,
  }
  return { ref, data }
}

async function queueContentReceipt(db, { orgId, siteId, event, object, metadata, audienceRef }) {
  if (!event.livemode) return
  const invoice = event.type === 'invoice.payment_succeeded'
  if (invoice ? object.status !== 'paid' : object.payment_status !== 'paid') return
  const invoiceId = typeof object.invoice === 'string' ? object.invoice : object.invoice?.id
  const reference = invoice ? object.id : invoiceId || object.id
  const email = object.customer_details?.email || object.customer_email || (await audienceRef.get()).data()?.email
  const record = receiptRecord(db, {
    orgId, siteId, reference, email,
    amount: invoice ? object.amount_paid : object.amount_total,
    currency: object.currency,
    description: metadata.stripePriceTitle || object.lines?.data?.[0]?.description || 'Paid access',
    paidAt: (object.status_transitions?.paid_at || event.created) * 1000,
  })
  if (!record) return
  await db.runTransaction(async tx => {
    if (!(await tx.get(record.ref)).exists) tx.set(record.ref, record.data)
  })
}

async function deliverReceipt(db, ref) {
  const payment = (await ref.get()).data()
  if (payment?.status !== 'pending') return
  const { orgId, siteId, recipient } = payment
  const org = db.collection('organizations').doc(orgId)
  const [template, published] = await Promise.all([getTemplate(db, orgId), org.collection('published-site-settings').doc(siteId).get()])
  const site = published.data()
  const name = site?.name || (await org.get()).data()?.name || 'Your purchase'
  const message = renderReceipt(template, payment, name)
  // A provider may accept a request before the response times out. Never resubmit an ambiguous send.
  const claimed = await db.runTransaction(async tx => {
    if ((await tx.get(ref)).data()?.status !== 'pending') return false
    tx.update(ref, { status: 'sending', attemptedAt: Date.now() })
    return true
  })
  if (!claimed) return
  try {
    const result = await sendEmail(db, { orgId, siteId, site, to: [recipient], ...message })
    await ref.update({ status: 'accepted', recipient: null, provider: result.provider, acceptedAt: Date.now() })
  }
  catch {
    await ref.update({ status: 'review' })
    throw new Error('Check provider activity for payment receipt ' + payment.receiptNumber)
  }
}

module.exports = { templateRef, getTemplate, validateReceipt, renderReceipt, receiptRecord, queueContentReceipt, deliverReceipt }
