/**
 * dsh-better-ptc — one host-side PTC deadline exemption service.
 *
 * The Node PTC runtime owns run_code's elapsed deadline and has no public
 * extension point. This row patches the mounted runtime's prototype run once
 * and exposes betterPtc.register(toolName): while a registered tool's binding
 * is in flight the wall clock pauses, then resumes with the remaining budget.
 * Every other binding keeps the shipped nested-tools-consume-the-budget
 * semantics.
 *
 * The service is a singleton row. Plugins insert the same stable row and call
 * the service through Cordis; they never import separate copies that could
 * double-wrap the runtime.
 */
import { Service, type Context } from '@deepseek-ai/cordis'

export const name = 'dsh-better-ptc'

/** The mounted Node PTC runtime this service wraps. */
export const inject = ['ptcRuntime']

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

/** Public exemption registry returned by createRuntimeExemption. */
export interface RuntimeExemption {
  register(toolName: string, options?: RegisterExemptionOptions): () => void
  setScopeFilter(predicate: PtcScopeFilter | null): void
  getScopeFilter(): PtcScopeFilter | null
  setGlobalEnabled(enabled: boolean): void
  isGlobalEnabled(): boolean
  isExemptAllowed(toolName: string, spec?: RuntimeSpec): boolean
  dispose(): void
}

interface RegistrationEntry {
  shouldExempt?: PtcScopeFilter
}

/** Render the runtime's own timeout message so caller-visible text is unchanged. */
function deadlineMessage(timeoutMs: number): string {
  return 'execution deadline reached (' + timeoutMs + 'ms)'
}

/** Best-effort extraction of sessionId from a runtime spec. */
function extractSessionId(spec: RuntimeSpec | undefined): string | undefined {
  if (spec === undefined || spec === null || typeof spec !== 'object') return undefined
  if (typeof spec.sessionId === 'string' && spec.sessionId.length > 0) {
    return spec.sessionId
  }
  const policy = spec.sandboxPolicy
  if (policy !== undefined && policy !== null && typeof policy === 'object'
    && typeof policy.sessionId === 'string' && policy.sessionId.length > 0) {
    return policy.sessionId
  }
  const owner = spec.stateOwner as { sessionId?: unknown; session?: { id?: unknown } } | undefined
  if (owner !== undefined && owner !== null && typeof owner === 'object') {
    if (typeof owner.sessionId === 'string' && owner.sessionId.length > 0) return owner.sessionId
    if (typeof owner.session?.id === 'string' && owner.session.id.length > 0) return owner.session.id
  }
  return undefined
}

/** Build the evaluation context handed to scope and per-tool predicates. */
function buildExemptionContext(toolName: string | undefined, spec: RuntimeSpec | undefined): PtcExemptionContext {
  const sessionId = extractSessionId(spec)
  return {
    ...(toolName !== undefined ? { toolName } : {}),
    ...(spec !== undefined ? { spec, bindings: spec.bindings } : {}),
    ...(sessionId !== undefined ? { sessionId } : {}),
  }
}

/** Copy one binding namespace, pausing the deadline around currently allowed registered tools. */
function wrapNamespace(
  namespace: RuntimeBindingNamespace,
  hasRegistered: (toolName: string) => boolean,
  isAllowed: (toolName: string) => boolean,
  pause: () => void,
  resume: () => void,
): RuntimeBindingNamespace {
  const functions: Record<string, (...args: unknown[]) => unknown> = Object.create(null)
  for (const [toolName, fn] of Object.entries(namespace.functions ?? {})) {
    functions[toolName] = hasRegistered(toolName)
      ? async (args: unknown) => {
          if (!isAllowed(toolName)) {
            return await fn(args)
          }
          pause()
          try { return await fn(args) } finally { resume() }
        }
      : fn
  }
  return { ...namespace, functions }
}

/** Whether any visible binding carries a registered tool allowed under the current scope. */
function hasEligibleExemptBinding(
  spec: RuntimeSpec | undefined,
  isAllowed: (toolName: string, spec: RuntimeSpec | undefined) => boolean,
): boolean {
  const bindings = spec?.bindings
  if (!Array.isArray(bindings)) return false
  for (const namespace of bindings) {
    for (const toolName of Object.keys(namespace?.functions ?? {})) {
      if (isAllowed(toolName, spec)) return true
    }
  }
  return false
}

/**
 * Run one program under a host-owned deadline that pauses during registered
 * waits.
 * @param runtime - original call target.
 * @param spec - resolved runtime spec with a numeric timeout.
 * @param original - the runtime's unwrapped run method.
 * @param hasRegistered - checks whether a tool name is currently registered.
 * @param isAllowed - live scope/predicate check evaluated right before pausing.
 * @param controllers - active runs canceled when the service unloads.
 * @returns the runtime result, with this wrapper's expiry reported as timeout.
 */
async function runWithPausedDeadline(
  runtime: PtcRuntimeLike,
  spec: RuntimeSpec,
  original: PtcRuntimeLike['run'],
  hasRegistered: (toolName: string) => boolean,
  isAllowed: (toolName: string) => boolean,
  controllers: Set<AbortController>,
): Promise<RuntimeResult> {
  const controller = new AbortController()
  controllers.add(controller)
  let settled = false
  let remaining = spec.timeoutMs as number
  let deadlineAt = performance.now() + remaining
  let paused = 0
  let expired = false
  let timer: ReturnType<typeof setTimeout> | undefined

  const fire = (): void => {
    if (expired) return
    expired = true
    controller.abort('execution deadline reached')
  }
  const arm = (ms: number): void => {
    deadlineAt = performance.now() + ms
    timer = setTimeout(fire, ms)
  }
  const pause = (): void => {
    if (paused === 0) {
      remaining = Math.max(0, deadlineAt - performance.now())
      clearTimeout(timer)
      timer = undefined
    }
    paused += 1
  }
  const resume = (): void => {
    if (paused === 0) return
    paused -= 1
    if (paused > 0 || expired || settled || signal.aborted) return
    if (remaining <= 0) fire()
    else arm(remaining)
  }

  timer = setTimeout(fire, remaining)

  const bindings = spec.bindings.map(namespace => wrapNamespace(namespace, hasRegistered, isAllowed, pause, resume))
  const signal = spec.signal === undefined
    ? controller.signal
    : AbortSignal.any([spec.signal, controller.signal])

  try {
    const result = await original.call(runtime, { ...spec, bindings, timeoutMs: null, signal })
    if (expired && spec.signal?.aborted !== true && result?.error?.kind === 'abort') {
      const cleared = result.error.message.endsWith('; retained variables were cleared')
        ? '; retained variables were cleared' : ''
      return { ...result, error: { ...result.error, kind: 'timeout', message: deadlineMessage(spec.timeoutMs as number) + cleared } }
    }
    return result
  } finally {
    settled = true
    clearTimeout(timer)
    controllers.delete(controller)
  }
}

/**
 * Create one runtime exemption registry. The service uses it; tests use it
 * directly with a fake runtime.
 * @param runtime - mounted PTC runtime.
 * @returns an object with register, scope controls, and dispose.
 */
export function createRuntimeExemption(runtime: PtcRuntimeLike | undefined): RuntimeExemption {
  const entries = new Map<string, Set<RegistrationEntry>>()
  const controllers = new Set<AbortController>()
  let globalEnabled = true
  let scopeFilter: PtcScopeFilter | null = null
  let original: PtcRuntimeLike['run'] | undefined
  let wrapped: PtcRuntimeLike['run'] | undefined
  let proto: PtcRuntimeLike | undefined
  let installed = false

  let supported = false
  try { supported = runtime?.timeout !== undefined } catch { supported = false }

  const hasRegistered = (toolName: string): boolean => {
    const set = entries.get(toolName)
    return set !== undefined && set.size > 0
  }

  const isExemptAllowed = (toolName: string, spec?: RuntimeSpec): boolean => {
    if (!globalEnabled) return false
    const toolEntries = entries.get(toolName)
    if (toolEntries === undefined || toolEntries.size === 0) return false
    const context = buildExemptionContext(toolName, spec)
    if (scopeFilter !== null && !scopeFilter(context)) return false
    for (const entry of toolEntries) {
      if (entry.shouldExempt === undefined || Boolean(entry.shouldExempt(context))) {
        return true
      }
    }
    return false
  }

  const ensureInstalled = (): void => {
    if (!supported || installed || runtime === undefined) return
    proto = Object.getPrototypeOf(runtime) as PtcRuntimeLike
    if (typeof proto?.run !== 'function') return
    original = proto.run
    wrapped = function betterPtcRun(this: PtcRuntimeLike, spec: RuntimeSpec): Promise<RuntimeResult> {
      if (
        !globalEnabled
        || spec?.timeoutMs === null
        || typeof spec?.timeoutMs !== 'number'
        || !hasEligibleExemptBinding(spec, isExemptAllowed)
      ) {
        return original!.call(this, spec)
      }
      return runWithPausedDeadline(
        this,
        spec,
        original!,
        hasRegistered,
        toolName => isExemptAllowed(toolName, spec),
        controllers,
      )
    }
    proto.run = wrapped
    installed = true
  }

  const restore = (): void => {
    if (!installed || proto === undefined) return
    if (proto.run === wrapped) proto.run = original!
    installed = false
    original = undefined
    wrapped = undefined
  }

  const register = (toolName: string, options?: RegisterExemptionOptions): (() => void) => {
    if (typeof toolName !== 'string' || toolName.length === 0) {
      throw new TypeError('betterPtc.register requires a non-empty tool name')
    }
    if (options?.shouldExempt !== undefined && typeof options.shouldExempt !== 'function') {
      throw new TypeError('betterPtc.register options.shouldExempt must be a function')
    }
    if (!supported) return () => {}
    ensureInstalled()
    if (!installed) return () => {}
    let toolEntries = entries.get(toolName)
    if (toolEntries === undefined) {
      toolEntries = new Set<RegistrationEntry>()
      entries.set(toolName, toolEntries)
    }
    const entry: RegistrationEntry = {
      ...(options?.shouldExempt !== undefined ? { shouldExempt: options.shouldExempt } : {}),
    }
    toolEntries.add(entry)
    let active = true
    return () => {
      if (!active) return
      active = false
      const current = entries.get(toolName)
      if (current === undefined) return
      current.delete(entry)
      if (current.size === 0) entries.delete(toolName)
      if (entries.size === 0) restore()
    }
  }

  const setScopeFilter = (predicate: PtcScopeFilter | null): void => {
    if (predicate !== null && typeof predicate !== 'function') {
      throw new TypeError('betterPtc.setScopeFilter requires a function or null')
    }
    scopeFilter = predicate
  }

  const getScopeFilter = (): PtcScopeFilter | null => scopeFilter

  const setGlobalEnabled = (enabled: boolean): void => {
    globalEnabled = Boolean(enabled)
  }

  const isGlobalEnabled = (): boolean => globalEnabled

  const dispose = (): void => {
    for (const controller of controllers) controller.abort('betterPtc disposed')
    entries.clear()
    scopeFilter = null
    globalEnabled = true
    restore()
  }

  return {
    register,
    setScopeFilter,
    getScopeFilter,
    setGlobalEnabled,
    isGlobalEnabled,
    isExemptAllowed,
    dispose,
  }
}

/** ctx.betterPtc: one exemption registry per profile. */
export class BetterPtc extends Service {
  declare exemption: RuntimeExemption

  constructor(ctx: Context) {
    super(ctx, 'betterPtc')
    this.exemption = createRuntimeExemption(ctx.ptcRuntime)
    this.exemption.register('exit_plan_mode')
    ctx.effect(() => () => { this.exemption.dispose() }, 'dsh-better-ptc: runtime exemption')
  }

  /**
   * Exempt one blocking tool from the PTC elapsed deadline.
   * @param toolName - exact binding/tool name.
   * @param options - optional per-tool exemption predicate.
   * @returns idempotent unregister disposer.
   */
  register(toolName: string, options?: RegisterExemptionOptions): () => void {
    return this.exemption.register(toolName, options)
  }

  /**
   * Set a global runtime scope filter across all exempted tools (including exit_plan_mode).
   * Pass `null` to restore default global `'all'` behavior immediately without restart.
   */
  setScopeFilter(predicate: PtcScopeFilter | null): void {
    this.exemption.setScopeFilter(predicate)
  }

  /** Read the active global scope filter, or `null` when all sessions are in scope. */
  getScopeFilter(): PtcScopeFilter | null {
    return this.exemption.getScopeFilter()
  }

  /** Hot-toggle all PTC deadline exemptions on or off without restarting DSH. */
  setGlobalEnabled(enabled: boolean): void {
    this.exemption.setGlobalEnabled(enabled)
  }

  /** Whether PTC deadline exemptions are globally enabled. */
  isGlobalEnabled(): boolean {
    return this.exemption.isGlobalEnabled()
  }

  /** Evaluate whether `toolName` is currently allowed to pause the deadline for `spec`. */
  isExemptAllowed(toolName: string, spec?: RuntimeSpec): boolean {
    return this.exemption.isExemptAllowed(toolName, spec)
  }
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** Mounted PTC runtime, supplied by the host PTC row. */
    ptcRuntime: PtcRuntimeLike
    /** This bundle's singleton deadline exemption service. */
    betterPtc: BetterPtc
  }
}

/** Register the singleton service row. */
export function apply(ctx: Context): void {
  ctx.plugin(BetterPtc)
}
