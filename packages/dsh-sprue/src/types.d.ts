// Ambient Cordis & DeepSeek Harness seam declarations for zero-runtime-import typechecking.

declare module '@deepseek-ai/cordis' {
  import type { IncomingMessage, ServerResponse } from 'node:http'

  export interface LoggerLike {
    debug?(...args: unknown[]): void
    info?(...args: unknown[]): void
    warn?(...args: unknown[]): void
    error?(...args: unknown[]): void
  }

  export interface WebRoute {
    kind: 'exact' | 'prefix'
    path: string
    handler: (req: IncomingMessage, res: ServerResponse) => void | Promise<void>
  }

  export interface WebServerService {
    register(route: WebRoute): () => void
  }

  export interface LlmProviderInfo {
    id: string
    name?: string
    baseUrl?: string
  }

  export interface LlmModelContextLike {
    contextWindow?: number
  }

  export interface LlmReasoningEffortLike {
    id: string
    name?: string
  }

  export interface LlmModelReasoningLike {
    efforts?: readonly LlmReasoningEffortLike[]
    defaultEffort?: string
  }

  export interface LlmModelDescriptor {
    provider?: string
    model?: string
    id?: string
    name?: string
    label?: string
    contextWindow?: number
    context?: LlmModelContextLike
    reasoning?: LlmModelReasoningLike
    maxTokens?: number
    baseUrl?: string
  }

  export interface LlmService {
    stream(options: Record<string, unknown>): AsyncIterable<unknown>
    listProviders?(): readonly LlmProviderInfo[] | Promise<readonly LlmProviderInfo[]>
    listModels?(provider?: string): readonly LlmModelDescriptor[] | Promise<readonly LlmModelDescriptor[]>
    resolveModelInfo?(
      provider: string,
      model: string,
    ): LlmModelDescriptor | Promise<LlmModelDescriptor>
  }

  export interface LocaleSnapshot {
    readonly active: string
    readonly fallback?: string
  }

  export interface LocaleService {
    getSnapshot(): LocaleSnapshot
    subscribe(listener: () => void): () => void
  }

  export interface SlotRegisterOptions {
    name: string
    key?: string
    id?: string
    order?: number
  }

  export interface SlotsService {
    register(options: SlotRegisterOptions, component: unknown): () => void
    inject(slotName: string, fn: () => () => void): () => void
  }

  export interface SidebarRightService {
    openTab(kindOrId: string): void
    closeTab?(kindOrId: string): void
  }

  export interface SidebarRightTabsService {
    register(definition: unknown): () => void
  }

  export interface Context {
    config?: Record<string, unknown>
    logger?(name: string): LoggerLike
    get?(name: string): unknown
    effect(fn: () => (() => void) | void, label?: string): () => void
    provide?(serviceName: string, impl: unknown): (() => void) | void
    inject(deps: string[], callback: (ctx: Context) => void): () => void
    on(event: string, listener: (...args: any[]) => any, options?: { global?: boolean }): () => void
    llm?: LlmService
    webServer?: WebServerService
    locale?: LocaleService
    slots?: SlotsService
    sidebarRight?: SidebarRightService
    sidebarRightTabs?: SidebarRightTabsService
    [key: string]: unknown
  }
}

declare module '@deepseek-ai/dsh-client-ui-renderer/client' {
  export {}
}

declare module '@deepseek-ai/dsh-client-ui-sidebar-right/client' {
  import type * as React from 'react'

  export interface SidebarRightGuideEntry {
    id: string
    order?: number
    title: () => string
    description?: () => string
    icon?: React.ComponentType<{ size?: number; className?: string }>
  }

  export interface SidebarRightTabDefinition {
    id: string
    kind: string
    title: () => string
    guide?: SidebarRightGuideEntry[]
  }
}

declare module '@deepseek-ai/dsh-client-ui-chat/client' {
  export {}
}

declare module '@deepseek-ai/dsh-client-sessions/client' {
  export interface SessionSummaryLike {
    id?: string
    sessionId?: string
    cwd?: string
    provider?: string
    model?: string
    title?: string
  }
  export interface SessionsSnapshotLike {
    activeSessionId?: string | null
    activeSession?: SessionSummaryLike | null
    sessions?: readonly SessionSummaryLike[]
  }
  export function useSessions<T>(selector: (snap: SessionsSnapshotLike) => T): T
  export function useSessionStatus<T>(selector: (snap: Record<string, unknown>) => T): T
}

declare module '@deepseek-ai/dsh-client-workspaces/client' {
  export interface WorkspaceSummaryLike {
    id?: string
    workspaceId?: string
    path?: string
    cwd?: string
    name?: string
  }
  export interface WorkspacesSnapshotLike {
    activeWorkspaceId?: string | null
    activeWorkspace?: WorkspaceSummaryLike | null
    workspaces?: readonly WorkspaceSummaryLike[]
  }
  export function useWorkspaces<T>(selector: (snap: WorkspacesSnapshotLike) => T): T
}
