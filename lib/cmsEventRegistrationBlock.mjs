export const EVENT_REGISTRATION_BLOCK_TAG = 'Registration'
export const EVENT_REGISTRATION_PICKER_ID = '_builtin-event-registration'

const template = `<section class="mx-auto my-6 max-w-2xl rounded-2xl border border-slate-200 bg-white p-6 text-slate-900" aria-label="Event registration preview">
  <p class="mb-2 text-sm font-medium text-slate-600">Editor preview · Sample ticket</p>
  <h2 class="mb-4 text-2xl font-bold">Register for this event</h2>
  <div class="flex flex-wrap items-center justify-between gap-4 border-b border-slate-200 py-3">
    <div>
      <p class="font-semibold">General admission</p>
      <p class="text-sm text-slate-600">Free per ticket</p>
    </div>
    <label class="flex items-center gap-2 text-sm text-slate-700">
      Quantity
      <select class="rounded-md border border-slate-300 bg-slate-50 px-3 py-2" disabled><option>1</option></select>
    </label>
  </div>
  <p class="flex justify-between gap-4 py-3"><span>Total</span><strong>Free</strong></p>
  <button type="button" class="rounded-lg bg-slate-800 px-4 py-2 font-semibold text-white opacity-70" disabled>Register</button>
</section>`

export const canPlaceEventRegistration = (page, isDetail) => isDetail === true
  && page?.post === true && page.postType?.enabled === true && page.postType.event === true

export const createEventRegistrationBlock = () => ({
  docId: EVENT_REGISTRATION_PICKER_ID,
  name: 'Event Registration',
  tags: [EVENT_REGISTRATION_BLOCK_TAG],
  type: ['Post'],
  isOverrideBlock: true,
  synced: false,
  templateVersion: 2,
  template,
  content: template,
  schema: {},
  values: {},
  dataSources: {},
  meta: {},
})

export const isEventRegistrationPickerBlock = block => block?.docId === EVENT_REGISTRATION_PICKER_ID
