/**
 * dsh-sprue client face — browser CJS via __ModuleLoader__ (three inlined by esbuild).
 * M4: right-sidebar tab hosting the SpruePane (Three.js stage + co-editing controls).
 */
import type * as React from 'react'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type { SidebarRightTabDefinition } from '@deepseek-ai/dsh-client-ui-sidebar-right/client'
import { PLUGIN_NAME } from '../shared/types.ts'
import { SpruePane } from './SpruePane.tsx'

const TAB_ID = PLUGIN_NAME
const TAB_KIND = 'sprue'

export const name = PLUGIN_NAME
export const inject = ['slots', 'sidebarRight', 'sidebarRightTabs']

function SprueIcon({ size = 16 }: { size?: number }): React.JSX.Element {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 24 24"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth={1.8}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
    >
      <rect x="3" y="3" width="18" height="18" rx="2" />
      <path d="M3 12h18M12 3v18" />
      <rect x="9.5" y="9.5" width="5" height="5" fill="currentColor" stroke="none" />
    </svg>
  )
}

function TabTitle(): React.JSX.Element {
  return <span>The Sprue</span>
}

export function apply(ctx: Context): void {
  const disposers: Array<() => void> = []

  if (ctx.sidebarRightTabs && typeof ctx.sidebarRightTabs.register === 'function') {
    const definition: SidebarRightTabDefinition = {
      id: TAB_ID,
      kind: TAB_KIND,
      title: () => 'The Sprue',
      guide: [
        {
          id: TAB_KIND,
          order: 320,
          title: () => 'The Sprue',
          description: () => 'Parametric 3D co-editing stage: generate, inspect, reference, export.',
          icon: SprueIcon,
        },
      ],
    }
    disposers.push(ctx.sidebarRightTabs.register(definition))
  }

  if (ctx.slots && typeof ctx.slots.register === 'function') {
    const registerIn = (slotName: string, reg: () => () => void) => {
      if (typeof ctx.slots?.inject === 'function') {
        return ctx.slots.inject(slotName, reg)
      }
      return reg()
    }

    disposers.push(
      registerIn('sidebar.right.pane.tab', () =>
        ctx.slots!.register({ name: 'sidebar.right.pane.tab', key: TAB_ID }, SpruePane),
      ),
    )
    disposers.push(
      registerIn('sidebar.right.pane.tab.title', () =>
        ctx.slots!.register({ name: 'sidebar.right.pane.tab.title', key: TAB_ID }, TabTitle),
      ),
    )
  }

  ctx.effect(
    () => () => {
      for (const d of disposers.reverse()) {
        try {
          d()
        } catch {
          /* ignore teardown errors */
        }
      }
    },
    `${PLUGIN_NAME}: client slots`,
  )
}