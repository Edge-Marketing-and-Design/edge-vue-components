export const organizationIdsForRoles = (roles = []) => [...new Set(
  roles.flatMap((role) => {
    const [collection, id] = String(role?.collectionPath || '').split('-')
    return (collection === 'organizations' && id && !id.includes('/')) ? [id] : []
  }),
)]

export const hasRootOrganizationAccess = (roles = []) => roles.some(role =>
  String(role?.collectionPath || '').trim() === '-' && String(role?.role || '').trim().toLowerCase() === 'admin',
)

export const isOrganizationDocument = (document, id) => Boolean(id && document?.docId === id && document.success !== false)

export const selectStartupOrganization = async ({
  roles, currentId, storedId, singleOrg, loadOrganization, stillCurrent = () => true,
}) => {
  const memberIds = organizationIdsForRoles(roles)
  const root = hasRootOrganizationAccess(roles)
  const candidates = [...new Set([
    ...[currentId, storedId].filter(id =>
      id && !id.includes('/') && (memberIds.includes(id) || (root && (!singleOrg || !memberIds.length))),
    ),
    ...memberIds,
  ])]
  for (const id of candidates) {
    if (!stillCurrent())
      return { status: 'cancelled' }
    try {
      const document = await loadOrganization(id)
      if (stillCurrent() && isOrganizationDocument(document, id))
        return { status: 'selected', id }
    }
    catch {
      // Missing documents and denied reads must not prevent trying the next org.
    }
  }
  if (!stillCurrent())
    return { status: 'cancelled' }
  return { status: (root && !singleOrg) ? 'choose' : 'unavailable' }
}
