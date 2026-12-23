// START EXTRA EDGE functions
const { kvMirrorRetryWorker } = require('./kv/kvRetryWorker')
exports.kvMirrorRetryWorker = kvMirrorRetryWorker
exports.cms = require('./cms')
exports.history = require('./history')
exports.registration = require('./stagedUserNotifications')
exports.edgeMedia = require('./edgeMedia')
exports.siteWebAnalytics = require('./siteWebAnalytics')
// Site Analytics dashboard: Cloudflare Web Analytics and zone traffic for a site hostname.
exports.siteAnalytics = require('./siteAnalytics')
exports.cmsFrontCache = require('./cmsFrontCache')
exports.cmsSiteReview = require('./cmsSiteReview')
exports.paymentReceipt = require('./paymentReceipt')
exports.emailDelivery = require('./emailDelivery')
exports.edgeSignIn = require('./edgeSignIn')
exports.listAgentContractNotes = require('./cmsAgentContractNotes').listAgentContractNotes
exports.setAgentContractNote = require('./cmsAgentContractNotes').setAgentContractNote
exports.clearAgentContractNote = require('./cmsAgentContractNotes').clearAgentContractNote
// The one-time upload links of cms_upload_media (local files).
exports.cmsAgentMediaUpload = require('./cmsAgentMedia').agentMediaUpload
// Publishes imported draft posts with their original dates (admins, batches of 50).
exports.cmsPublishImportedPosts = require('./cmsPostImport').publishImportedPosts
// END EXTRA EDGE functions
