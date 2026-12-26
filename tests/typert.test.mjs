/** Typert, Remote, owner-guard, and Cordis event tests for dsh-better-ptc. */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Context } from '@deepseek-ai/cordis'
import { isTypertRemoteMethod, remoteErrorOf, remoteMethods } from '@deepseek-ai/dsh-typert-protocol'
import { TypertRegistry } from '@deepseek-ai/dsh-typert-registry'
import { apply, BetterPtc } from '../lib/index.js'
import { TYPERT } from '../lib/typert.js'
import { TYPERT_REMOTE } from '../lib/remote.js'

class FakeRuntime {
  get timeout() {
    return { defaultMs: 100, maxMs: 1000 }
  }
  async run() {
    return { logs: [], value: 'ok' }
  }
}

test('BetterPtc extends TypertRemoteService with @Remote methods and registers TYPERT into TypertRegistry', async () => {
  const ctx = new Context()
  ctx.plugin(TypertRegistry)
  ctx.provide('ptcRuntime', new FakeRuntime())

  const fiber = ctx.plugin({ name: 'test-better-ptc', apply })
  await fiber
  await Promise.resolve()

  const service = ctx.get('betterPtc')
  assert.ok(service instanceof BetterPtc)
  assert.equal(service.typertRemote.serviceKey, 'betterPtc')
  assert.equal(service.typertRemote.namespace, 'betterPtc')
  assert.ok(service.typertRemote.service instanceof BetterPtc)

  const markers = remoteMethods(service)
  assert.deepEqual(
    markers.map(m => ({ method: m.method, kind: m.invocation.kind })),
    [
      { method: 'getStatus', kind: 'direct' },
      { method: 'setGlobalEnabled', kind: 'direct' },
    ],
  )

  const typert = ctx.get('typert')
  assert.ok(typert)
  const pkg = typert.getPackage('dsh-better-ptc', 'host')
  assert.ok(pkg)
  assert.equal(pkg.model.services[0].key, 'betterPtc')
  assert.equal(pkg.model.events[0].name, 'better-ptc/scope-changed')

  const statusDescriptor = typert.local.get('betterPtc/getStatus')
  const toggleDescriptor = typert.local.get('betterPtc/setGlobalEnabled')
  assert.ok(statusDescriptor)
  assert.ok(toggleDescriptor)
  assert.equal(isTypertRemoteMethod(statusDescriptor), true)
  assert.equal(isTypertRemoteMethod(toggleDescriptor), true)

  const schemaRecord = typert.resolve('dsh-better-ptc#BetterPtcStatus')
  assert.deepEqual(
    schemaRecord.schema.parse({
      globalEnabled: true,
      registeredTools: ['exit_plan_mode'],
      hasScopeFilter: false,
    }),
    {
      globalEnabled: true,
      registeredTools: ['exit_plan_mode'],
      hasScopeFilter: false,
    },
  )
  const jsonSchema = typert.toJSONSchema('dsh-better-ptc#BetterPtcStatus')
  assert.equal(jsonSchema.type, 'object')

  // Unloading the plugin withdraws the Typert contribution cleanly.
  await fiber.dispose()
  assert.equal(typert.getPackage('dsh-better-ptc', 'host'), undefined)
  assert.equal(typert.local.get('betterPtc/getStatus'), undefined)

  await ctx.fiber.dispose()
})

test('apply skips manual TYPERT registration when @deepseek-ai/dsh-typert-loader is active', async () => {
  const ctx = new Context()
  ctx.plugin(TypertRegistry)
  ctx.provide('ptcRuntime', new FakeRuntime())
  ctx.reflect.provide('loader', {
    entries: () => [{ options: { name: '@deepseek-ai/dsh-typert-loader' }, disabled: false }],
  })

  const fiber = ctx.plugin({ name: 'test-better-ptc-with-loader', apply })
  await fiber
  await Promise.resolve()

  const typert = ctx.get('typert')
  assert.equal(typert.getPackage('dsh-better-ptc', 'host'), undefined, 'must defer to dsh-typert-loader')
  assert.doesNotThrow(() => typert.register(TYPERT), 'dsh-typert-loader can register TYPERT without duplicate error')
  assert.ok(typert.getPackage('dsh-better-ptc', 'host'))

  await ctx.fiber.dispose()
})

test('apply is a graceful no-op for Typert when typert service is unavailable', async () => {
  const ctx = new Context()
  ctx.provide('ptcRuntime', new FakeRuntime())
  const fiber = ctx.plugin({ name: 'test-better-ptc-no-typert', apply })
  await fiber
  await Promise.resolve()
  const service = ctx.get('betterPtc')
  assert.ok(service)
  assert.deepEqual(service.getStatus(), {
    globalEnabled: true,
    registeredTools: ['exit_plan_mode'],
    hasScopeFilter: false,
  })
  await ctx.fiber.dispose()
})

test('TYPERT_REMOTE validates named inputs and results strictly and projects JSON Schema', () => {
  assert.equal(TYPERT_REMOTE.package, 'dsh-better-ptc')
  assert.equal(TYPERT.package, 'dsh-better-ptc')

  const getStatusMethod = TYPERT_REMOTE.methods['betterPtc/getStatus']
  const setGlobalMethod = TYPERT_REMOTE.methods['betterPtc/setGlobalEnabled']
  assert.ok(getStatusMethod)
  assert.ok(setGlobalMethod)

  assert.deepEqual(setGlobalMethod.input().create().parse({ enabled: false }), { enabled: false })
  assert.throws(() => setGlobalMethod.input({ strict: true }).create().parse({ enabled: true, extra: 1 }))
  assert.throws(() => setGlobalMethod.input().create().parse({ enabled: 'yes' }))
  assert.equal(setGlobalMethod.input().jsonSchema?.type, 'object')

  const statusResult = getStatusMethod.result.create().parse({
    globalEnabled: true,
    registeredTools: ['exit_plan_mode', 'ask_user_question'],
    hasScopeFilter: true,
  })
  assert.deepEqual(statusResult, {
    globalEnabled: true,
    registeredTools: ['exit_plan_mode', 'ask_user_question'],
    hasScopeFilter: true,
  })
  assert.throws(() => getStatusMethod.result.create().parse({ globalEnabled: 'nope' }))
})

test('setGlobalEnabled enforces owner principal on remote calls while getStatus stays readable', async () => {
  const ctx = new Context()
  ctx.provide('ptcRuntime', new FakeRuntime())
  const service = new BetterPtc(ctx)

  try {
    // 1. In-process call (invocation === undefined) succeeds
    const afterInProcess = service.setGlobalEnabled(false)
    assert.deepEqual(afterInProcess, {
      globalEnabled: false,
      registeredTools: ['exit_plan_mode'],
      hasScopeFilter: false,
    })

    // 2. Remote owner call succeeds
    const ownerCtx = ctx.extend({
      invocation: {
        request: { namespace: 'betterPtc', method: 'setGlobalEnabled', args: { enabled: true } },
        service: 'betterPtc',
        peer: {
          id: 'peer-owner',
          ctx,
          principal: { kind: 'owner' },
          signal: new AbortController().signal,
          interactions: 'answer',
          dispose: async () => {},
        },
        signal: new AbortController().signal,
        uplink: async function* () {},
      },
    })
    const afterOwner = ownerCtx.get('betterPtc').setGlobalEnabled(true)
    assert.equal(afterOwner.globalEnabled, true)

    // 3. Remote non-owner call throws RemoteError('better-ptc/forbidden')
    const guestCtx = ctx.extend({
      invocation: {
        request: { namespace: 'betterPtc', method: 'setGlobalEnabled', args: { enabled: false } },
        service: 'betterPtc',
        peer: {
          id: 'peer-guest',
          ctx,
          principal: { kind: 'guest' },
          signal: new AbortController().signal,
          interactions: 'none',
          dispose: async () => {},
        },
        signal: new AbortController().signal,
        uplink: async function* () {},
      },
    })
    let caught
    try {
      guestCtx.get('betterPtc').setGlobalEnabled(false)
    } catch (error) {
      caught = error
    }
    const remoteErr = remoteErrorOf(caught)
    assert.ok(remoteErr, 'non-owner write must throw a RemoteError')
    assert.equal(remoteErr.code, 'better-ptc/forbidden')
    assert.equal(service.isGlobalEnabled(), true, 'state must remain unchanged after forbidden remote write')

    // 4. Read-only getStatus works for non-owner callers
    assert.deepEqual(guestCtx.get('betterPtc').getStatus(), {
      globalEnabled: true,
      registeredTools: ['exit_plan_mode'],
      hasScopeFilter: false,
    })
  } finally {
    await ctx.fiber.dispose()
  }
})

test('emits Cordis event better-ptc/scope-changed on setScopeFilter and setGlobalEnabled', async () => {
  const ctx = new Context()
  ctx.provide('ptcRuntime', new FakeRuntime())
  const service = new BetterPtc(ctx)
  const events = []
  ctx.on('better-ptc/scope-changed', (status) => {
    events.push(status)
  })

  try {
    service.setScopeFilter(({ sessionId }) => sessionId === 's1')
    service.setGlobalEnabled(false)
    service.setScopeFilter(null)
    service.setGlobalEnabled(true)

    assert.deepEqual(events, [
      { globalEnabled: true, registeredTools: ['exit_plan_mode'], hasScopeFilter: true },
      { globalEnabled: false, registeredTools: ['exit_plan_mode'], hasScopeFilter: true },
      { globalEnabled: false, registeredTools: ['exit_plan_mode'], hasScopeFilter: false },
      { globalEnabled: true, registeredTools: ['exit_plan_mode'], hasScopeFilter: false },
    ])
  } finally {
    await ctx.fiber.dispose()
  }
})
