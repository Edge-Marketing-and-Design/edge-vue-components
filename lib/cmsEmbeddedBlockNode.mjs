import { Node, getHTMLFromFragment } from '@tiptap/vue-3'
import { EMBEDDED_BLOCK_ATTRIBUTE, EMBEDDED_BLOCK_MARKER, encodeEmbeddedBlock } from './cmsEmbeddedBlocks.mjs'

// Persist rendered HTML alongside the editorial snapshot. The public site needs
// no library reads or client rendering; the atom preserves tables on every save.
export const createEmbeddedBlockNode = ({ sanitizeHtml }) => Node.create({
  name: 'cmsEmbeddedBlock',
  group: 'block',
  atom: true,
  draggable: true,
  selectable: true,
  addAttributes() {
    return { payload: { default: '' }, html: { default: '' } }
  },
  parseHTML() {
    return [{ tag: `div[${EMBEDDED_BLOCK_MARKER}]`, getAttrs: element => ({ payload: element.getAttribute(EMBEDDED_BLOCK_ATTRIBUTE) || '', html: sanitizeHtml(element.innerHTML) }) }]
  },
  renderHTML({ node }) {
    const wrapper = document.createElement('div')
    wrapper.setAttribute(EMBEDDED_BLOCK_MARKER, '1')
    wrapper.setAttribute(EMBEDDED_BLOCK_ATTRIBUTE, node.attrs.payload)
    wrapper.innerHTML = sanitizeHtml(node.attrs.html)
    return wrapper
  },
})

export const applyEmbeddedBlock = (editor, session, block, html) => {
  if (!editor || !session?.bookmark || editor.state.doc !== session.document)
    throw new Error('The article changed while the block editor was open. Reopen the block and try again.')
  const selection = session.bookmark.resolve(editor.state.doc)
  const node = editor.schema.nodes.cmsEmbeddedBlock.create({ payload: encodeEmbeddedBlock(block), html })
  const transaction = editor.state.tr.setSelection(selection).replaceSelectionWith(node)
  let count = 0
  transaction.doc.descendants((child) => {
    if (child.type.name === 'cmsEmbeddedBlock')
      count++
  })
  if (count > 50)
    throw new Error('An article can contain up to 50 embedded blocks.')
  const content = getHTMLFromFragment(transaction.doc.content, editor.schema)
  if (new TextEncoder().encode(content).length > 750 * 1024)
    throw new Error('This article is too large. Keep its saved content under 750 KB.')
  editor.view.dispatch(transaction.scrollIntoView())
}
