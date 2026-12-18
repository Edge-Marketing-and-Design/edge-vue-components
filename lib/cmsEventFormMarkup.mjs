import { renderTemplateAsync } from '@edgedev/template-engine'
import { eventFormSource } from './cmsEventRegistration.mjs'

const fieldName = element => String(element.getAttribute('name') || '').trim()
const text = value => String(value || '').replace(/\s+/g, ' ').trim()

export const registrationControlFields = (controls) => {
  const fields = []
  const ids = new Set()
  for (const element of controls) {
    const name = fieldName(element)
    const tag = element.tagName.toLowerCase()
    const type = tag === 'input' ? (element.getAttribute('type') || 'text').toLowerCase() : tag
    if (['hidden', 'submit', 'reset', 'button', 'image'].includes(type) || element.matches(':disabled, [hidden]') || element.closest('[aria-hidden="true"], [hidden], [data-cms-honeypot]'))
      continue
    if (!name)
      throw new Error('Give every registration input a name.')
    if (['file', 'password', 'radio'].includes(type) || element.multiple)
      throw new Error(`“${name}” needs a simple input, checkbox, or single-choice dropdown.`)
    const id = name.toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '')
    if (!id || id.length > 64 || ids.has(id))
      throw new Error('Registration input names must produce unique keys of up to 64 characters.')
    ids.add(id)
    const inputType = ['textarea', 'email', 'tel', 'select', 'checkbox'].includes(type) ? type : 'text'
    const label = text(element.getAttribute('aria-label') || Array.from(element.labels || [], label => label.textContent).join(' ') || element.getAttribute('placeholder') || name).slice(0, 80)
    const required = element.required || element.getAttribute('aria-required') === 'true' || ['true', 'yes', ''].includes(element.getAttribute('data-cms-required'))
    const options = inputType === 'select'
      ? Array.from(element.options).filter(option => !option.disabled && !option.closest('optgroup[disabled]')).map(option => option.value.trim()).filter(Boolean)
      : []
    if (inputType === 'select' && (!options.length || options.length > 30 || new Set(options).size !== options.length || options.some(option => option.length > 80)))
      throw new Error(`“${label}” needs 1–30 unique dropdown choices, up to 80 characters each.`)
    fields.push({ id, name, label, type: inputType, required, options })
  }
  if (!fields.length || fields.length > 20)
    throw new Error('Use 1–20 visible registration inputs.')
  return fields
}

export const renderEventFormMarkup = block =>
  renderTemplateAsync(block.template || block.content || '', block.values || {}, block.meta || {}, {
    templateVersion: block.templateVersion,
    schema: block.schema || {},
    dataSources: {},
    hydrateOptions: null,
  })

export const compileEventRegistrationForm = async (block) => {
  const html = await renderEventFormMarkup(block)
  const doc = new DOMParser().parseFromString(html, 'text/html')
  const forms = doc.querySelectorAll('form')
  if (forms.length !== 1)
    throw new Error('Use a block that renders exactly one form.')
  const fields = registrationControlFields(forms[0].querySelectorAll('input, textarea, select'))
  return { version: 1, source: eventFormSource(block), fields }
}
