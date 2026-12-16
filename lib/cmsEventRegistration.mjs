export const EVENT_REGISTRATION_FIELD_TYPES = [
  { id: 'text', label: 'Short text' },
  { id: 'textarea', label: 'Long text' },
  { id: 'email', label: 'Email' },
  { id: 'tel', label: 'Phone' },
  { id: 'select', label: 'Dropdown' },
  { id: 'checkbox', label: 'Checkbox' },
]

export const isEventRegistrationBlock = block => block?.eventRegistrationForm?.version === 1
export const eventRegistrationBlocks = blocks => (Array.isArray(blocks) ? blocks : []).filter(isEventRegistrationBlock)

export const eventFormSource = (block) => {
  const source = JSON.stringify([block.template || block.content || '', block.values || {}, block.schema || {}], (_, value) =>
    value && typeof value === 'object' && !Array.isArray(value)
      ? Object.fromEntries(Object.keys(value).sort().map(key => [key, value[key]]))
      : value,
  )
  let hash = 2166136261
  for (let index = 0; index < source.length; index++)
    hash = Math.imul(hash ^ source.charCodeAt(index), 16777619)
  return (hash >>> 0).toString(16)
}

export const eventFormPreviewSelection = (blocks, publishedBlocks) => {
  const forms = eventRegistrationBlocks(blocks)
  if (forms.length !== 1)
    return { block: null, count: forms.length, problem: forms.length ? 'Mark only one form for event registration on the detail layout.' : 'No form is marked for event registration on the detail layout.' }
  const [block] = forms
  const published = eventRegistrationBlocks(publishedBlocks)
  const source = eventFormSource(block)
  const stale = block.eventRegistrationForm.source !== source
  const unpublished = published.length !== 1 || published[0].id !== block.id || published[0].eventRegistrationForm.source !== source || eventFormSource(published[0]) !== source
  return { block, count: 1, problem: stale ? 'The form has changed since its registration fields were saved.' : '', unpublished }
}

export const registrationBlockConfig = (config, blocks) => {
  const forms = eventRegistrationBlocks(blocks)
  if (forms.length > 1)
    throw new Error('Mark only one form as the event registration form on the detail layout.')
  if (!forms.length)
    return config
  const form = forms[0]
  if (form.eventRegistrationForm.source !== eventFormSource(form))
    throw new Error('The registration form changed. Save its block again and publish the detail layout.')
  return { ...config, fields: form.eventRegistrationForm.fields }
}

export const eventRegistrationDefaults = (value, legacyUrl = '') => ({
  mode: ['none', 'external', 'free', 'paid'].includes(value?.mode) ? value.mode : (legacyUrl ? 'external' : 'none'),
  url: typeof value?.url === 'string' ? value.url : (legacyUrl || ''),
  fields: Array.isArray(value?.fields) ? value.fields : [],
  connectionId: typeof value?.connectionId === 'string' ? value.connectionId : '',
  priceId: typeof value?.priceId === 'string' ? value.priceId : '',
})

export const eventRegistrationProblem = (post, publishedDetailPage) => {
  if (post?.type !== 'event' && !(post?.postTypeId && post?.event))
    return ''
  let config = eventRegistrationDefaults(post.eventRegistration, post.event?.registrationUrl)
  if (config.mode === 'external' && !/^https?:\/\/[^\s]+$/i.test(config.url.trim()))
    return 'Enter a valid external registration URL.'
  if (!['free', 'paid'].includes(config.mode))
    return ''
  if (post.restrictionRuleId)
    return 'Use an external registration link for events with restricted access.'
  try {
    config = registrationBlockConfig(config, post.postTypeId ? publishedDetailPage?.postContent : post.content)
  }
  catch (error) {
    return error.message
  }
  if (!Array.isArray(config.fields) || !config.fields.length || config.fields.length > 20)
    return 'Publish a detail layout with one form marked for event registration and 1–20 registration fields.'
  const ids = new Set()
  for (const field of config.fields) {
    if (!/^[a-z0-9_-]{1,64}$/i.test(field?.id || '') || ids.has(field.id))
      return 'Registration field IDs must be unique.'
    ids.add(field.id)
    if (!String(field.label || '').trim() || field.label.length > 80 || !EVENT_REGISTRATION_FIELD_TYPES.some(type => type.id === field.type))
      return 'Give each registration field a label and a supported input type.'
    if (field.type === 'select') {
      const options = (Array.isArray(field.options) ? field.options : []).map(value => String(value).trim()).filter(Boolean)
      if (!options.length || options.length > 30 || new Set(options).size !== options.length || options.some(value => value.length > 80))
        return 'Dropdown fields need 1–30 unique choices, with one choice per line.'
    }
  }
  if (config.mode === 'paid' && (!config.connectionId || !config.priceId))
    return 'Select a Stripe connection and a one-time price for paid registration.'
  return ''
}
