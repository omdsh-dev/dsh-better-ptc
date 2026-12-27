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
import type { Context } from '@deepseek-ai/cordis'
import { Remote, RemoteError, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import type { TypertContribution } from '@deepseek-ai/dsh-typert-registry/types'
import { TYPERT } from './typert.js'
import type {
  BetterPtcStatus,
  PtcExemptionContext,
  PtcRuntimeLike,
  PtcScopeFilter,
  RegisterExemptionOptions,
  RuntimeBindingNamespace,
  RuntimeExemption,
  RuntimeResult,
  RuntimeSpec,
} from './types.js'

export type {
  BetterPtcStatus,
  PtcExemptionContext,
  PtcRuntimeLike,
  PtcScopeFilter,
  RegisterExemptionOptions,
  RuntimeBindingNamespace,
  RuntimeExemption,
  RuntimeResult,
  RuntimeSpec,
} from './types.js'

export const name = 'dsh-better-ptc'

/** The mounted Node PTC runtime this service wraps. */
export const inject = ['ptcRuntime']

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
 */
async function runWithPausedDeadline(
  runtime: PtcRuntimeLike,
  spec: RuntimeSpec,
  original: PtcRuntimeLike['run'],
  hasRegistered: (toolName: string) => boolean,
  isAllowed: (toolName: string) => boolean,
  controllers: Set<AbortController>,
  fiberSignal?: AbortSignal,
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
  const signals: AbortSignal[] = [controller.signal]
  if (spec.signal !== undefined) signals.push(spec.signal)
  if (fiberSignal !== undefined) signals.push(fiberSignal)
  const signal = signals.length === 1 ? controller.signal : AbortSignal.any(signals)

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
export function createRuntimeExemption(
  runtime: PtcRuntimeLike | undefined,
  fiberSignal?: AbortSignal,
): RuntimeExemption {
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
        fiberSignal,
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

  const listRegisteredTools = (): readonly string[] => [...entries.keys()]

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
    listRegisteredTools,
    isExemptAllowed,
    dispose,
  }
}

/** ctx.betterPtc: one exemption registry per profile. */
export class BetterPtc extends TypertRemoteService {
  declare exemption: RuntimeExemption

  constructor(ctx: Context) {
    super(ctx, 'betterPtc', { namespace: 'betterPtc' })
    const runtime = typeof ctx.get === 'function' ? ctx.get('ptcRuntime') : ctx.ptcRuntime
    const fiberSignal = (ctx as { fiber?: { signal?: AbortSignal } }).fiber?.signal
    this.exemption = createRuntimeExemption(runtime, fiberSignal)
    this.exemption.register('exit_plan_mode')
    ctx.effect(() => () => { this.exemption.dispose() }, 'dsh-better-ptc: runtime exemption')
  }

  private assertOwnerWhenRemote(): void {
    const invocation = this.ctx.invocation
    if (invocation !== undefined && invocation.peer.principal.kind !== 'owner') {
      throw new RemoteError('better-ptc/forbidden', 'Only the host owner may modify betterPtc settings', {})
    }
  }

  private emitScopeChanged(): void {
    const status = this.getStatus()
    if (typeof this.ctx.emit === 'function') {
      this.ctx.emit('better-ptc/scope-changed', status)
    }
  }

  /** Read current global exemption toggle, registered tool names, and scope filter status. */
  @Remote
  getStatus(): BetterPtcStatus {
    return {
      globalEnabled: this.exemption.isGlobalEnabled(),
      registeredTools: this.exemption.listRegisteredTools(),
      hasScopeFilter: this.exemption.getScopeFilter() !== null,
    }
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
    this.emitScopeChanged()
  }

  /** Read the active global scope filter, or `null` when all sessions are in scope. */
  getScopeFilter(): PtcScopeFilter | null {
    return this.exemption.getScopeFilter()
  }

  /** Hot-toggle all PTC deadline exemptions on or off without restarting DSH (owner-only when remote). */
  @Remote
  setGlobalEnabled(enabled: boolean): BetterPtcStatus {
    this.assertOwnerWhenRemote()
    this.exemption.setGlobalEnabled(enabled)
    this.emitScopeChanged()
    return this.getStatus()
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
  interface Events {
    /** Emitted whenever betterPtc scope filter or globalEnabled changes. */
    'better-ptc/scope-changed'(status: BetterPtcStatus): void
  }

  interface Context {
    /** Mounted PTC runtime, supplied by the host PTC row. */
    ptcRuntime: PtcRuntimeLike
    /** This bundle's singleton deadline exemption service. */
    betterPtc: BetterPtc
  }
}

interface LoaderEntryLike {
  options?: { name?: unknown; disabled?: unknown }
  disabled?: unknown
}

interface LoaderServiceLike {
  entries?(): Iterable<LoaderEntryLike>
}

interface TypertRegisterLike {
  getPackage?(packageName: string, face?: 'host' | 'client'): unknown
  register?(contribution: TypertContribution): unknown
}

function isManagedByTypertLoader(ctx: Context): boolean {
  const loader = (ctx as { get?: (key: string) => unknown }).get?.('loader') as LoaderServiceLike | undefined
  if (typeof loader?.entries !== 'function') return false
  try {
    for (const entry of loader.entries()) {
      const entryName = entry?.options?.name
      const disabled = entry?.disabled === true || entry?.options?.disabled === true
      if (entryName === '@deepseek-ai/dsh-typert-loader' && !disabled) {
        return true
      }
    }
  } catch {
    return false
  }
  return false
}

function mountTypertContribution(ctx: Context): void {
  if (typeof ctx.inject !== 'function') return
  ctx.inject(['typert' as never], (inner) => {
    if (isManagedByTypertLoader(inner)) return
    const typert = (inner as { get?: (key: string) => unknown }).get?.('typert') as TypertRegisterLike | undefined
    if (typeof typert?.register !== 'function') return
    if (typert.getPackage?.(TYPERT.package, 'host') !== undefined) return
    typert.register(TYPERT)
  })
}

/** Register the singleton service row and its Typert contribution. */
export function apply(ctx: Context): void {
  ctx.plugin(BetterPtc)
  mountTypertContribution(ctx)
}
