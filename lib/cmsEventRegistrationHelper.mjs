const hook = name => `[data-cms-registration${name ? `-${name}` : ''}]`
export const CMS_EVENT_REGISTRATION_SELECTOR = hook('')
export const CMS_EVENT_REGISTRATION_EXAMPLE = `<section data-cms-registration>
  <h2>Register for this event</h2>
  <p data-cms-registration-preview>Editor preview · Sample ticket</p>
  <form data-cms-registration-form hidden>
    <div data-cms-registration-tickets></div>
    <template data-cms-registration-ticket>
      <label>
        <span data-cms-registration-label></span>
        <span data-cms-registration-price></span>
        <input data-cms-registration-quantity type="number" min="0" step="1" disabled>
      </label>
    </template>
    <p>Total: <strong data-cms-registration-total></strong></p>
    <p data-cms-registration-message role="status"></p>
    <button data-cms-registration-submit type="submit" disabled>Register</button>
  </form>
  <a data-cms-registration-external hidden>Register on the event website</a>
</section>`
const maxPerOrder = 20
const quantityOf = (input, limit) => {
  const value = Number(input.value)
  return Number.isSafeInteger(value) && value >= 0 && value <= limit ? value : -1
}

// The renderer supplies the published event and owns the server request and
// navigation. This helper only wires the block's authored HTML.
export const mountCmsEventRegistration = (root, { event, startOrder, locale, preview = false } = {}) => {
  if (preview)
    return () => {}
  const find = name => root.querySelector(hook(name))
  const form = find('form')
  const external = find('external')
  const sample = find('preview')
  const message = find('message')
  const submit = find('submit')
  const container = find('tickets')
  const template = find('ticket')
  const total = find('total')
  const hide = (node, hidden) => { if (node) node.hidden = hidden }
  hide(root, true)
  hide(sample, true)
  hide(form, true)
  hide(external, true)
  if (message)
    message.textContent = ''
  if (submit)
    submit.disabled = true
  if (event?.mode === 'external' && external?.tagName === 'A') {
    try {
      const url = new URL(event.url)
      if (['https:', 'http:'].includes(url.protocol) && !url.username && !url.password) {
        external.href = url.href
        hide(external, false)
        hide(root, false)
      }
    }
    catch { /* Keep invalid destinations hidden. */ }
    return () => { external.removeAttribute('href'); hide(root, true) }
  }
  if (!['free', 'paid'].includes(event?.mode) || !form || !submit || !container || !template?.content
    || !event.tickets?.length || typeof startOrder !== 'function')
    return () => {}

  const format = new Intl.NumberFormat(locale, { style: 'currency', currency: event.currency || 'USD' })
  const display = cents => cents ? format.format(cents / 100) : 'Free'
  const cards = []
  for (const ticket of event.tickets) {
    const card = template.content.cloneNode(true)
    const label = card.querySelector(hook('label'))
    const price = card.querySelector(hook('price'))
    const input = card.querySelector(hook('quantity'))
    if (!input || input.tagName !== 'INPUT')
      return () => {}
    const limit = Math.min(ticket.limit, maxPerOrder)
    if (label)
      label.textContent = ticket.label
    if (price)
      price.textContent = display(Math.round(ticket.amount * 100))
    input.type = 'number'
    input.min = '0'
    input.max = String(limit)
    input.step = '1'
    input.value = '0'
    input.disabled = false
    cards.push({ ticket, card, input, limit })
  }
  container.replaceChildren(...cards.map(({ card }) => card))
  let busy = false
  let disposed = false
  const read = () => {
    const selections = cards.map(({ input, limit }) => quantityOf(input, limit))
    const count = selections.reduce((sum, value) => sum + value, 0)
    return { selections, valid: selections.every(value => value >= 0) && count >= 1 && count <= maxPerOrder }
  }
  const refresh = () => {
    const { selections, valid } = read()
    submit.disabled = busy || !valid
    if (total)
      total.textContent = selections.some(value => value < 0) ? '—' : display(cards.reduce((sum, { ticket }, i) => sum + Math.round(ticket.amount * 100) * selections[i], 0))
  }
  const onSubmit = async (domEvent) => {
    domEvent.preventDefault()
    const { selections, valid } = read()
    if (busy || !valid)
      return
    busy = true
    if (message)
      message.textContent = ''
    refresh()
    try {
      await startOrder(cards.flatMap(({ ticket }, i) => selections[i] > 0
        ? [{ ...(event.tiered ? { tierId: ticket.id } : {}), quantity: selections[i] }]
        : []))
    }
    catch (error) {
      if (!disposed && message)
        message.textContent = typeof error?.message === 'string' ? error.message : 'Registration could not start. Please try again.'
    }
    finally {
      busy = false
      if (!disposed)
        refresh()
    }
  }
  form.addEventListener('input', refresh)
  form.addEventListener('submit', onSubmit)
  refresh()
  hide(form, false)
  hide(root, false)
  return () => {
    disposed = true
    form.removeEventListener('input', refresh)
    form.removeEventListener('submit', onSubmit)
    submit.disabled = true
    hide(root, true)
  }
}
