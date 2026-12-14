// A stand-in for Builtiz that answers the command line's calls the way the real API does: its descriptions, a code,
// the token route (device code, renewal), the hand-back, and MCP tool calls. Tests change its state to make each case.

const SERVER = 'https://app.builtiz.test/mcp';
export { SERVER };

export function fakeBuiltiz() {
  const state = {
    calls: [],
    /** What the token route answers for the device code, in order; the last repeats. */
    pollAnswers: [{ error: 'authorization_pending' }],
    /** Changes to the two descriptions, to test a server that names another resource or sign-in server. */
    resourceBody: {},
    serverBody: {},
    codeBody: {},
    scope: 'offline_access drafts posts',
    tokens: 0,
    refreshes: 0,
    liveRefresh: new Set(),
    liveAccess: new Set(),
    revoked: [],
    tools: [],
    toolAnswers: {},
    /** Tool calls refused with 401 while the key is in this set. */
    refuseKeys: new Set(),
  };
  const json = (status, body, headers = {}) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });
  const issue = () => {
    state.tokens += 1;
    const access = `access-${state.tokens}`;
    const refresh = `refresh-${state.tokens}`;
    state.liveAccess.add(access);
    state.liveRefresh.add(refresh);
    return { access_token: access, refresh_token: refresh, token_type: 'Bearer', expires_in: 900, scope: state.scope };
  };
  const fetchImpl = async (input, init = {}) => {
    const url = new URL(String(input));
    const body = typeof init.body === 'string' ? init.body : '';
    state.calls.push({ method: init.method ?? 'GET', url: url.href, body, headers: init.headers ?? {} });
    if (url.pathname === '/.well-known/oauth-protected-resource/mcp') return json(200, { resource: SERVER, authorization_servers: ['https://app.builtiz.test/api/auth'], ...state.resourceBody });
    if (url.pathname === '/.well-known/oauth-authorization-server/api/auth') {
      return json(200, {
        issuer: 'https://app.builtiz.test/api/auth',
        token_endpoint: 'https://app.builtiz.test/api/auth/oauth2/token',
        revocation_endpoint: 'https://app.builtiz.test/api/auth/oauth2/revoke',
        device_authorization_endpoint: 'https://app.builtiz.test/api/auth/device/code',
        ...state.serverBody,
      });
    }
    if (url.pathname === '/api/auth/device/code') {
      return json(200, { device_code: 'device-secret', user_code: 'WDJBMJHT', verification_uri: 'https://app.builtiz.test/assistants/code', verification_uri_complete: 'https://app.builtiz.test/assistants/code?user_code=WDJBMJHT', expires_in: 600, interval: 5, ...state.codeBody });
    }
    if (url.pathname === '/api/auth/oauth2/token') {
      const fields = new URLSearchParams(body);
      if (fields.get('grant_type') === 'urn:ietf:params:oauth:grant-type:device_code') {
        const next = state.pollAnswers.length > 1 ? state.pollAnswers.shift() : state.pollAnswers[0];
        return next.ok ? json(200, issue()) : json(400, next);
      }
      if (fields.get('grant_type') === 'refresh_token') {
        if (state.renewalsDown) throw new TypeError('fetch failed');
        if (state.renewalRefusal) return json(400, { error: state.renewalRefusal });
        state.refreshes += 1;
        const old = fields.get('refresh_token');
        if (!state.liveRefresh.has(old)) return json(400, { error: 'invalid_grant' });
        state.liveRefresh.delete(old);
        return json(200, issue());
      }
    }
    if (url.pathname === '/api/auth/oauth2/revoke') {
      const token = new URLSearchParams(body).get('token');
      state.revoked.push(token);
      state.liveRefresh.delete(token);
      return new Response(null, { status: 200 });
    }
    if (url.pathname === '/mcp') {
      const message = JSON.parse(body);
      const key = (init.headers?.authorization ?? '').replace(/^Bearer /, '');
      const { name, arguments: args } = message.params;
      if (name !== 'preview_post' && (!state.liveAccess.has(key) || state.refuseKeys.has(key))) return json(401, { error: 'invalid_token' }, { 'www-authenticate': 'Bearer error="invalid_token"' });
      state.tools.push({ name, args, key });
      const result = state.toolAnswers[name] ?? { content: [{ type: 'text', text: `${name} done. Nothing was changed.` }] };
      return new Response(`event: message\ndata: ${JSON.stringify({ jsonrpc: '2.0', id: message.id, result })}\n\n`, { status: 200, headers: { 'content-type': 'text/event-stream' } });
    }
    return json(404, { message: 'not found' });
  };
  return { state, fetch: fetchImpl };
}

/** Streams that keep what the command line writes. */
export function terminal({ tty = false, input = '' } = {}) {
  const output = { out: '', err: '' };
  const stdin = (async function* () {
    if (input) yield input;
  })();
  stdin.isTTY = tty;
  return {
    output,
    io: {
      stdout: { write: (text) => (output.out += text) },
      stderr: { write: (text) => (output.err += text) },
      stdin,
    },
  };
}
