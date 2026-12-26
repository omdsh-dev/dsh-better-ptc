/** Client-mountable Typert Remote contract for dsh-better-ptc. */
import { z } from 'zod'
import {
  createTypertRemoteInfo,
  type RemoteResult,
  type TypertRemoteInfo,
  type TypertRemoteMethod,
} from '@deepseek-ai/dsh-typert-protocol'
import type { BetterPtcStatus } from './types.js'

let betterPtcStatusSchemaValue: z.ZodType<BetterPtcStatus> | undefined
export const createBetterPtcStatusSchema = (): z.ZodType<BetterPtcStatus> =>
  (betterPtcStatusSchemaValue ??= z.object({
    globalEnabled: z.boolean().describe('Whether PTC deadline exemptions are globally enabled.'),
    registeredTools: z.array(z.string()).describe('Exact tool names currently registered for deadline exemption.'),
    hasScopeFilter: z.boolean().describe('Whether a runtime global scope filter predicate is currently active.'),
  }))

let enabledParamSchemaValue: z.ZodType<boolean> | undefined
const createEnabledParamSchema = (): z.ZodType<boolean> =>
  (enabledParamSchemaValue ??= z.boolean().describe('Whether to globally enable PTC deadline exemptions.'))

const BETTER_PTC_STATUS_JSON_SCHEMA = {
  type: 'object',
  properties: {
    globalEnabled: {
      type: 'boolean',
      description: 'Whether PTC deadline exemptions are globally enabled.',
    },
    registeredTools: {
      type: 'array',
      items: { type: 'string' },
      description: 'Exact tool names currently registered for deadline exemption.',
    },
    hasScopeFilter: {
      type: 'boolean',
      description: 'Whether a runtime global scope filter predicate is currently active.',
    },
  },
  required: ['globalEnabled', 'registeredTools', 'hasScopeFilter'],
  additionalProperties: true,
} as const

declare module '@deepseek-ai/dsh-typert-protocol' {
  interface TypertRemoteNamespaceBetterPtc {
    getStatus: () => Promise<RemoteResult<BetterPtcStatus>>
    setGlobalEnabled: (enabled: boolean) => Promise<RemoteResult<BetterPtcStatus>>
  }
  interface TypertRemoteMap {
    'betterPtc/getStatus': () => Promise<RemoteResult<BetterPtcStatus>>
    'betterPtc/setGlobalEnabled': (enabled: boolean) => Promise<RemoteResult<BetterPtcStatus>>
  }
  interface TypertRemoteNamespaceMap {
    betterPtc: TypertRemoteNamespaceBetterPtc
  }
}

export type BetterPtcRemoteMethods = {
  readonly 'betterPtc/getStatus': TypertRemoteMethod<Record<string, never>, BetterPtcStatus>
  readonly 'betterPtc/setGlobalEnabled': TypertRemoteMethod<{ readonly enabled: boolean }, BetterPtcStatus>
}

export const TYPERT_REMOTE: TypertRemoteInfo<BetterPtcRemoteMethods> = createTypertRemoteInfo({
  package: 'dsh-better-ptc',
  methods: {
    'betterPtc/getStatus': {
      service: 'betterPtc',
      description: 'Read current global exemption toggle, registered tool names, and scope filter status.',
      invocation: { kind: 'direct' },
      parameters: [],
      result: {
        mode: 'strict',
        typeSymbol: 'dsh-better-ptc/types#BetterPtcStatus',
        create: createBetterPtcStatusSchema,
        description: 'Current betterPtc runtime status snapshot.',
        jsonSchema: BETTER_PTC_STATUS_JSON_SCHEMA,
      },
    },
    'betterPtc/setGlobalEnabled': {
      service: 'betterPtc',
      description: 'Hot-toggle all PTC deadline exemptions on or off without restarting DSH (owner-only when called remotely).',
      invocation: { kind: 'direct' },
      parameters: [
        {
          name: 'enabled',
          description: 'Whether to globally enable PTC deadline exemptions.',
          source: 'json',
          codec: {
            mode: 'strict',
            typeSymbol: 'dsh-better-ptc#betterPtc/setGlobalEnabled:enabled',
            create: createEnabledParamSchema,
            jsonSchema: { type: 'boolean' },
          },
          strictCodec: {
            mode: 'strict',
            typeSymbol: 'dsh-better-ptc#betterPtc/setGlobalEnabled:enabled',
            create: createEnabledParamSchema,
            jsonSchema: { type: 'boolean' },
          },
        },
      ],
      result: {
        mode: 'strict',
        typeSymbol: 'dsh-better-ptc/types#BetterPtcStatus',
        create: createBetterPtcStatusSchema,
        description: 'Updated betterPtc runtime status snapshot.',
        jsonSchema: BETTER_PTC_STATUS_JSON_SCHEMA,
      },
    },
  },
}, z) as TypertRemoteInfo<BetterPtcRemoteMethods>

export default TYPERT_REMOTE
