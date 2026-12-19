/**
 * dsh-reel client face — registers the dedicated 'The Reel' right-sidebar tab
 * sibling to 'The Sprue' (CJS via __ModuleLoader__, three inlined by esbuild).
 */
import type * as React from 'react'
import { PLUGIN_NAME } from '../shared/types.ts'
import { ReelPane } from './ReelPane.tsx'

interface SidebarRightTabDefinition {
  id: string
  kind: string
  title: () => string
  guide?: Array<{
    id: string
    order?: number
    title: () => string
    description?: () => string
    icon?: React.ComponentType<{ size?: number }>
  }>
}

const TAB_ID = PLUGIN_NAME
const TAB_KIND = 'reel'

export const name = PLUGIN_NAME
export const inject = ['slots', 'sidebarRight', 'sidebarRightTabs']

function ReelIcon({ size = 16 }: { size?: number }): React.JSX.Element {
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
      <rect x="2.5" y="4.5" width="19" height="15" rx="2" />
      <path d="M7 4.5v15M17 4.5v15M2.5 9.5h4.5M17 9.5h4.5M2.5 14.5h4.5M17 14.5h4.5" />
      <polygon points="10.5,9.5 14.8,12 10.5,14.5" fill="currentColor" stroke="none" />
    </svg>
  )
}

function TabTitle(): React.JSX.Element {
  return <span>The Reel</span>
}

export function apply(ctx: any): void {
  const disposers: Array<() => void> = []

  if (ctx.sidebarRightTabs && typeof ctx.sidebarRightTabs.register === 'function') {
    const definition: SidebarRightTabDefinition = {
      id: TAB_ID,
      kind: TAB_KIND,
      title: () => 'The Reel',
      guide: [
        {
          id: TAB_KIND,
          order: 325,
          title: () => 'The Reel',
          description: () => 'Live diorama choreography & cinematography player (Free Orbit / Director Cut).',
          icon: ReelIcon,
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
        ctx.slots!.register({ name: 'sidebar.right.pane.tab', key: TAB_ID }, ReelPane),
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
