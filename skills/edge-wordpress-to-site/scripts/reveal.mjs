// Entrance animations (Divi 4/5, Elementor, AOS/WOW/animate.css class names)
// as one shape, and that shape as the CMS scroll-reveal classes
// (`sr` + origin, distance, duration, delay, scale, opacity; renderer guide,
// "Scroll reveal"). `from` is where the element comes from: `left` means it
// slides in from the left (`sr-origin-left`; note `sr-left` means moving left).

const ms = value => {
  if (value === undefined || value === null || value === '') return null
  const text = String(value).trim()
  const num = Number.parseFloat(text)
  if (!Number.isFinite(num)) return null
  return /ms$/.test(text) || num > 20 ? Math.round(num) : Math.round(num * 1000)
}
const percent = value => {
  const num = Number.parseFloat(String(value ?? ''))
  return Number.isFinite(num) ? num : null
}
const DIRECTIONS = new Set(['top', 'bottom', 'left', 'right', 'center'])

/** Divi 4 module attributes (or Divi 5 decoration.animation flattened to them). */
export function fromDivi(attrs = {}) {
  const style = attrs.animation_style
  if (!style || style === 'none') return null
  const direction = DIRECTIONS.has(attrs.animation_direction) ? attrs.animation_direction : 'center'
  return clean({
    source: 'divi',
    style,
    // A centered slide rises into place.
    from: style === 'slide' && direction === 'center' ? 'bottom' : direction,
    duration: ms(attrs.animation_duration) ?? 1000,
    delay: ms(attrs.animation_delay) ?? 0,
    intensity: percent(attrs[`animation_intensity_${style}`]) ?? 50,
    startOpacity: percent(attrs.animation_starting_opacity) ?? 0,
    repeat: attrs.animation_repeat === 'loop' || null,
  })
}

// Elementor/animate.css names: fadeInUp, slideInLeft, zoomIn, bounceInDown...
export function fromAnimateName(name, { duration = null, delay = null, source = 'elementor' } = {}) {
  if (!name || name === 'none') return null
  const match = /^(fade|slide|zoom|bounce|flip|rotate|light[sS]peed|roll|back|jackInTheBox)(?:In|In)?(Up|Down|Left|Right|X|Y)?/i.exec(name)
  const style = (match?.[1] || 'fade').toLowerCase()
  const dir = (match?.[2] || '').toLowerCase()
  // fadeInUp moves up, so it comes from the bottom; slideInLeft comes from the left.
  const from = { up: 'bottom', down: 'top', left: 'left', right: 'right' }[dir] || 'center'
  return clean({ source, style: style.startsWith('light') ? 'slide' : style, from, duration: duration ?? 1000, delay: delay ?? 0, intensity: style === 'slide' ? 100 : 40, startOpacity: 0 })
}

export function fromElementor(settings = {}) {
  const name = settings._animation || settings.animation
  if (!name || name === 'none') return null
  const speed = settings.animation_duration || settings._animation_duration
  const duration = speed === 'slow' ? 2000 : speed === 'fast' ? 750 : 1250
  return fromAnimateName(name, { duration, delay: ms(settings._animation_delay ?? settings.animation_delay) ?? 0 })
}

/** The reveal classes for one animation, or '' when there is none. */
export function revealClasses(animation) {
  if (!animation) return ''
  const classes = ['sr']
  const from = animation.from || 'center'
  if (from !== 'center') classes.push(`sr-origin-${from}`)
  // Distance: Divi slide intensity 50% is about 100px of travel; fades travel a little.
  const travel = from === 'center' ? 0 : animation.style === 'slide' ? Math.max(40, Math.round((animation.intensity ?? 50) * 2)) : 40
  classes.push(`sr-dist-${travel}`)
  if (animation.style === 'zoom' || animation.style === 'bounce' || (from === 'center' && animation.style !== 'fade'))
    classes.push(`sr-scale-${Math.max(0.3, Math.round((1 - (animation.intensity ?? 50) / 100) * 100) / 100)}`)
  if (animation.duration && animation.duration !== 700) classes.push(`sr-dur-${animation.duration}`)
  if (animation.delay) classes.push(`sr-delay-${animation.delay}`)
  if (animation.startOpacity) classes.push(`sr-opacity-${Math.round(animation.startOpacity) / 100}`)
  return classes.join(' ')
}

function clean(object) {
  return Object.fromEntries(Object.entries(object).filter(([, value]) => value !== null && value !== undefined))
}
