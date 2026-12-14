// Calls one of Builtiz's MCP tools: the same tools, and the same rules, as every other AI assistant (allowed social
// accounts, the 10 a day, Drafts only, "Scheduled by", Disconnect). One POST per call; the server keeps no session.

const PROTOCOL = '2025-06-18';
let nextId = 1;

export class ToolError extends Error {
  /** @param {string} message @param {'signed_out' | 'unreachable' | 'too_many'} code */
  constructor(message, code) {
    super(message);
    this.code = code;
  }
}

/** The JSON-RPC message with this id, from a JSON answer or an event stream. */
export function readAnswer(contentType, text, id) {
  if (/^text\/event-stream\b/i.test(contentType ?? '')) {
    for (const event of text.split(/\r?\n\r?\n/)) {
      const data = event
        .split(/\r?\n/)
        .filter((line) => line.startsWith('data:'))
        .map((line) => line.slice(5).replace(/^ /, ''))
        .join('\n');
      if (!data) continue;
      try {
        const message = JSON.parse(data);
        if (message?.id === id) return message;
      } catch {}
    }
    return undefined;
  }
  try {
    const message = JSON.parse(text);
    return Array.isArray(message) ? message.find((one) => one?.id === id) : message;
  } catch {
    return undefined;
  }
}

/**
 * Calls a tool. Answers `{ text, data, refused }`: Builtiz's own sentence (and the data as JSON after it), the
 * structured data, and whether Builtiz refused. Throws `ToolError` with `signed_out` on 401, so the caller can renew
 * the key once and call again.
 */
export async function callTool(server, accessToken, name, args = {}, fetchImpl = fetch) {
  const id = nextId++;
  let response;
  try {
    response = await fetchImpl(server, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        'mcp-protocol-version': PROTOCOL,
        ...(accessToken ? { authorization: `Bearer ${accessToken}` } : {}),
      },
      body: JSON.stringify({ jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args } }),
      signal: AbortSignal.timeout(60_000),
    });
  } catch {
    throw new ToolError(`Builtiz at ${server} did not answer. Nothing was changed. Check your connection and try again in 1 minute.`, 'unreachable');
  }
  if (response.status === 401) throw new ToolError('Your sign-in ended. Run builtiz login to sign in again.', 'signed_out');
  if (response.status === 403 && /insufficient_scope/i.test(response.headers.get('www-authenticate') ?? '')) {
    throw new ToolError('This computer was signed in before you allowed it to schedule. Nothing was changed. Run builtiz login to use the new permission.', 'signed_out');
  }
  const text = await response.text();
  const message = readAnswer(response.headers.get('content-type'), text, id);
  if (response.status === 429) throw new ToolError('Builtiz is getting too many requests from this computer. Nothing was changed. Try again in 1 minute.', 'too_many');
  if (!message) throw new ToolError(`Builtiz at ${server} gave an answer the command line cannot read. Nothing was changed. Try again in 1 minute.`, 'unreachable');
  if (message.error) return { text: "Builtiz couldn't read this command's details. Nothing was changed. Check the ids and the time, then try again.", data: undefined, refused: true };
  const result = message.result ?? {};
  const words = (result.content ?? []).filter((part) => part?.type === 'text').map((part) => part.text).join('\n');
  return { text: words, data: result.structuredContent, refused: result.isError === true };
}
