/**
 * dsh-wunderkammer-shell web client face — Workshop/Brass/Slate theme + WUNDERKAMMER brand mark.
 */
import React from 'react'

export const name = 'dsh-wunderkammer-shell'

function WunderkammerMark(): React.JSX.Element {
  return (
    <span
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
        width: 22,
        height: 22,
        borderRadius: 5,
        background: 'linear-gradient(135deg, #c6923a 0%, #8a5a19 100%)',
        color: '#fbf7ef',
        fontSize: 12,
        fontWeight: 700,
        letterSpacing: '-0.03em',
        boxShadow: 'inset 0 1px 0 rgba(255,255,255,0.28)',
      }}
      title="Wunderkammer 3D Studio"
    >
      W
    </span>
  )
}

function WunderkammerName(): React.JSX.Element {
  return (
    <span
      style={{
        fontFamily: 'Georgia, "Times New Roman", serif',
        fontVariant: 'small-caps',
        letterSpacing: '0.12em',
        fontWeight: 600,
        fontSize: 14,
      }}
    >
      Wunderkammer
    </span>
  )
}

export function apply(ctx: any): void {
  const theme = ctx?.theme
  if (theme && typeof theme.overrideTokens === 'function') {
    const disposeTheme = theme.overrideTokens({
      light: {
        '--dsw-bg-base': '#f6f3ec',
        '--dsw-bg-surface': '#ede7db',
        '--dsw-accent': '#9c6820',
      },
      dark: {
        '--dsw-bg-base': '#17181c',
        '--dsw-bg-surface': '#202229',
        '--dsw-accent': '#d4a14c',
      },
    })
    if (typeof disposeTheme === 'function' && typeof ctx.effect === 'function') {
      ctx.effect(() => disposeTheme, `${name}: theme`)
    }
  }

  const slots = ctx?.slots
  if (slots && typeof slots.register === 'function') {
    const d1 = slots.register({
      slot: 'sidebar.brand.mark',
      id: `${name}:brand-mark`,
      priority: -10,
      component: WunderkammerMark,
    })
    const d2 = slots.register({
      slot: 'sidebar.brand.name',
      id: `${name}:brand-name`,
      priority: -10,
      component: WunderkammerName,
    })
    if (typeof ctx.effect === 'function') {
      if (typeof d1 === 'function') ctx.effect(() => d1, `${name}: brand-mark`)
      if (typeof d2 === 'function') ctx.effect(() => d2, `${name}: brand-name`)
    }
  }
}
