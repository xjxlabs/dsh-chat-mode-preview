/** Fixed Windows Web Chat RPC admission, evaluated before argument lookup. */
import type { InvokeRemoteRequest } from './types.ts'

const endpoints = new Set([
  'session/list', 'session/create', 'session/modelCatalog', 'session/selectModel', 'session/rename',
  'session/prompt', 'session/cancel', 'session/page', 'session/follow', 'session/control', 'session/updateQueue', 'session/attachment',
  'agentPresets/list', 'agentPresets/read',
  'settings/describe', 'settings/update', 'settings/replace', 'settings/mutate',
  'credentials/describe', 'credentials/set', 'credentials/unset',
  'llm/listProviders', 'llm/listConfigurableProviders', 'commands/list',
  'workspace/follow', 'session/canOpenWorkspacePath', 'settings/canOpenAgentPresetDirectory',
])
const writableSettings = new Set(['agent-default-model', 'llm-deepseek', 'locale', 'ui-theme', 'ui-onboarding'])

/**
 * Admit only the delivery RPC vocabulary; domain validation still follows.
 * @param request - decoded request before provider or Agent lookup.
 * @returns whether the fixed delivery profile permits this request.
 */
export function admitsWebChat(request: InvokeRemoteRequest): boolean {
  const endpoint = request.namespace + '/' + request.method
  if (!endpoints.has(endpoint)) return false
  if (request.namespace === 'settings' && ['update', 'replace', 'mutate'].includes(request.method)) {
    return typeof request.args.ns === 'string' && writableSettings.has(request.args.ns)
  }
  if (endpoint === 'session/create') {
    const value = request.args.request
    if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
    const fields = value as Record<string, unknown>
    return typeof fields.sessionId === 'string' && fields.sessionId.length > 0
      && fields.workspaceId === undefined
      && (fields.agentPreset === undefined || fields.agentPreset === 'no-workspace-chat')
  }
  return true
}
