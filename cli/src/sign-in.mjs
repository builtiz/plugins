// Signing in with a code (OAuth 2.0 Device Authorization Grant, RFC 8628). Builtiz gives a code, the person allows it
// on Builtiz's own screen, and the command line collects a key that works only for Builtiz's MCP server, with what the
// person allowed. It never holds a full sign-in to Builtiz.

/** Builtiz's own command line, as Builtiz knows it. */
export const CLIENT_ID = 'builtiz-command-line';
/** What it asks for: renewing its key, writing drafts, and scheduling (Builtiz narrows it to what the person chooses). */
export const SCOPE = 'offline_access drafts posts';
const DEVICE_GRANT = 'urn:ietf:params:oauth:grant-type:device_code';
/** A key is renewed when it has less than this left. */
const RENEW_BEFORE_MS = 60_000;

export class SignInError extends Error {
  /** @param {string} message A sentence for the person. @param {string} [code] */
  constructor(message, code) {
    super(message);
    this.code = code;
  }
}

/** Builtiz did not answer, or answered something this tool cannot read. */
const notAnswered = (server) => new SignInError(`Builtiz at ${server} did not answer. Nothing was changed. Check your connection and try again in 1 minute.`, 'unreachable');

async function readJson(fetchImpl, url, init, server) {
  let response;
  try {
    response = await fetchImpl(url, { ...init, signal: AbortSignal.timeout(30_000) });
  } catch {
    throw notAnswered(server);
  }
  const body = await response.json().catch(() => undefined);
  return { status: response.status, ok: response.ok, body };
}

/** Only an https address, or http on this computer (a copy of Builtiz run for testing). */
function safeAddress(value) {
  try {
    const url = new URL(value);
    if (url.protocol === 'https:') return url;
    if (url.protocol === 'http:' && /^(localhost|127\.0\.0\.1|\[::1\])$/.test(url.hostname)) return url;
  } catch {}
  return undefined;
}

/**
 * Where to sign in, read from Builtiz's own descriptions (RFC 9728, RFC 8414), so a copy of Builtiz someone runs
 * themselves works with only its MCP address.
 */
/** Two addresses that name the same place, a closing / aside. */
function sameAddress(a, b) {
  if (typeof a !== 'string') return false;
  try {
    return new URL(a).href.replace(/\/$/, '') === new URL(b).href.replace(/\/$/, '');
  } catch {
    return false;
  }
}

export async function discover(server, fetchImpl = fetch) {
  const mcp = safeAddress(server);
  if (!mcp) throw new SignInError(`${server} is not an address the command line can use. Use https, like https://app.builtiz.com/mcp.`, 'bad_server');
  const resourceUrl = new URL(`/.well-known/oauth-protected-resource${mcp.pathname === '/' ? '' : mcp.pathname}`, mcp.origin);
  const resource = await readJson(fetchImpl, resourceUrl, { headers: { accept: 'application/json' } }, server);
  const issuer = safeAddress(resource.body?.authorization_servers?.[0] ?? '');
  if (!resource.ok || !issuer) throw notAnswered(server);
  const metadataUrl = new URL(`/.well-known/oauth-authorization-server${issuer.pathname === '/' ? '' : issuer.pathname}`, issuer.origin);
  const metadata = await readJson(fetchImpl, metadataUrl, { headers: { accept: 'application/json' } }, server);
  // The key is sent only where this server says, and only for this server: the description must name the address the
  // person gave, the sign-in server must be the one it lists, and every address it gives must be on that server's site.
  const sameSite = (address) => (address && address.origin === issuer.origin ? address : undefined);
  const device = sameSite(safeAddress(metadata.body?.device_authorization_endpoint ?? ''));
  const token = sameSite(safeAddress(metadata.body?.token_endpoint ?? ''));
  const revoke = sameSite(safeAddress(metadata.body?.revocation_endpoint ?? ''));
  if (!metadata.ok || !token || !sameAddress(metadata.body?.issuer, issuer.href) || !sameAddress(resource.body?.resource, mcp.href)) throw notAnswered(server);
  if (!device) throw new SignInError(`This copy of Builtiz does not offer signing in from a terminal yet. Nothing was changed.`, 'no_device_flow');
  return { resource: resource.body.resource, issuerOrigin: issuer.origin, deviceEndpoint: device.href, tokenEndpoint: token.href, revocationEndpoint: revoke?.href };
}

const form = (fields) => ({ method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' }, body: new URLSearchParams(fields).toString() });

/** Asks Builtiz for a code. Answers what the person needs to see and what the command line polls with. */
export async function requestCode(endpoints, server, fetchImpl = fetch) {
  const answer = await readJson(fetchImpl, endpoints.deviceEndpoint, form({ client_id: CLIENT_ID, scope: SCOPE, resource: endpoints.resource }), server);
  const body = answer.body ?? {};
  const typed = safeAddress(body.verification_uri ?? '');
  // The page to type the code on is Builtiz's own: never send the person to another site with a real code.
  const page = typed && (!endpoints.issuerOrigin || typed.origin === endpoints.issuerOrigin) ? typed : undefined;
  if (!answer.ok || typeof body.device_code !== 'string' || typeof body.user_code !== 'string' || !page) {
    if (answer.status === 429) throw new SignInError('Builtiz is getting too many sign-in requests from here. Nothing was changed. Try again in 1 minute.', 'too_many');
    throw notAnswered(server);
  }
  return {
    deviceCode: body.device_code,
    userCode: body.user_code,
    page: page.href,
    expiresInSeconds: Number.isFinite(body.expires_in) ? body.expires_in : 600,
    intervalSeconds: Number.isFinite(body.interval) && body.interval > 0 ? body.interval : 5,
  };
}

/** The code as the person reads it: two groups of 4. */
export const shownCode = (code) => (/^[A-Z0-9]{8}$/.test(code) ? `${code.slice(0, 4)}-${code.slice(4)}` : code);

/**
 * Waits for the person to allow or refuse the code, asking every `interval` seconds as Builtiz says (5 more after
 * "slow down"). Answers the kept sign-in. `sleep` and `now` are given by tests.
 */
export async function waitForYes(endpoints, server, code, { fetchImpl = fetch, sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)), now = Date.now } = {}) {
  let interval = code.intervalSeconds;
  const ends = now() + code.expiresInSeconds * 1000;
  for (;;) {
    await sleep(interval * 1000);
    if (now() > ends) throw new SignInError('The code ran out of time. Nothing was connected. Run builtiz login again.', 'expired');
    const answer = await readJson(fetchImpl, endpoints.tokenEndpoint, form({ grant_type: DEVICE_GRANT, device_code: code.deviceCode, client_id: CLIENT_ID }), server);
    if (answer.ok && typeof answer.body?.access_token === 'string') return keep(endpoints, server, answer.body, now);
    const error = answer.body?.error;
    if (error === 'authorization_pending') continue;
    if (error === 'slow_down') {
      interval += 5;
      continue;
    }
    if (error === 'access_denied') throw new SignInError('You chose Not now in Builtiz. Nothing was connected.', 'denied');
    if (error === 'expired_token') throw new SignInError('The code ran out of time. Nothing was connected. Run builtiz login again.', 'expired');
    if (answer.status >= 500 || answer.body === undefined) continue;
    throw new SignInError('Builtiz did not connect this computer. Nothing was changed. Run builtiz login again.', 'refused');
  }
}

function keep(endpoints, server, body, now) {
  return {
    server,
    resource: endpoints.resource,
    tokenEndpoint: endpoints.tokenEndpoint,
    revocationEndpoint: endpoints.revocationEndpoint,
    accessToken: body.access_token,
    accessExpiresAt: now() + (Number.isFinite(body.expires_in) ? body.expires_in : 900) * 1000,
    refreshToken: typeof body.refresh_token === 'string' ? body.refresh_token : undefined,
    scope: typeof body.scope === 'string' ? body.scope : '',
  };
}

/** Whether a kept key still has time left. */
export const stillGood = (signIn, now = Date.now) => signIn.accessExpiresAt - now() > RENEW_BEFORE_MS;

/**
 * Renews the key with the kept refresh token. Answers the new sign-in, or throws `signed_out` when Builtiz no longer
 * knows it (disconnected in Settings, a password change, or logged out elsewhere).
 */
export async function renew(signIn, { fetchImpl = fetch, now = Date.now } = {}) {
  if (!signIn.refreshToken) throw new SignInError('Your sign-in ended. Run builtiz login to sign in again.', 'signed_out');
  const answer = await readJson(fetchImpl, signIn.tokenEndpoint, form({ grant_type: 'refresh_token', refresh_token: signIn.refreshToken, client_id: CLIENT_ID, resource: signIn.resource ?? signIn.server }), signIn.server);
  if (answer.ok && typeof answer.body?.access_token === 'string') {
    const renewed = keep({ resource: signIn.resource, tokenEndpoint: signIn.tokenEndpoint, revocationEndpoint: signIn.revocationEndpoint }, signIn.server, answer.body, now);
    // A renewal that sends no new refresh token keeps the old one.
    return { ...renewed, refreshToken: renewed.refreshToken ?? signIn.refreshToken };
  }
  if (answer.status >= 400 && answer.status < 500) {
    const ended = new SignInError('This computer is no longer connected to Builtiz. Run builtiz login to sign in again.', 'signed_out');
    // Only invalid_grant says the key itself is over; other refusals say nothing about it.
    ended.keyEnded = answer.body?.error === 'invalid_grant';
    throw ended;
  }
  throw new SignInError(`Builtiz at ${signIn.server} did not answer. Nothing was changed. Try again in 1 minute.`, 'unreachable');
}

/**
 * Hands a sign-in back, so its key can never be used again. Answers true when it is over: handed back, or already ended.
 * It is renewed first, so the key handed back is one Builtiz has not replaced: a replaced key reads as stolen and ends
 * the key of every computer signed in. A server that answers a lost renewal again lets that renewal recover here.
 */
export async function handBack(signIn, fetchImpl = fetch) {
  if (!signIn.refreshToken) return true;
  if (!signIn.revocationEndpoint) return false;
  let fresh;
  try {
    fresh = await renew(signIn, { fetchImpl });
  } catch (error) {
    return error instanceof SignInError && error.keyEnded === true;
  }
  try {
    const answer = await fetchImpl(signIn.revocationEndpoint, { ...form({ token: fresh.refreshToken, token_type_hint: 'refresh_token', client_id: CLIENT_ID }), signal: AbortSignal.timeout(30_000) });
    return answer.ok;
  } catch {
    return false;
  }
}
