import { DEFAULT_TRACKING_CONSENT_MESSAGE, contactSpamDefaults, restrictedContentDefaults, siteSettingsDefaults } from '../lib/cmsOperations'

// The defaults live in edge/lib/cmsOperations.js, shared with the CMS
// operations (site.create), so agent-created sites match Hub-created ones.
export const useSiteSettingsTemplate = () => {
  const defaultTrackingConsentMessage = DEFAULT_TRACKING_CONSENT_MESSAGE
  const createRestrictedContentDefaults = restrictedContentDefaults
  const createContactSpamDefaults = contactSpamDefaults
  const createDefaults = siteSettingsDefaults

  const createNewDocSchema = () => {
    const defaults = createDefaults()
    return {
      name: { bindings: { 'field-type': 'text', 'label': 'Name' }, cols: '12', value: defaults.name },
      theme: { bindings: { 'field-type': 'collection', 'label': 'Themes', 'collection-path': 'themes' }, cols: '12', value: defaults.theme },
      allowedThemes: { bindings: { 'field-type': 'tags', 'label': 'Allowed Themes' }, cols: '12', value: defaults.allowedThemes },
      showMembersTab: { bindings: { 'field-type': 'boolean', 'label': 'Show Members Tab' }, cols: '12', value: defaults.showMembersTab },
      logo: { bindings: { 'field-type': 'text', 'label': 'Dark logo' }, cols: '12', value: defaults.logo },
      logoLight: { bindings: { 'field-type': 'text', 'label': 'Logo Light' }, cols: '12', value: defaults.logoLight },
      logoText: { bindings: { 'field-type': 'text', 'label': 'Logo Text' }, cols: '12', value: defaults.logoText },
      logoType: { bindings: { 'field-type': 'select', 'label': 'Logo Type', 'items': ['image', 'text'] }, cols: '12', value: defaults.logoType },
      brandLogoDark: { bindings: { 'field-type': 'text', 'label': 'Brand Logo Dark' }, cols: '12', value: defaults.brandLogoDark },
      brandLogoLight: { bindings: { 'field-type': 'text', 'label': 'Brand Logo Light' }, cols: '12', value: defaults.brandLogoLight },
      splashImage: { value: defaults.splashImage },
      splashBackgroundColor: { value: defaults.splashBackgroundColor },
      appIcon: { bindings: { 'field-type': 'text', 'label': 'App icon' }, cols: '12', value: defaults.appIcon },
      favicon: { bindings: { 'field-type': 'text', 'label': 'Favicon' }, cols: '12', value: defaults.favicon },
      menuPosition: { bindings: { 'field-type': 'select', 'label': 'Menu Position', 'items': ['left', 'center', 'right'] }, cols: '12', value: defaults.menuPosition },
      domains: { bindings: { 'field-type': 'tags', 'label': 'Domains', 'helper': 'Add or remove domains' }, cols: '12', value: defaults.domains },
      forwardApex: { bindings: { 'field-type': 'boolean', 'label': 'Forward Apex (non-www) domains to www' }, cols: '12', value: defaults.forwardApex },
      contactEmail: { bindings: { 'field-type': 'text', 'label': 'Contact Email' }, cols: '12', value: defaults.contactEmail },
      contactPhone: { bindings: { 'field-type': 'text', 'label': 'Contact Phone' }, cols: '12', value: defaults.contactPhone },
      metaTitle: { bindings: { 'field-type': 'text', 'label': 'Meta Title' }, cols: '12', value: defaults.metaTitle },
      metaDescription: { bindings: { 'field-type': 'textarea', 'label': 'Meta Description' }, cols: '12', value: defaults.metaDescription },
      structuredData: { bindings: { 'field-type': 'textarea', 'label': 'Structured Data (JSON-LD)' }, cols: '12', value: defaults.structuredData },
      trackingFacebookPixel: { bindings: { 'field-type': 'text', 'label': 'Facebook Pixel ID' }, cols: '12', value: defaults.trackingFacebookPixel },
      trackingGoogleAnalytics: { bindings: { 'field-type': 'text', 'label': 'Google Analytics ID' }, cols: '12', value: defaults.trackingGoogleAnalytics },
      trackingGoogleAnalyticsOff: { value: defaults.trackingGoogleAnalyticsOff },
      trackingAdroll: { bindings: { 'field-type': 'text', 'label': 'AdRoll Advertiser ID' }, cols: '12', value: defaults.trackingAdroll },
      trackingAdrollPixelId: { bindings: { 'field-type': 'text', 'label': 'AdRoll Pixel ID' }, cols: '12', value: defaults.trackingAdrollPixelId },
      trackingConsentEnabled: { bindings: { 'field-type': 'boolean', 'label': 'Require Tracking Consent' }, cols: '12', value: defaults.trackingConsentEnabled },
      trackingConsentMessage: { bindings: { 'field-type': 'textarea', 'label': 'Tracking Consent Message' }, cols: '12', value: defaults.trackingConsentMessage },
      analyticsEvents: { value: defaults.analyticsEvents },
      sureFeedURL: { bindings: { 'field-type': 'text', 'label': 'Sure Feedback' }, cols: '12', value: defaults.sureFeedURL },
      socialFacebook: { bindings: { 'field-type': 'text', 'label': 'Facebook URL' }, cols: '12', value: defaults.socialFacebook },
      socialInstagram: { bindings: { 'field-type': 'text', 'label': 'Instagram URL' }, cols: '12', value: defaults.socialInstagram },
      socialTwitter: { bindings: { 'field-type': 'text', 'label': 'X (Twitter) URL' }, cols: '12', value: defaults.socialTwitter },
      socialLinkedIn: { bindings: { 'field-type': 'text', 'label': 'LinkedIn URL' }, cols: '12', value: defaults.socialLinkedIn },
      socialYouTube: { bindings: { 'field-type': 'text', 'label': 'YouTube URL' }, cols: '12', value: defaults.socialYouTube },
      socialTikTok: { bindings: { 'field-type': 'text', 'label': 'TikTok URL' }, cols: '12', value: defaults.socialTikTok },
      users: { bindings: { 'field-type': 'users', 'label': 'Users', 'hint': 'Choose users' }, cols: '12', value: defaults.users },
      contactSpam: { value: defaults.contactSpam },
      aiAgentUserId: { bindings: { 'field-type': 'select', 'label': 'Agent Data for AI to use to build initial site' }, cols: '12', value: defaults.aiAgentUserId },
      aiInstructions: { bindings: { 'field-type': 'textarea', 'label': 'Additional AI Instructions' }, cols: '12', value: defaults.aiInstructions },
    }
  }

  const settingsKeys = Object.keys(createDefaults())

  return {
    createDefaults,
    createRestrictedContentDefaults,
    createContactSpamDefaults,
    createNewDocSchema,
    defaultTrackingConsentMessage,
    settingsKeys,
  }
}
