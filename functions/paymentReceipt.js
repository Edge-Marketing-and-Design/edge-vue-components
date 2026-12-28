const { db, onCall, onDocumentCreated, HttpsError } = require('./config')
const { templateRef, getTemplate, validateReceipt, deliverReceipt } = require('./helpers/paymentReceipt')

exports.template = onCall(async (request) => {
  const { orgId, action, template } = request.data || {}
  const uid = request.auth?.uid
  if (!uid)
    throw new HttpsError('unauthenticated', 'Sign in to manage payment receipts.')
  if (request.data?.uid !== uid || typeof orgId !== 'string' || !/^[\w-]{1,128}$/.test(orgId))
    throw new HttpsError('permission-denied', 'Organization administrator access is required.')
  const user = (await db.doc('users/' + uid).get()).data()
  const scopes = ['-', 'organizations-' + orgId, 'organizations-organizations-' + orgId]
  if (!Object.values(user?.roles || {}).some(role => role?.role === 'admin' && scopes.includes(role.collectionPath)))
    throw new HttpsError('permission-denied', 'Organization administrator access is required.')
  if (action === 'get') return getTemplate(db, orgId)
  if (action !== 'save') throw new HttpsError('invalid-argument', 'Choose a template action.')
  let fields
  try {
    fields = validateReceipt(template)
  }
  catch (error) {
    throw new HttpsError('invalid-argument', error.message)
  }
  await templateRef(db, orgId).set({ ...fields, uid, last_updated: Date.now() })
  return getTemplate(db, orgId)
})

exports.deliver = onDocumentCreated({
  document: 'cms-private-payment-receipts/{receiptId}',
  retry: true,
}, async event => {
  if (process.env.FUNCTIONS_EMULATOR !== 'true' && event.data)
    await deliverReceipt(db, event.data.ref)
})
