export const cmsRowLayouts = [
  { spans: [6], label: 'Single column' },
  { spans: [1, 5], label: 'Narrow left, wide right' },
  { spans: [2, 4], label: 'Slim left, large right' },
  { spans: [3, 3], label: 'Two equal columns' },
  { spans: [4, 2], label: 'Large left, slim right' },
  { spans: [5, 1], label: 'Wide left, narrow right' },
].map(layout => ({ ...layout, id: layout.spans.join('-') }))

export const getCmsRowLayoutLabel = (spans) => {
  const id = spans.join('-')
  return cmsRowLayouts.find(layout => layout.id === id)?.label || spans.join(' / ')
}

export const createCmsLayoutColumns = (spans, createId) =>
  spans.map(span => ({ id: createId(), blocks: [], span }))
