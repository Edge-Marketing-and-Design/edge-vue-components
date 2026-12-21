import { preparePostTypePage } from './cmsPostTypes.js'

// Invalid drafts are still editable. Only actual publishing requires a
// successful preparation; editor-only callers can use the original draft.
export const preparePostTypePageForEditor = (draft, pageId) => {
  try {
    return { draft: preparePostTypePage(draft, pageId), invalid: false }
  }
  catch {
    return { draft, invalid: true }
  }
}
