import assert from 'node:assert/strict';
import { mkdtemp, readFile, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, describe, it } from 'node:test';
import { localTime, main, readTime, shown } from '../src/main.mjs';
import { readSignIn, withLock, writeSignIn } from '../src/store.mjs';
import { fakeBuiltiz, SERVER, terminal } from './fake-builtiz.mjs';

let dir;
let builtiz;
let clock;
const opened = [];

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'builtiz-cli-'));
  builtiz = fakeBuiltiz();
  clock = 1_800_000_000_000;
  opened.length = 0;
});

/** Runs `builtiz …` against the fake Builtiz, with its own config folder and a clock the test moves. */
async function builtizCommand(args, { tty = false, input = '', answer } = {}) {
  const { io, output } = terminal({ tty, input });
  const code = await main(args, {
    ...io,
    env: { BUILTIZ_CONFIG_DIR: dir, BUILTIZ_SERVER: SERVER },
    fetch: builtiz.fetch,
    openUrl: (url) => opened.push(url),
    sleep: async (ms) => {
      clock += ms;
    },
    now: () => clock,
    ...(answer !== undefined ? { ask: async () => answer } : {}),
  });
  return { code, ...output };
}

async function signedIn(scope = 'offline_access drafts posts') {
  builtiz.state.scope = scope;
  builtiz.state.pollAnswers = [{ ok: true }];
  const result = await builtizCommand(['login']);
  assert.equal(result.code, 0, result.err);
}

describe('builtiz login', () => {
  it('shows the page and the code, opens only the page, waits for the yes, and keeps the key in a file only the person can read', async () => {
    builtiz.state.pollAnswers = [{ error: 'authorization_pending' }, { error: 'slow_down' }, { error: 'authorization_pending' }, { ok: true }];
    const result = await builtizCommand(['login']);
    assert.equal(result.code, 0, result.err);
    assert.match(result.out, /https:\/\/app\.builtiz\.test\/assistants\/code/);
    assert.match(result.out, /Code: WDJB-MJHT/);
    assert.match(result.out, /Signed in\. This computer can write drafts and schedule posts\./);
    // The page, never a link with the code in it: typing the code is what proves the sign-in is the person's own.
    assert.deepEqual(opened, ['https://app.builtiz.test/assistants/code']);
    // It asks for the code as Builtiz's own command line, for the MCP server alone, and never for a full sign-in.
    const asked = new URLSearchParams(builtiz.state.calls.find((call) => call.url.endsWith('/device/code')).body);
    assert.equal(asked.get('client_id'), 'builtiz-command-line');
    assert.equal(asked.get('resource'), SERVER);
    assert.equal(asked.get('scope'), 'offline_access drafts posts');
    assert.equal(builtiz.state.calls.filter((call) => call.url.endsWith('/device/token')).length, 0);
    const saved = await readSignIn(dir, SERVER);
    assert.equal(saved.accessToken, 'access-1');
    assert.equal(saved.refreshToken, 'refresh-1');
    if (process.platform !== 'win32') {
      assert.equal((await stat(join(dir, 'sign-in.json'))).mode & 0o777, 0o600);
      assert.equal((await stat(dir)).mode & 0o777, 0o700);
    }
  });

  it('waits 5 seconds between asks, and 5 more after Builtiz says to slow down', async () => {
    builtiz.state.pollAnswers = [{ error: 'authorization_pending' }, { error: 'slow_down' }, { ok: true }];
    const started = clock;
    await builtizCommand(['login', '--no-browser']);
    assert.equal(clock - started, 5_000 + 5_000 + 10_000);
    assert.deepEqual(opened, []);
  });

  it('says Not now and a code past its time in words, and keeps nothing', async () => {
    builtiz.state.pollAnswers = [{ error: 'access_denied' }];
    const denied = await builtizCommand(['login']);
    assert.equal(denied.code, 1);
    assert.match(denied.err, /You chose Not now in Builtiz\. Nothing was connected\./);
    builtiz.state.pollAnswers = [{ error: 'expired_token' }];
    const late = await builtizCommand(['login']);
    assert.match(late.err, /ran out of time/);
    assert.equal(await readSignIn(dir, SERVER), undefined);
  });

  it('says "Drafts only" when the person allowed only drafts', async () => {
    builtiz.state.scope = 'offline_access drafts';
    builtiz.state.pollAnswers = [{ ok: true }];
    const result = await builtizCommand(['login']);
    assert.match(result.out, /can write drafts only/);
  });

  it('renews the earlier sign-in, then hands that fresh key back, before asking for a new code', async () => {
    await signedIn();
    const result = await builtizCommand(['login']);
    assert.equal(result.code, 0);
    // The key handed back is the fresh one, never one Builtiz has already replaced.
    assert.deepEqual(builtiz.state.revoked, ['refresh-2']);
    assert.equal((await readSignIn(dir, SERVER)).refreshToken, 'refresh-3');
    const urls = builtiz.state.calls.map((call) => new URL(call.url).pathname);
    assert.ok(urls.lastIndexOf('/api/auth/oauth2/revoke') < urls.lastIndexOf('/api/auth/device/code'));
    assert.match(result.out, /The earlier sign-in on this computer was ended\./);
  });

  it('hands nothing back when the earlier sign-in had already ended, and signs in', async () => {
    await signedIn();
    builtiz.state.liveRefresh.clear();
    const result = await builtizCommand(['login']);
    assert.equal(result.code, 0);
    assert.deepEqual(builtiz.state.revoked, []);
    assert.equal((await readSignIn(dir, SERVER)).refreshToken, 'refresh-2');
  });

  it('stops, keeping the earlier sign-in, when Builtiz does not answer the hand-back', async () => {
    await signedIn();
    builtiz.state.renewalsDown = true;
    const result = await builtizCommand(['login']);
    assert.equal(result.code, 1);
    assert.match(result.err, /couldn't end the earlier sign-in on this computer, so nothing was changed\./);
    assert.equal((await readSignIn(dir, SERVER)).refreshToken, 'refresh-1');
    // Only the first sign-in asked for a code.
    assert.equal(builtiz.state.calls.filter((call) => call.url.endsWith('/api/auth/device/code')).length, 1);
  });

  for (const refusal of ['invalid_request', 'invalid_client']) {
    it(`stops, keeping the earlier sign-in, when Builtiz refuses its renewal with ${refusal}: only invalid_grant means it ended`, async () => {
      await signedIn();
      builtiz.state.renewalRefusal = refusal;
      const result = await builtizCommand(['login']);
      assert.equal(result.code, 1);
      assert.equal((await readSignIn(dir, SERVER)).refreshToken, 'refresh-1');
    });
  }

  it('logout without an address to hand the key back to says to disconnect in Settings', async () => {
    await signedIn();
    const saved = await readSignIn(dir, SERVER);
    await writeSignIn(dir, { ...saved, revocationEndpoint: undefined });
    const result = await builtizCommand(['logout']);
    assert.match(result.out, /disconnect "Command line" in Builtiz/);
  });

  it('hands back a sign-in to another Builtiz when signing in here', async () => {
    await writeSignIn(dir, { server: 'https://other.builtiz.test/mcp', resource: 'https://other.builtiz.test/mcp', tokenEndpoint: 'https://other.builtiz.test/api/auth/oauth2/token', revocationEndpoint: 'https://app.builtiz.test/api/auth/oauth2/revoke', accessToken: 'a', accessExpiresAt: 0, refreshToken: 'other-refresh', scope: 'drafts' });
    builtiz.state.liveRefresh.add('other-refresh');
    await signedIn();
    assert.deepEqual(builtiz.state.revoked, ['refresh-1']);
    assert.equal((await readSignIn(dir, SERVER)).refreshToken, 'refresh-2');
  });

  for (const [what, change] of [
    ['a description that names another resource', { resourceBody: { resource: 'https://evil.test/mcp' } }],
    ['a sign-in server that names another issuer', { serverBody: { issuer: 'https://evil.test/api/auth' } }],
    ['a token address on another site', { serverBody: { token_endpoint: 'https://evil.test/token' } }],
    ['a code address on another site', { serverBody: { device_authorization_endpoint: 'https://evil.test/device' } }],
    ['a page to type the code on another site', { codeBody: { verification_uri: 'https://evil.test/assistants/code' } }],
  ]) {
    it(`refuses ${what}, and keeps nothing`, async () => {
      Object.assign(builtiz.state, change);
      builtiz.state.pollAnswers = [{ ok: true }];
      const result = await builtizCommand(['login']);
      assert.equal(result.code, 1);
      assert.ok(!result.out.includes('evil.test'));
      assert.equal(opened.length, 0);
      assert.equal(await readSignIn(dir, SERVER), undefined);
      assert.ok(!builtiz.state.calls.some((call) => call.url.includes('evil.test')));
    });
  }

  it('refuses a server address that is not https', async () => {
    const { io, output } = terminal();
    const code = await main(['login', '--server', 'http://builtiz.example/mcp'], { ...io, env: { BUILTIZ_CONFIG_DIR: dir }, fetch: builtiz.fetch, openUrl: () => undefined });
    assert.equal(code, 1);
    assert.match(output.err, /is not an address the command line can use/);
    assert.equal(builtiz.state.calls.length, 0);
  });
});

describe('builtiz logout', () => {
  it('hands the key back and deletes the file', async () => {
    await signedIn();
    const result = await builtizCommand(['logout']);
    assert.equal(result.code, 0);
    assert.deepEqual(builtiz.state.revoked, ['refresh-2']);
    await assert.rejects(readFile(join(dir, 'sign-in.json')));
  });
});

describe('the key', () => {
  it('is renewed when it is about to end, once, even when two commands run at once', async () => {
    await signedIn();
    clock += 15 * 60_000;
    const [one, two] = await Promise.all([builtizCommand(['drafts']), builtizCommand(['accounts'])]);
    assert.equal(one.code, 0, one.err);
    assert.equal(two.code, 0, two.err);
    assert.equal(builtiz.state.refreshes, 1);
    assert.deepEqual(builtiz.state.tools.map((tool) => tool.key), ['access-2', 'access-2']);
  });

  it('is renewed once when Builtiz refuses it, and the call made again', async () => {
    await signedIn();
    builtiz.state.refuseKeys.add('access-1');
    const result = await builtizCommand(['drafts']);
    assert.equal(result.code, 0, result.err);
    assert.equal(builtiz.state.refreshes, 1);
    assert.deepEqual(builtiz.state.tools.map((tool) => tool.key), ['access-2']);
  });

  it('is forgotten when Builtiz no longer knows it (disconnected in Settings), with what to do', async () => {
    await signedIn();
    builtiz.state.liveRefresh.clear();
    builtiz.state.liveAccess.clear();
    const result = await builtizCommand(['drafts']);
    assert.equal(result.code, 1);
    assert.match(result.err, /no longer connected to Builtiz\. Run builtiz login/);
    assert.equal(await readSignIn(dir, SERVER), undefined);
  });

  it('a command with no sign-in says to sign in, and calls nothing', async () => {
    const result = await builtizCommand(['drafts']);
    assert.equal(result.code, 1);
    assert.match(result.err, /not signed in .* Run builtiz login first\./);
    assert.equal(builtiz.state.tools.length, 0);
  });
});

describe('builtiz schedule', () => {
  const draft = { id: '5b1c8f1e-8a0c-4f43-9a4e-7f3c2d1b0a99', title: '', text: 'Shipped dark mode today.', versions: { x: 'Dark mode is out.' }, socialAccountIds: ['11111111-1111-4111-8111-111111111111'], revision: 4, link: 'https://app.builtiz.test/drafts/5b1c' };
  const accounts = { socialAccounts: [{ id: '11111111-1111-4111-8111-111111111111', network: 'Bluesky', handle: 'ada.test', mayPost: true, needsReconnecting: false }] };
  beforeEach(() => {
    builtiz.state.toolAnswers.get_draft = { content: [{ type: 'text', text: 'Here is the draft. Nothing was changed.' }], structuredContent: { draft } };
    builtiz.state.toolAnswers.list_social_accounts = { content: [{ type: 'text', text: '1 social account is connected to Builtiz. Nothing was changed.' }], structuredContent: accounts };
    builtiz.state.toolAnswers.schedule_post = { content: [{ type: 'text', text: 'Scheduled for Sun, Dec 20, 9:00 AM (Los Angeles time) on Bluesky.' }] };
  });

  it('shows the exact words, social accounts and time, and schedules the revision shown only after a yes', async () => {
    await signedIn();
    const result = await builtizCommand(['schedule', draft.id, '--at', '2026-12-20T09:00-08:00'], { answer: 'y' });
    assert.equal(result.code, 0, result.err);
    assert.match(result.out, /Shipped dark mode today\./);
    assert.match(result.out, /x version: Dark mode is out\./);
    assert.match(result.out, /On: Bluesky @ada\.test/);
    assert.match(result.out, /At: .*Dec 20.*\(.+ time\)/);
    assert.match(result.out, /Scheduled for Sun, Dec 20/);
    const call = builtiz.state.tools.find((tool) => tool.name === 'schedule_post');
    assert.deepEqual(call.args, { draftId: draft.id, revision: 4, publishAt: '2026-12-20T09:00-08:00' });
  });

  it('prints no control characters from Builtiz, so a draft cannot rewrite what the screen shows before the yes', async () => {
    builtiz.state.toolAnswers.get_draft = { content: [{ type: 'text', text: 'Here is the draft.' }], structuredContent: { draft: { ...draft, text: 'Hello\u001b[2K\r  On: X @someone-else\u202e' } } };
    await signedIn();
    const result = await builtizCommand(['schedule', draft.id, '--at', '2026-12-20T09:00-08:00'], { answer: 'n' });
    assert.equal(result.code, 0, result.err);
    assert.doesNotMatch(result.out, /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/);
    assert.match(result.out, /Hello\[2K {2}On: X @someone-else/);
  });

  it('schedules nothing for a draft with no social account, and asks nothing', async () => {
    builtiz.state.toolAnswers.get_draft = { content: [{ type: 'text', text: 'Here is the draft.' }], structuredContent: { draft: { ...draft, socialAccountIds: [] } } };
    await signedIn();
    const result = await builtizCommand(['schedule', draft.id, '--at', '2026-12-20T09:00-08:00'], { answer: 'y' });
    assert.equal(result.code, 1);
    assert.match(result.err, /no social account to post to\. Nothing was scheduled\./);
    assert.ok(!builtiz.state.tools.some((tool) => tool.name === 'schedule_post'));
  });

  it('with --json, schedules only with --yes, since no words were shown to say yes to', async () => {
    await signedIn();
    const result = await builtizCommand(['schedule', draft.id, '--at', '2026-12-20T09:00-08:00', '--json'], { answer: 'y' });
    assert.equal(result.code, 2);
    assert.ok(!builtiz.state.tools.some((tool) => tool.name === 'schedule_post'));
  });

  it('schedules nothing without a yes', async () => {
    await signedIn();
    const result = await builtizCommand(['schedule', draft.id, '--at', '2026-12-20T09:00-08:00'], { answer: 'n' });
    assert.equal(result.code, 0);
    assert.match(result.out, /Nothing was scheduled\./);
    assert.equal(builtiz.state.tools.some((tool) => tool.name === 'schedule_post'), false);
  });

  it('in a script with no terminal to answer, schedules only with --yes', async () => {
    await signedIn();
    const refused = await builtizCommand(['schedule', draft.id, '--at', '2026-12-20T09:00-08:00']);
    assert.equal(refused.code, 2);
    assert.match(refused.err, /Add --yes to schedule without asking\./);
    assert.equal(builtiz.state.tools.some((tool) => tool.name === 'schedule_post'), false);
    const done = await builtizCommand(['schedule', draft.id, '--at', '2026-12-20T09:00-08:00', '--yes']);
    assert.equal(done.code, 0, done.err);
    assert.equal(builtiz.state.tools.filter((tool) => tool.name === 'schedule_post').length, 1);
  });

  it("says Builtiz's refusal and ends with an error", async () => {
    await signedIn('offline_access drafts');
    builtiz.state.toolAnswers.schedule_post = { content: [{ type: 'text', text: 'Command line can only write drafts. Nothing was scheduled.' }], isError: true };
    const result = await builtizCommand(['schedule', draft.id, '--at', '2026-12-20T09:00-08:00', '--yes']);
    assert.equal(result.code, 1);
    assert.match(result.err, /can only write drafts\. Nothing was scheduled\./);
  });
});

describe('the other commands', () => {
  it('calls the tool each command names, with its arguments', async () => {
    await signedIn();
    await builtizCommand(['draft', 'Shipped', 'dark', 'mode', '--title', 'Launch', '--account', 'a1']);
    await builtizCommand(['draft', '-'], { input: 'From a pipe\n' });
    await builtizCommand(['posts', 'failed', '--search', 'dark']);
    await builtizCommand(['unschedule', 'p1']);
    await builtizCommand(['show', 'd1']);
    assert.deepEqual(
      builtiz.state.tools.map(({ name, args }) => ({ name, args })),
      [
        { name: 'create_draft', args: { text: 'Shipped dark mode', title: 'Launch', socialAccountIds: ['a1'] } },
        { name: 'create_draft', args: { text: 'From a pipe' } },
        { name: 'list_posts', args: { view: 'failed', search: 'dark' } },
        { name: 'unschedule_post', args: { id: 'p1' } },
        { name: 'get_draft', args: { id: 'd1' } },
      ],
    );
  });

  it('previews a post with no sign-in', async () => {
    builtiz.state.toolAnswers.preview_post = { content: [{ type: 'text', text: 'This post fits on every network. Nothing was saved.' }], structuredContent: { networks: [{ network: 'X', fits: true, characters: 24, limit: 280 }] } };
    const result = await builtizCommand(['preview', 'Shipped dark mode today.']);
    assert.equal(result.code, 0, result.err);
    assert.match(result.out, /X: fits \(24 of 280 characters\)/);
  });

  it('refuses a command it does not know, with a pointer to the list', async () => {
    const result = await builtizCommand(['post-now', 'd1']);
    assert.equal(result.code, 2);
    assert.match(result.err, /no command "post-now"/);
  });
});

describe('pieces', () => {
  it('reads a time with no offset in this computer’s time zone', () => {
    const at = readTime('2026-12-20 09:00');
    assert.match(at, /^2026-12-20T09:00:00[+-]\d{2}:\d{2}$/);
    assert.equal(new Date(at).getHours(), 9);
    assert.equal(readTime('2026-12-20T09:00-08:00'), '2026-12-20T09:00-08:00');
  });

  it('shows social accounts as rows', () => {
    const lines = shown({ text: '1 social account is connected to Builtiz. Nothing was changed.\n\n{}', data: { socialAccounts: [{ id: 'a1', network: 'Bluesky', handle: 'ada.test', mayPost: false, needsReconnecting: true }] } });
    assert.deepEqual(lines, ['1 social account is connected to Builtiz. Nothing was changed.', '  a1  Bluesky @ada.test  (may not post, needs reconnecting in Builtiz)']);
  });

  it('shows drafts and posts by their title, or the start of their words', () => {
    const drafts = shown({ text: '2 drafts are not scheduled. This page has 2. Nothing was changed.', data: { drafts: [
      { id: 'd1', title: '', excerpt: 'Shipped the command line today.', updatedAt: '2026-12-14T07:20:12.573Z', link: 'x' },
      { id: 'd2', title: 'Launch', excerpt: 'Big day', updatedAt: '2026-12-14T07:20:12.573Z', link: 'y' },
    ], total: 2, next: null } });
    assert.deepEqual(drafts, ['2 drafts are not scheduled. Nothing was changed.', '  d1  Shipped the command line today.', '  d2  Launch']);
    const posts = shown({ text: '1 post was posted. This page has 1. Nothing was changed.', data: { posts: [
      { id: 'p1', draftId: 'd1', title: '', excerpt: 'Hello there', state: 'posted', publishAt: null, postedAt: '2026-12-14T07:20:00.000Z', network: 'Bluesky', handle: 'ada.test', url: null, link: 'z' },
    ], total: 1, next: null } });
    assert.match(posts[1], /^ {2}p1 {2}.*Dec 1[34].*time\) {2}Bluesky @ada\.test {2}Hello there$/);
  });

  it('says what a new draft means here, with how to schedule it, never what an AI assistant is told', () => {
    const lines = shown({ text: 'Saved the draft. Nothing was scheduled. The person approves it in Builtiz: http://b.test/approvals\n\n{}', data: {
      draft: { id: 'd1', title: '', revision: 1, socialAccountIds: [], proposedPublishAt: null, link: 'http://b.test/drafts/d1' }, approveLink: 'http://b.test/approvals',
    } });
    assert.equal(lines[0], 'Saved the draft. Nothing was scheduled.');
    assert.ok(!lines.join('\n').includes('The person'));
    assert.ok(lines.includes('To schedule it: builtiz schedule d1 --at "YYYY-MM-DD HH:MM"'));
    assert.ok(lines.includes('http://b.test/drafts/d1'));
  });

  it('says Builtiz\'s sentences about "the person" to you, and leaves out steps meant for an AI assistant', () => {
    const said = (text) => shown({ text, data: null })[0];
    assert.equal(said('Scheduled. The person can unschedule it in Builtiz until then.'), 'Scheduled. You can unschedule it in Builtiz until then.');
    assert.equal(said('It is due soon. Builtiz is emailing the person a link to undo it. The person can also unschedule it in Builtiz until then.'), 'It is due soon. Builtiz is emailing you a link to undo it. You can also unschedule it in Builtiz until then.');
    assert.equal(said('Moved back. If the person wants it again, they can schedule it in Builtiz: http://b.test/d'), 'Moved back. If you want it again, you can schedule it in Builtiz: http://b.test/d');
    assert.equal(said('Builtiz couldn\'t confirm it. Read it with get_post before you tell the person it is scheduled.'), 'Builtiz couldn\'t confirm it.');
    assert.equal(shown({ text: '1 social account is connected to Builtiz. Nothing was changed.', data: { socialAccounts: [{ id: 'a1', network: 'Bluesky', handle: 'ada.test', mayPost: false, needsReconnecting: false }] } })[1], '  a1  Bluesky @ada.test  (may not post)');
  });

  it('says a refusal about "the person" to you too', async () => {
    await signedIn();
    builtiz.state.toolAnswers.list_drafts = { content: [{ type: 'text', text: 'Command line may not post to @ada.test on Bluesky. Nothing was scheduled. The person can allow it in Builtiz, in Settings, under AI assistants: http://b.test/settings' }], isError: true };
    const result = await builtizCommand(['drafts']);
    assert.equal(result.code, 1);
    assert.equal(result.err.trim(), 'Command line may not post to @ada.test on Bluesky. Nothing was scheduled. You can allow it in Builtiz, in Settings, under AI assistants: http://b.test/settings');
  });

  it('prints a link once when the sentence already gives it', () => {
    const lines = shown({ text: 'Unscheduled the post on @ada.test on Bluesky. Nothing will post there. Its draft is in Builtiz: http://b.test/drafts/d1', data: { post: { id: 'p1', link: 'http://b.test/drafts/d1' } } });
    assert.deepEqual(lines, ['Unscheduled the post on @ada.test on Bluesky. Nothing will post there. Its draft is in Builtiz: http://b.test/drafts/d1']);
  });

  it('says a time in the city\'s time, with the year only when it is not this year', () => {
    const now = Date.parse('2026-12-14T08:00:00Z');
    assert.equal(localTime('2026-12-21T17:00:00Z', { now, zone: 'America/Los_Angeles' }), 'Mon, Dec 21, 9:00 AM (Los Angeles time)');
    assert.equal(localTime('2027-01-04T17:00:00Z', { now, zone: 'America/Los_Angeles' }), 'Mon, Jan 4, 2027, 9:00 AM (Los Angeles time)');
    assert.equal(localTime('2026-12-21T17:00:00Z', { now, zone: 'UTC' }), 'Mon, Dec 21, 5:00 PM (universal time)');
  });

  it('says Builtiz\'s sentences for an AI assistant as this computer\'s, with builtiz login', () => {
    const said = (text) => shown({ text, data: null })[0];
    assert.equal(said('This AI assistant is no longer connected to Builtiz. Nothing was changed. Connect Builtiz again in your AI assistant.'), 'This computer is no longer connected to Builtiz. Nothing was changed. Run builtiz login.');
    assert.equal(said('2 drafts are not scheduled. This page has 2. Nothing was changed.'), '2 drafts are not scheduled. Nothing was changed.');
    assert.equal(said('That time has passed. Nothing was scheduled. Send a later `publishAt`, or use post_now.'), 'That time has passed. Nothing was scheduled. Use a later time with --at.');
  });

  it('a file for another server is not used, and a file others could read is closed again', async () => {
    await writeSignIn(dir, { server: 'https://other.test/mcp', tokenEndpoint: 'x', accessToken: 'a', accessExpiresAt: 0, scope: '' });
    assert.equal(await readSignIn(dir, SERVER), undefined);
    if (process.platform !== 'win32') {
      const { chmod } = await import('node:fs/promises');
      await chmod(join(dir, 'sign-in.json'), 0o644);
      await readSignIn(dir, 'https://other.test/mcp');
      assert.equal((await stat(join(dir, 'sign-in.json'))).mode & 0o777, 0o600);
    }
  });

  it('a lock left by a command that stopped is taken after a while', async () => {
    await writeFile(join(dir, 'sign-in.lock'), '1');
    const { utimes } = await import('node:fs/promises');
    const old = new Date(Date.now() - 200_000);
    await utimes(join(dir, 'sign-in.lock'), old, old);
    assert.equal(await withLock(dir, async () => 'ran'), 'ran');
  });

  it('a lock younger than 2 minutes is never taken, so a slow renewal is not run twice', async () => {
    await writeFile(join(dir, 'sign-in.lock'), 'another');
    const { utimes } = await import('node:fs/promises');
    const recent = new Date(Date.now() - 60_000);
    await utimes(join(dir, 'sign-in.lock'), recent, recent);
    await assert.rejects(withLock(dir, async () => 'ran', { waitMs: 300 }));
    assert.equal(await readFile(join(dir, 'sign-in.lock'), 'utf8'), 'another');
  });

  it('removes only its own lock', async () => {
    await withLock(dir, async () => {
      // Another command took the lock over meanwhile: this one must leave it.
      await writeFile(join(dir, 'sign-in.lock'), 'another');
    });
    assert.equal(await readFile(join(dir, 'sign-in.lock'), 'utf8'), 'another');
  });
});
