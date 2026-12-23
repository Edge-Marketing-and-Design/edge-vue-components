const defaultTemplate = require('../assets/edge-sign-in-link.json')

const brandingPattern = /\{\{\s*(siteName|siteLogo|siteColor)\s*\}\}/g
const token = '{{signInLink}}'
const tokenPattern = /\{\{\s*signInLink\s*\}\}/g
const placeholderValue = /^\{\{\s*signInLink\s*\}\}$/
const codePattern = /\{\{\s*signInCode\s*\}\}/g
const codeSectionPattern = /\{\{\s*#signInCode\s*\}\}([\s\S]*?)\{\{\s*\/signInCode\s*\}\}/g
const hiddenMarkupPattern = /<!--[\s\S]*?-->|<(script|style|textarea|title)\b[^>]*>[\s\S]*?<\/\1\s*>/gi
const tagPattern = /<[a-z/][\w:-]*(?:[^"'<>]|"[^"]*"|'[^']*')*>/gi

function withCodeSection(body, defaultBody, html = false) {
  if (!body.includes('signInCode'))
    return body + '\n\n' + [...defaultBody.matchAll(codeSectionPattern)][0][0]
  const sections = [...body.matchAll(codeSectionPattern)]
  if (sections.length !== 1 || (sections[0][1].match(codePattern) || []).length !== 1
    || sections[0][1].replace(codePattern, '').includes('{{')
    || body.replace(codeSectionPattern, '').includes('signInCode'))
    throw new Error('Include {{signInCode}} once inside the optional sign-in code section.')
  if (html && !sections[0][1].replace(hiddenMarkupPattern, '').replace(tagPattern, '').match(codePattern))
    throw new Error('Show {{signInCode}} as visible text in the HTML email.')
  return body
}

function hasSignInAnchor(html) {
  const visibleMarkup = html.replace(hiddenMarkupPattern, '')
  return [...visibleMarkup.matchAll(tagPattern)].some(([tag]) => {
    if (!/^<a\s/i.test(tag))
      return false
    const attributes = /([^\s=<>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>]+)))?/g
    const hrefs = [...tag.slice(2, -1).matchAll(attributes)].filter(([, name]) => name.toLowerCase() === 'href')
    return hrefs.length === 1 && placeholderValue.test(hrefs[0][2] ?? hrefs[0][3] ?? '')
  })
}

function validateTemplate(template, fallback = defaultTemplate) {
  const { subject, html: inputHtml, text: inputText } = template || {}
  if (typeof subject !== 'string' || !subject.trim() || subject.length > 200 || /[\r\n{}]/.test(subject.replaceAll('{{siteName}}', '')))
    throw new Error('Enter a subject of 1 to 200 characters.')
  if (typeof inputHtml !== 'string' || inputHtml.length > 50000 || typeof inputText !== 'string' || inputText.length > 10000)
    throw new Error('Enter an HTML body and a plain-text body within the size limits.')
  const html = withCodeSection(inputHtml, fallback.html, true)
  const text = withCodeSection(inputText, fallback.text)
  const linkHtml = html.replace(codeSectionPattern, '')
  const linkText = text.replace(codeSectionPattern, '')
  if ([linkHtml, linkText].some(body => body.replace(brandingPattern, '').replace(tokenPattern, '').includes('{{')))
    throw new Error('Use the sign-in and site branding placeholders from Sample Data.')
  if ((linkHtml.match(tokenPattern) || []).length !== 1 || !hasSignInAnchor(linkHtml))
    throw new Error(`Use ${token} once as the complete href of the sign-in button in HTML.`)
  if ((linkText.match(tokenPattern) || []).length !== 1 || /\{\{\{/.test(linkText))
    throw new Error(`Include ${token} once in the plain-text body.`)
  return { subject: subject.trim(), html, text }
}

const escapeHtml = value => value.replace(/[&<>"']/g, char => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
})[char])

function renderTemplate(template, link, code = '', branding = template.sampleData || defaultTemplate.sampleData) {
  const brand = (body, html = false) => body.replace(brandingPattern, (_, key) =>
    html ? escapeHtml(branding[key] || '') : branding[key] || '')
  const markup = branding.siteLogo ? template.html : template.html.replace(/<img\b[^>]*\{\{siteLogo\}\}[^>]*>/gi, '')
  const renderCode = body => body.replace(codeSectionPattern, (_, copy) => code ? copy.replace(codePattern, () => code) : '')
  return {
    subject: brand(template.subject),
    html: brand(renderCode(markup).replace(tokenPattern, () => escapeHtml(link)), true),
    text: brand(renderCode(template.text).replace(tokenPattern, () => link)),
  }
}

function resolveContinueUrl(value, configuredOrigins, emulator) {
  if (typeof value !== 'string' || value.length > 2048)
    return null
  const allowed = configuredOrigins
  try {
    const url = new URL(value)
    const localEmulator = emulator && url.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(url.hostname)
    if (url.username || url.password || (!localEmulator && (url.protocol !== 'https:' || !allowed.includes(url.origin))))
      return null
    return url.href
  }
  catch {
    return null
  }
}

module.exports = { defaultTemplate, renderTemplate, resolveContinueUrl, validateTemplate }
