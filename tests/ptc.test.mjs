/** Unit tests for the shared runtime exemption registry. */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Context } from '@deepseek-ai/cordis'
import { BetterPtc, createRuntimeExemption, inject, name } from '../lib/index.js'

const delay = ms => new Promise((resolve) => {
  const timer = setTimeout(resolve, ms)
  timer.unref?.()
})

class FakeRuntime {
  lastSpec

  get timeout() {
    return { defaultMs: 100, maxMs: 1000 }
  }

  async run(spec) {
    this.lastSpec = spec
    const functions = spec.bindings?.[0]?.functions ?? {}
    const target = spec.program === 'ask_ok' ? 'ask_user_question'
      : spec.program === 'plan_ok' ? 'exit_plan_mode'
      : spec.program === 'hold_ok' ? 'hold'
        : 'wait_agent'

    if (spec.program === 'wait_pair') {
      const value = await Promise.all([functions.wait_agent({}), functions.ask_user_question({})])
      return { logs: [], value }
    }

    const fn = functions[target]
    if (typeof fn !== 'function') return { logs: [], value: 'missing' }
    const aborted = new Promise((resolve) => {
      const signal = spec.signal
      if (signal === undefined) return
      const fail = () => resolve({ logs: [], error: { kind: 'abort', message: String(signal.reason) } })
      if (signal.aborted) fail()
      else signal.addEventListener('abort', fail, { once: true })
    })
    const value = await Promise.race([fn({}), aborted])
    if (value !== null && typeof value === 'object' && 'error' in value) return value
    if (spec.program === 'wait_then_hold') {
      const after = await Promise.race([aborted, delay(200).then(() => 'ok')])
      if (after !== 'ok') return after
    }
    return { logs: [], value }
  }
}

const runtimeClass = () => class extends FakeRuntime {}
const specFor = (program, functions, timeoutMs, signal) => ({
  program,
  bindings: [{ global: 'tools', functions }],
  timeoutMs,
  ...signal === undefined ? {} : { signal },
})

test('BetterPtc owns exit_plan_mode without external registrations and restores on unload', async () => {
  const ctx = new Context()
  const Runtime = runtimeClass()
  const runtime = new Runtime()
  ctx.provide('ptcRuntime', runtime)
  const proto = Object.getPrototypeOf(runtime)
  const original = proto.run
  new BetterPtc(ctx)
  try {
    assert.notEqual(proto.run, original)
    const result = await runtime.run(specFor('plan_ok', {
      exit_plan_mode: async () => { await delay(100); return { approved: false } },
    }, 20))
    assert.deepEqual(result.value, { approved: false })
    assert.equal(result.error, undefined)
  } finally {
    await ctx.fiber.dispose()
  }
  assert.equal(proto.run, original)
})

test('row contract: name and ptcRuntime injection', () => {
  assert.equal(name, 'dsh-better-ptc')
  assert.deepEqual(inject, ['ptcRuntime'])
})

test('two registered names share one wrapper and both waits are exempt', async () => {
  const Runtime = runtimeClass()
  const runtime = new Runtime()
  const proto = Object.getPrototypeOf(runtime)
  const original = proto.run
  const exemption = createRuntimeExemption(runtime)
  const unregisterWait = exemption.register('wait_agent')
  const unregisterAsk = exemption.register('ask_user_question')
  assert.notEqual(proto.run, original)
  try {
    const wait = await runtime.run(specFor('wait_ok', {
      wait_agent: async () => { await delay(150); return 'wait-done' },
    }, 40))
    assert.deepEqual(wait, { logs: [], value: 'wait-done' })
    const ask = await runtime.run(specFor('ask_ok', {
      ask_user_question: async () => { await delay(120); return 'ask-done' },
    }, 40))
    assert.deepEqual(ask, { logs: [], value: 'ask-done' })
  } finally {
    unregisterWait()
    unregisterAsk()
  }
  assert.equal(proto.run, original)
})

test('a normal binding still expires while an exempt name is registered', async () => {
  const Runtime = runtimeClass()
  const runtime = new Runtime()
  const exemption = createRuntimeExemption(runtime)
  const unregister = exemption.register('wait_agent')
  try {
    const result = await runtime.run(specFor('hold_ok', {
      wait_agent: async () => 'unused',
      hold: async () => { await delay(200); return 'held' },
    }, 40))
    assert.equal(result.error?.kind, 'timeout')
    assert.equal(result.error.message, 'execution deadline reached (40ms)')
  } finally {
    unregister()
  }
})

test('resumed budget still expires after an exempt wait', async () => {
  const Runtime = runtimeClass()
  const runtime = new Runtime()
  const exemption = createRuntimeExemption(runtime)
  const unregister = exemption.register('wait_agent')
  try {
    const result = await runtime.run(specFor('wait_then_hold', {
      wait_agent: async () => { await delay(80); return 'waited' },
    }, 40))
    assert.equal(result.error?.kind, 'timeout')
  } finally {
    unregister()
  }
})

test('outer abort stays abort', async () => {
  const Runtime = runtimeClass()
  const runtime = new Runtime()
  const exemption = createRuntimeExemption(runtime)
  const unregister = exemption.register('wait_agent')
  const controller = new AbortController()
  const pending = runtime.run(specFor('wait_ok', {
    wait_agent: async () => { await delay(200); return 'late' },
  }, 500, controller.signal))
  setTimeout(() => controller.abort('user stop'), 20)
  try {
    const result = await pending
    assert.equal(result.error?.kind, 'abort')
    assert.equal(result.error.message, 'user stop')
  } finally {
    unregister()
  }
})

test('no registered name and timeoutMs null pass through', async () => {
  const Runtime = runtimeClass()
  const runtime = new Runtime()
  const exemption = createRuntimeExemption(runtime)
  const hold = async () => 'held'
  const wait = async () => 'done'
  const normal = await runtime.run(specFor('hold_ok', { hold }, 40))
  assert.deepEqual(normal, { logs: [], value: 'held' })
  assert.equal(runtime.lastSpec.timeoutMs, 40)
  assert.equal(runtime.lastSpec.bindings[0].functions.hold, hold)
  const unregister = exemption.register('wait_agent')
  try {
    const nullBudget = await runtime.run(specFor('wait_ok', { wait_agent: wait }, null))
    assert.deepEqual(nullBudget, { logs: [], value: 'done' })
    assert.equal(runtime.lastSpec.timeoutMs, null)
    assert.equal(runtime.lastSpec.bindings[0].functions.wait_agent, wait)
  } finally {
    unregister()
  }
})

test('single unregister keeps the other name; last unregister restores', async () => {
  const Runtime = runtimeClass()
  const runtime = new Runtime()
  const proto = Object.getPrototypeOf(runtime)
  const original = proto.run
  const exemption = createRuntimeExemption(runtime)
  const unregisterWait = exemption.register('wait_agent')
  const unregisterAsk = exemption.register('ask_user_question')
  unregisterWait()
  assert.notEqual(proto.run, original)
  const result = await runtime.run(specFor('ask_ok', {
    ask_user_question: async () => { await delay(80); return 'still' },
  }, 40))
  assert.deepEqual(result, { logs: [], value: 'still' })
  unregisterAsk()
  assert.equal(proto.run, original)
})

test('unsupported runtime is a no-op', () => {
  const runtime = { async run() { return { logs: [], value: 'plain' } } }
  const original = runtime.run
  const exemption = createRuntimeExemption(runtime)
  const unregister = exemption.register('wait_agent')
  assert.equal(runtime.run, original)
  unregister()
  exemption.dispose()
  assert.equal(runtime.run, original)
})

test('duplicate register/unregister is refcounted and idempotent', async () => {
  const Runtime = runtimeClass()
  const runtime = new Runtime()
  const proto = Object.getPrototypeOf(runtime)
  const original = proto.run
  const exemption = createRuntimeExemption(runtime)
  const first = exemption.register('wait_agent')
  const second = exemption.register('wait_agent')
  first()
  first()
  assert.notEqual(proto.run, original)
  const result = await runtime.run(specFor('wait_ok', {
    wait_agent: async () => { await delay(80); return 'kept' },
  }, 40))
  assert.deepEqual(result, { logs: [], value: 'kept' })
  second()
  assert.equal(proto.run, original)
})

test('cordis patch contains exactly one stable row', async () => {
  const { readFileSync } = await import('node:fs')
  const yaml = (await import('js-yaml')).default
  const rows = yaml.load(readFileSync(new URL('../cordis.patch.yml', import.meta.url), 'utf8'))
  const inserted = rows.flatMap(entry => entry.insert ?? []).map(row => [row.id, row.name])
  assert.deepEqual(inserted, [['dsh-better-ptc', 'dsh-better-ptc']])
})

test('setScopeFilter restricts exit_plan_mode and registered tools to matching sessions and hot-switches cleanly', async () => {
  const ctx = new Context()
  const Runtime = runtimeClass()
  const runtime = new Runtime()
  ctx.provide('ptcRuntime', runtime)
  const service = new BetterPtc(ctx)
  const unregisterAsk = service.register('ask_user_question')

  try {
    assert.equal(service.isGlobalEnabled(), true)
    assert.equal(service.getScopeFilter(), null)

    const appCenterSessions = new Set(['app-center-sess'])
    service.setScopeFilter(({ sessionId }) => sessionId !== undefined && appCenterSessions.has(sessionId))
    assert.equal(typeof service.getScopeFilter(), 'function')

    const generalSpec = {
      ...specFor('plan_ok', {
        exit_plan_mode: async () => { await delay(80); return { approved: true } },
      }, 30),
      sandboxPolicy: { mode: 'danger-full-access', sessionId: 'general-sess' },
    }
    const appCenterSpec = {
      ...specFor('plan_ok', {
        exit_plan_mode: async () => { await delay(80); return { approved: true } },
      }, 30),
      sandboxPolicy: { mode: 'danger-full-access', sessionId: 'app-center-sess' },
    }

    assert.equal(service.isExemptAllowed('exit_plan_mode', generalSpec), false)
    assert.equal(service.isExemptAllowed('exit_plan_mode', appCenterSpec), true)
    assert.equal(service.isExemptAllowed('ask_user_question', generalSpec), false)
    assert.equal(service.isExemptAllowed('ask_user_question', appCenterSpec), true)

    // Non-matching session passes straight through to original runtime untouched (timeoutMs unchanged, binding unwrapped)
    const generalFn = generalSpec.bindings[0].functions.exit_plan_mode
    await runtime.run(generalSpec)
    assert.equal(runtime.lastSpec.timeoutMs, 30, 'non-matching session keeps original timeoutMs')
    assert.equal(runtime.lastSpec.bindings[0].functions.exit_plan_mode, generalFn, 'non-matching session keeps original binding')

    // Matching session gets paused deadline
    const appCenterRes = await runtime.run(appCenterSpec)
    assert.deepEqual(appCenterRes.value, { approved: true })
    assert.equal(appCenterRes.error, undefined)
    assert.equal(runtime.lastSpec.timeoutMs, null)

    // Hot-switch back to global 'all' (null) without restart -> general session is exempt immediately
    service.setScopeFilter(null)
    assert.equal(service.isExemptAllowed('exit_plan_mode', generalSpec), true)
    const generalAfter = await runtime.run(generalSpec)
    assert.deepEqual(generalAfter.value, { approved: true })
    assert.equal(runtime.lastSpec.timeoutMs, null)
  } finally {
    unregisterAsk()
    await ctx.fiber.dispose()
  }
})

test('setGlobalEnabled toggles all exemptions including exit_plan_mode live', async () => {
  const ctx = new Context()
  const Runtime = runtimeClass()
  const runtime = new Runtime()
  ctx.provide('ptcRuntime', runtime)
  const service = new BetterPtc(ctx)
  try {
    service.setGlobalEnabled(false)
    assert.equal(service.isGlobalEnabled(), false)
    const spec = specFor('plan_ok', {
      exit_plan_mode: async () => 'done',
    }, 40)
    assert.equal(service.isExemptAllowed('exit_plan_mode', spec), false)
    await runtime.run(spec)
    assert.equal(runtime.lastSpec.timeoutMs, 40)
    assert.equal(runtime.lastSpec.bindings[0].functions.exit_plan_mode, spec.bindings[0].functions.exit_plan_mode)

    service.setGlobalEnabled(true)
    assert.equal(service.isExemptAllowed('exit_plan_mode', spec), true)
    await runtime.run(spec)
    assert.equal(runtime.lastSpec.timeoutMs, null)
  } finally {
    await ctx.fiber.dispose()
  }
})

test('per-tool register shouldExempt predicate filters dynamically without affecting other tools', async () => {
  const Runtime = runtimeClass()
  const runtime = new Runtime()
  const exemption = createRuntimeExemption(runtime)
  let allowAsk = false
  const stopPlan = exemption.register('exit_plan_mode')
  const stopAsk = exemption.register('ask_user_question', {
    shouldExempt: ({ sessionId }) => allowAsk || sessionId === 'vip',
  })
  try {
    // Mixed bindings: exit_plan_mode is allowed, ask_user_question is disallowed -> ask_user_question still times out!
    const denied = await runtime.run(specFor('ask_ok', {
      exit_plan_mode: async () => 'unused',
      ask_user_question: async () => { await delay(120); return 'too-late' },
    }, 30))
    assert.equal(denied.error?.kind, 'timeout')
    assert.equal(denied.error.message, 'execution deadline reached (30ms)')

    // Matching via stateOwner.session.id -> allowed
    const vipResult = await runtime.run({
      ...specFor('ask_ok', {
        ask_user_question: async () => { await delay(90); return 'vip-ok' },
      }, 30),
      stateOwner: { session: { id: 'vip' } },
    })
    assert.deepEqual(vipResult, { logs: [], value: 'vip-ok' })

    // Dynamic runtime flip -> allowed immediately
    allowAsk = true
    const allowedResult = await runtime.run(specFor('ask_ok', {
      ask_user_question: async () => { await delay(90); return 'dynamic-ok' },
    }, 30))
    assert.deepEqual(allowedResult, { logs: [], value: 'dynamic-ok' })
  } finally {
    stopPlan()
    stopAsk()
  }
})

test('setScopeFilter and register validate inputs', () => {
  const Runtime = runtimeClass()
  const exemption = createRuntimeExemption(new Runtime())
  assert.throws(() => exemption.setScopeFilter('invalid'), TypeError)
  assert.throws(() => exemption.register('ask_user_question', { shouldExempt: 'invalid' }), TypeError)
  exemption.dispose()
})
