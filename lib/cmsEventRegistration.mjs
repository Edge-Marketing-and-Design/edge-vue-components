export const EVENT_REGISTRATION_FIELD_TYPES = [
  { id: 'text', label: 'Short text' },
  { id: 'textarea', label: 'Long text' },
  { id: 'email', label: 'Email' },
  { id: 'tel', label: 'Phone' },
  { id: 'select', label: 'Dropdown' },
  { id: 'checkbox', label: 'Checkbox' },
]

const ticketMinimum = { usd: 50, cad: 50, eur: 50, gbp: 30 }
export const EVENT_TICKET_CURRENCIES = Object.keys(ticketMinimum).map(id => ({ id, label: id.toUpperCase() }))
const validTicketCurrency = value => typeof value === 'string' && Object.hasOwn(ticketMinimum, value)
export const ticketAmountMinor = (value, currency, allowFree = false) => {
  if (!validTicketCurrency(currency) || typeof value !== 'string' || !/^(?:\d{1,5}(?:\.\d{0,2})?|\.\d{1,2})$/.test(value.trim()))
    return null
  const [whole, decimal = ''] = value.trim().split('.')
  const minor = Number(whole) * 100 + Number(decimal.padEnd(2, '0'))
  return (minor >= ticketMinimum[currency] || (allowFree && minor === 0)) ? minor : null
}

export const registrationStarterFields = () => [
  { id: 'name', label: 'Full name', type: 'text', scope: 'order', required: true, options: [] },
  { id: 'email', label: 'Email address', type: 'email', scope: 'order', required: true, options: [] },
]

export const registrationFieldProblem = (field) => {
  if (!String(field?.label || '').trim() || String(field.label).length > 80)
    return 'Enter a field label of up to 80 characters.'
  if (!EVENT_REGISTRATION_FIELD_TYPES.some(type => type.id === field.type))
    return 'Choose a supported field type.'
  if (field.scope !== undefined && !['order', 'attendee'].includes(field.scope))
    return 'Choose whether to ask per order or per attendee.'
  if (field.type === 'select') {
    const options = (Array.isArray(field.options) ? field.options : []).map(value => String(value).trim()).filter(Boolean)
    if (!options.length || options.length > 30 || new Set(options).size !== options.length || options.some(value => value.length > 80))
      return 'Dropdown fields need 1–30 unique choices, with one choice per line.'
  }
  return ''
}

export const eventRegistrationDefaults = (value, legacyUrl = '') => ({
  mode: ['none', 'external', 'free', 'paid'].includes(value?.mode) ? value.mode : (legacyUrl ? 'external' : 'none'),
  url: typeof value?.url === 'string' ? value.url : (legacyUrl || ''),
  fields: Array.isArray(value?.fields) ? value.fields : [],
  connectionId: typeof value?.connectionId === 'string' ? value.connectionId : '',
  currency: typeof value?.currency === 'string' ? value.currency : (value?.currency === undefined ? 'usd' : ''),
  amount: typeof value?.amount === 'string' ? value.amount : '',
  pricingMode: value?.pricingMode === 'tiered' ? 'tiered' : 'single',
  maxTickets: Number.isSafeInteger(value?.maxTickets) ? value.maxTickets : null,
  tiers: Array.isArray(value?.tiers) ? value.tiers.map(tier => ({
    id: tier?.id, label: tier?.label || '', amount: typeof tier?.amount === 'string' ? tier.amount : '', maxTickets: tier?.maxTickets ?? null,
  })) : [],
})

export const validTicketLimit = value => Number.isSafeInteger(value) && value >= 1 && value <= 100000

export const registrationTierProblem = (tier, others = [], currency = 'usd') => {
  const label = String(tier?.label || '').trim()
  if (!label || label.length > 80 || others.some(other => String(other?.label || '').trim().toLowerCase() === label.toLowerCase()))
    return 'Give each ticket tier a unique name (up to 80 characters).'
  if (ticketAmountMinor(tier.amount, currency, true) === null)
    return 'Enter a valid price for each tier, or 0 for a free tier.'
  if (!validTicketLimit(tier.maxTickets))
    return 'Enter a ticket limit from 1 to 100,000 for each tier.'
  return ''
}

export const eventRegistrationProblem = (post) => {
  if (post?.type !== 'event' && !(post?.postTypeId && post?.event))
    return ''
  const config = eventRegistrationDefaults(post.eventRegistration, post.event?.registrationUrl)
  if (config.mode === 'external' && !/^https?:\/\/[^\s]+$/i.test(config.url.trim()))
    return 'Enter a valid external registration URL.'
  if (!['free', 'paid'].includes(config.mode))
    return ''
  if (post.restrictionRuleId)
    return 'Use an external registration link for events with restricted access.'
  if (!config.fields.length || config.fields.length > 20)
    return 'Add 1–20 fields in Event Details → Registration before publishing.'
  const ids = new Set()
  for (const field of config.fields) {
    if (!/^[a-z0-9_-]{1,64}$/i.test(field?.id || '') || ids.has(field.id))
      return 'Registration field IDs must be unique.'
    ids.add(field.id)
    const problem = registrationFieldProblem(field)
    if (problem)
      return problem
  }
  if (config.mode === 'free' && !validTicketLimit(config.maxTickets))
    return 'Enter a total ticket limit from 1 to 100,000.'
  if (config.mode === 'paid') {
    if (!config.connectionId)
      return 'Select a Stripe account for paid registration.'
    if (!validTicketCurrency(config.currency))
      return 'Choose a supported ticket currency.'
    if (config.pricingMode === 'single') {
      if (ticketAmountMinor(config.amount, config.currency) === null)
        return 'Enter a valid price per ticket with up to two decimal places.'
      if (!validTicketLimit(config.maxTickets))
        return 'Enter a total ticket limit from 1 to 100,000.'
    }
    else {
      if (!config.tiers.length || config.tiers.length > 20)
        return 'Add 1–20 ticket tiers.'
      const tierIds = new Set()
      for (const tier of config.tiers) {
        if (!/^[a-z0-9_-]{1,64}$/i.test(tier?.id || '') || tier.id === 'single' || tierIds.has(tier.id))
          return 'Ticket tier IDs must be unique.'
        tierIds.add(tier.id)
        const problem = registrationTierProblem(tier, config.tiers.filter(other => other !== tier), config.currency)
        if (problem)
          return problem
      }
    }
  }
  return ''
}
