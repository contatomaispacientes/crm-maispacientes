import type { McpAuthDecisionResponse, McpAuthorizationDto, McpAuthRequestView } from '@crmsociais/shared';
import { del, get, post } from '@/lib/api';

const enc = encodeURIComponent;

/** Chamadas do conector MCP feitas pelo web (spec 14, seção 3.3). */
export const mcpApi = {
  /** Dados da tela de consentimento; 404 quando o pedido venceu ou já foi usado. */
  request: (id: string, signal?: AbortSignal) =>
    get<McpAuthRequestView>(`/mcp/requests/${enc(id)}`, undefined, signal),
  approve: (id: string) => post<McpAuthDecisionResponse>(`/mcp/requests/${enc(id)}/approve`),
  deny: (id: string) => post<McpAuthDecisionResponse>(`/mcp/requests/${enc(id)}/deny`),

  /** Conexões do Claude da agência (MCP-01.7). */
  listAuthorizations: (signal?: AbortSignal) =>
    get<{ items: McpAuthorizationDto[] }>('/mcp-authorizations', undefined, signal),
  revokeAuthorization: (id: string) => del(`/mcp-authorizations/${enc(id)}`),
};

export const mcpKeys = {
  request: (id: string) => ['mcp-request', id] as const,
  authorizations: ['mcp-authorizations'] as const,
};

/** Código da API quando um MEMBER tenta autorizar (MCP-01.3). */
export const MCP_OWNER_OR_ADMIN_REQUIRED = 'MCP_OWNER_OR_ADMIN_REQUIRED';

/** Só segue para a URL de retorno devolvida pela API se ela for http(s) (nunca `javascript:`). */
export function isSafeRedirectUrl(raw: string): boolean {
  try {
    const url = new URL(raw);
    return url.protocol === 'https:' || url.protocol === 'http:';
  } catch {
    return false;
  }
}
