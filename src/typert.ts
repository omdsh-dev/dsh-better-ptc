/** Host Typert contribution for dsh-better-ptc. */
import type { TypertContribution } from '@deepseek-ai/dsh-typert-registry/types'
import { createBetterPtcStatusSchema, TYPERT_REMOTE } from './remote.js'

export const TYPERT: TypertContribution = {
  package: 'dsh-better-ptc',
  face: 'host',
  schemas: [
    {
      name: 'BetterPtcStatus',
      create: createBetterPtcStatusSchema,
    },
  ],
  get invocations() {
    return TYPERT_REMOTE.descriptors
  },
  model: {
    services: [
      {
        key: 'betterPtc',
        exportName: 'BetterPtc',
        description: 'Shared host service that exempts blocking tools from the PTC run_code elapsed deadline.',
        summary: 'Shared host service that exempts blocking tools from the PTC run_code elapsed deadline.',
        tags: [],
        members: [
          {
            kind: 'method',
            name: 'getStatus',
            signature: '@Remote getStatus(): BetterPtcStatus',
            summary: 'Read current global exemption toggle, registered tool names, and scope filter status.',
          },
          {
            kind: 'method',
            name: 'setGlobalEnabled',
            signature: '@Remote setGlobalEnabled(enabled: boolean): BetterPtcStatus',
            summary: 'Hot-toggle all PTC deadline exemptions on or off without restarting DSH.',
          },
          {
            kind: 'method',
            name: 'register',
            signature: 'register(toolName: string, options?: RegisterExemptionOptions): () => void',
            summary: 'Exempt one blocking tool from the PTC elapsed deadline.',
          },
          {
            kind: 'method',
            name: 'setScopeFilter',
            signature: 'setScopeFilter(predicate: PtcScopeFilter | null): void',
            summary: 'Set a global runtime scope filter across all exempted tools.',
          },
          {
            kind: 'method',
            name: 'getScopeFilter',
            signature: 'getScopeFilter(): PtcScopeFilter | null',
            summary: 'Read the active global scope filter, or null when all sessions are in scope.',
          },
          {
            kind: 'method',
            name: 'isGlobalEnabled',
            signature: 'isGlobalEnabled(): boolean',
            summary: 'Whether PTC deadline exemptions are globally enabled.',
          },
          {
            kind: 'method',
            name: 'isExemptAllowed',
            signature: 'isExemptAllowed(toolName: string, spec?: RuntimeSpec): boolean',
            summary: 'Evaluate whether toolName is currently allowed to pause the deadline for spec.',
          },
        ],
        types: [
          {
            name: 'BetterPtcStatus',
            declaration: 'interface BetterPtcStatus { readonly globalEnabled: boolean; readonly registeredTools: readonly string[]; readonly hasScopeFilter: boolean }',
          },
        ],
      },
    ],
    events: [
      {
        name: 'better-ptc/scope-changed',
        mode: 'emit',
        signature: '(status: BetterPtcStatus) => void',
        description: 'Emitted whenever betterPtc scope filter or globalEnabled changes.',
        summary: 'Emitted whenever betterPtc scope filter or globalEnabled changes.',
        tags: [],
      },
    ],
    objects: [],
  },
}

export default TYPERT
