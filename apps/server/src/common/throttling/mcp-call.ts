/**
 * Pedidos JSON-RPC de `POST /api/mcp` (spec 14, MCP-05.3): só `tools/call` conta no limite das
 * ferramentas (`mcp_tools`), e só a chamada de `enviar_midia` conta no de mídia (`mcp_media`). O
 * corpo ainda não foi validado aqui: qualquer forma estranha não conta como chamada.
 */
export function isMcpToolCall(body: unknown, tool?: string): boolean {
  const messages = Array.isArray(body) ? (body as unknown[]) : [body];
  return messages.some((message) => {
    if (typeof message !== 'object' || message === null) return false;
    const { method, params } = message as { method?: unknown; params?: unknown };
    if (method !== 'tools/call') return false;
    if (tool === undefined) return true;
    return typeof params === 'object' && params !== null && (params as { name?: unknown }).name === tool;
  });
}
