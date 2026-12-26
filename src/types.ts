/** Shared public types for dsh-better-ptc. */

/** One binding namespace exposed by the PTC runtime. */
export interface RuntimeBindingNamespace {
  functions?: Record<string, (...args: unknown[]) => unknown>
  [key: string]: unknown
}

/** The subset of the PTC runtime spec this service reads or rewrites. */
export interface RuntimeSpec {
  timeoutMs?: number | null
  signal?: AbortSignal
  bindings: RuntimeBindingNamespace[]
  stateOwner?: unknown
  cwd?: string
  sessionId?: string
  sandboxPolicy?: {
    sessionId?: string
    workspaceRoot?: string
    mode?: string
    [key: string]: unknown
  }
  [key: string]: unknown
}

/** Context passed to global and per-tool exemption scope predicates. */
export interface PtcExemptionContext {
  /** Exact registered tool name being evaluated. */
  toolName?: string
  /** Full runtime spec passed to ptcRuntime.run(spec). */
  spec?: RuntimeSpec
  /** Convenience reference to spec?.bindings. */
  bindings?: RuntimeBindingNamespace[]
  /** Convenience extracted sessionId from spec, sandboxPolicy, or stateOwner. */
  sessionId?: string
}

/** Predicate returning true when PTC deadline exemption is allowed for a run/call. */
export type PtcScopeFilter = (context: PtcExemptionContext) => boolean

/** Optional per-tool registration controls. */
export interface RegisterExemptionOptions {
  /**
   * Optional per-tool predicate evaluated when deciding whether this tool
   * should pause the PTC deadline for a given run/invocation.
   */
  shouldExempt?: PtcScopeFilter
}

/** The subset of a runtime result this service rewrites on deadline expiry. */
export interface RuntimeResult {
  error?: { kind: string; message: string; [key: string]: unknown }
  [key: string]: unknown
}

/** Structural view of the mounted PTC runtime (the host ships no public type). */
export interface PtcRuntimeLike {
  timeout?: unknown
  run(this: PtcRuntimeLike, spec: RuntimeSpec): Promise<RuntimeResult>
}

/** Read-only status snapshot exposed by `betterPtc.getStatus()` and `'better-ptc/scope-changed'`. */
export interface BetterPtcStatus {
  /** Whether PTC deadline exemptions are globally enabled. */
  readonly globalEnabled: boolean
  /** Exact tool names currently registered for deadline exemption. */
  readonly registeredTools: readonly string[]
  /** Whether a runtime global scope filter predicate is currently active. */
  readonly hasScopeFilter: boolean
}

/** Public exemption registry returned by createRuntimeExemption. */
export interface RuntimeExemption {
  register(toolName: string, options?: RegisterExemptionOptions): () => void
  setScopeFilter(predicate: PtcScopeFilter | null): void
  getScopeFilter(): PtcScopeFilter | null
  setGlobalEnabled(enabled: boolean): void
  isGlobalEnabled(): boolean
  listRegisteredTools(): readonly string[]
  isExemptAllowed(toolName: string, spec?: RuntimeSpec): boolean
  dispose(): void
}

declare module '@deepseek-ai/dsh-typert-protocol' {
  interface RemoteErrorDetailsMap {
    /** Non-owner peer attempted a privileged betterPtc write operation. */
    'better-ptc/forbidden': Record<string, never>
  }
}
