// HTML clean-up for content moving from WordPress into CMS rich text: drops
// block-editor comments and WordPress-only classes and attributes, and
// rewrites links and image URLs through the import's maps.

// Absolute and site-relative URLs of the old site, normalized for lookup:
// "https://old.example/about/?x" -> "/about/".
export function sitePath(url, siteUrl) {
  if (!url) return null
  try {
    const base = new URL(siteUrl)
    const parsed = new URL(url, base)
    if (parsed.host !== base.host) return null
    let pathname = parsed.pathname
    if (!pathname.endsWith('/') && !/\.\w{2,5}$/.test(pathname)) pathname += '/'
    return pathname + (parsed.hash || '')
  }
  catch {
    return null
  }
}

// WordPress resized copies ("photo-1024x768.jpg") point at the original.
export function originalUploadUrl(url) {
  return String(url || '').replace(/-\d{2,5}x\d{2,5}(\.(?:png|jpe?g|gif|webp))(\?.*)?$/i, '$1')
}

/**
 * maps.media: Map(old image URL -> Hub URL); originals and resized copies
 * both resolve. maps.links: Map(old path -> new path). Links to the old
 * site that aren't in the map are kept relative and reported.
 */
export function rewriteHtml(html, { siteUrl, media = new Map(), links = new Map() } = {}) {
  const missing = { media: new Set(), links: new Set() }
  const mediaFor = url => media.get(url) || media.get(originalUploadUrl(url))
  let out = String(html || '')
    .replace(/<!--\s*\/?wp:[\s\S]*?-->/g, '')
    .replace(/\s(?:srcset|sizes|data-[\w-]+|loading|decoding|fetchpriority)="[^"]*"/g, '')
    .replace(/\sclass="([^"]*)"/g, (match, classes) => {
      const kept = classes.split(/\s+/).filter(name => name && !/^(wp-|size-|align(none|left|right|center)$|has-|is-|elementor)/.test(name))
      return kept.length ? ` class="${kept.join(' ')}"` : ''
    })
    .replace(/\s(src|href)="([^"]+)"/g, (match, attr, url) => {
      if (attr === 'src' || /\.(png|jpe?g|gif|webp)(\?|$)/i.test(url)) {
        const hub = mediaFor(url)
        if (hub) return ` ${attr}="${hub}"`
        if (attr === 'src') {
          missing.media.add(url)
          return match
        }
      }
      if (attr === 'href') {
        const path = sitePath(url, siteUrl)
        if (path !== null) {
          const mapped = links.get(path) ?? links.get(path.replace(/#.*$/, ''))
          if (mapped !== undefined) return ` href="${mapped}${path.includes('#') && !String(mapped).includes('#') ? path.slice(path.indexOf('#')) : ''}"`
          missing.links.add(path)
          return ` href="${path}"`
        }
      }
      return match
    })
    .replace(/<p>\s*<\/p>/g, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
  return { html: out, missingMedia: [...missing.media], missingLinks: [...missing.links] }
}

// Plain text of HTML (blurbs, alt text fallbacks).
export function htmlToText(html) {
  return String(html || '')
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li|h[1-6])>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&#0?39;|&#8217;|&rsquo;/g, '\'')
    .replace(/&#8220;|&#8221;|&ldquo;|&rdquo;|&quot;/g, '"')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n\s*\n+/g, '\n')
    .trim()
}

// A post blurb within the Hub's 250-character limit.
export function blurb(excerpt, html, limit = 250) {
  const source = htmlToText(excerpt) || htmlToText(html)
  if (source.length <= limit) return source
  const cut = source.slice(0, limit - 1)
  return `${cut.slice(0, Math.max(cut.lastIndexOf(' '), limit - 40)).trim()}…`
}
