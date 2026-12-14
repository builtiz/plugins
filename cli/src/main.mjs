// `builtiz`: Builtiz from a terminal. It signs in with a code the person allows on Builtiz's own screen, then calls
// the same MCP tools every AI assistant calls, under the same rules. The person's own command is their yes; `schedule`
// still shows the exact words, social accounts and time and asks before it schedules.

import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createInterface } from 'node:readline/promises';
import { parseArgs } from 'node:util';
import { callTool, ToolError } from './mcp.mjs';
import { discover, handBack, renew, requestCode, shownCode, SignInError, stillGood, waitForYes } from './sign-in.mjs';
import { configDir, forgetSignIn, readAnySignIn, readSignIn, withLock, writeSignIn } from './store.mjs';

export const DEFAULT_SERVER = 'https://app.builtiz.com/mcp';
const VERSION = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;

const HELP = `Builtiz from your terminal: write drafts, schedule posts, and see what is scheduled.

Usage: builtiz <command> [options]

Sign in
  login                         Sign in to Builtiz with a code you allow in your browser
  logout                        Sign out on this computer
  status                        Say where this computer is signed in

Drafts and posts
  accounts                      List your social accounts, and where this computer may post
  drafts [--search <words>]     List drafts that are not scheduled
  draft <words> [--title <t>] [--account <id>]...
                                Save a draft. Use - to read the words from standard input
  show <draft id>               Show one draft
  posts [scheduled|posted|failed] [--search <words>]
                                List posts (scheduled by default)
  schedule <draft id> --at <time> [--account <id>]... [--yes]
                                Schedule a draft. Shows the words, accounts and time, and asks first
  unschedule <post id>          Move a scheduled post back to drafts
  preview <words>               See how a post fits on each network (no sign-in needed)

Options
  --server <address>            Builtiz's address (default ${DEFAULT_SERVER}, or $BUILTIZ_SERVER)
  --json                        Print Builtiz's answer as JSON
  --no-browser                  login: print the address without opening a browser
  --help, --version

Times for --at: 2026-12-20T09:00-08:00, or 2026-12-20 09:00 in this computer's time zone.
Disconnect it any time in Builtiz: Settings, under AI assistants, "Command line".`;

const OPTIONS = {
  server: { type: 'string' },
  json: { type: 'boolean', default: false },
  'no-browser': { type: 'boolean', default: false },
  search: { type: 'string' },
  title: { type: 'string' },
  account: { type: 'string', multiple: true },
  at: { type: 'string' },
  yes: { type: 'boolean', short: 'y', default: false },
  help: { type: 'boolean', short: 'h', default: false },
  version: { type: 'boolean', short: 'v', default: false },
};

class UsageError extends Error {}

/**
 * Text as it may reach the terminal: no control characters (an escape sequence or a carriage return in a draft could
 * redraw the lines shown before the yes) and no marks that turn text around. Line breaks and tabs stay.
 */
export const printable = (text) => String(text).replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g, '');

/**
 * Runs one command. `io` holds the streams and environment; tests also give `fetch`, `openUrl`, `ask`, `sleep` and
 * `now`. Answers the exit code: 0 done, 1 Builtiz refused or could not answer, 2 the command was not understood.
 */
export async function main(argv, io) {
  const out = (line = '') => io.stdout.write(`${printable(line)}\n`);
  const err = (line) => io.stderr.write(`${printable(line)}\n`);
  let parsed;
  try {
    parsed = parseArgs({ args: argv, options: OPTIONS, allowPositionals: true, strict: true });
  } catch (error) {
    err(`${plainUsage(error)} Run builtiz --help to see the commands.`);
    return 2;
  }
  const { values, positionals } = parsed;
  const [command, ...rest] = positionals;
  if (values.version) return out(VERSION), 0;
  if (values.help || !command || command === 'help') return out(HELP), 0;

  const env = io.env ?? {};
  const dir = configDir(env);
  const deps = { fetchImpl: io.fetch ?? fetch, sleep: io.sleep, now: io.now ?? Date.now };
  const saved = await readAnySignIn(dir);
  const server = values.server ?? env.BUILTIZ_SERVER ?? saved?.server ?? DEFAULT_SERVER;
  const ctx = { io, out, err, dir, server, deps, json: values.json };

  try {
    switch (command) {
      case 'login':
      case 'sign-in':
        return await login(ctx, { openBrowser: !values['no-browser'] });
      case 'logout':
      case 'sign-out':
        return await logout(ctx);
      case 'status':
        return await status(ctx);
      case 'accounts':
        return await run(ctx, 'list_social_accounts', {});
      case 'drafts':
        return await run(ctx, 'list_drafts', values.search ? { search: values.search } : {});
      case 'draft':
        return await run(ctx, 'create_draft', { text: await wordsFrom(rest, io), ...(values.title ? { title: values.title } : {}), ...(values.account ? { socialAccountIds: values.account } : {}) });
      case 'show':
        return await run(ctx, 'get_draft', { id: oneId(rest, 'show <draft id>') });
      case 'posts':
        return await run(ctx, 'list_posts', { view: postView(rest), ...(values.search ? { search: values.search } : {}) });
      case 'schedule':
        return await schedule(ctx, oneId(rest, 'schedule <draft id> --at <time>'), values);
      case 'unschedule':
        return await run(ctx, 'unschedule_post', { id: oneId(rest, 'unschedule <post id>') });
      case 'preview':
        return await run(ctx, 'preview_post', { text: await wordsFrom(rest, io) }, { signedIn: false });
      default:
        throw new UsageError(`builtiz has no command "${command}".`);
    }
  } catch (error) {
    if (error instanceof UsageError) {
      err(`${error.message} Run builtiz --help to see the commands.`);
      return 2;
    }
    if (error instanceof SignInError || error instanceof ToolError) {
      err(error.message);
      return 1;
    }
    err("Builtiz couldn't finish this command. Nothing more was changed. Try again in 1 minute.");
    return 1;
  }
}

function plainUsage(error) {
  const message = String(error?.message ?? '');
  const option = message.match(/'(--?[\w-]+)/)?.[1];
  if (/Unknown option/i.test(message) && option) return `builtiz has no option ${option}.`;
  if (/argument missing/i.test(message) && option) return `${option} needs a value.`;
  return "builtiz couldn't read that command.";
}

function oneId(rest, usage) {
  if (rest.length !== 1) throw new UsageError(`Use: builtiz ${usage}.`);
  return rest[0];
}

function postView(rest) {
  const view = rest[0] ?? 'scheduled';
  if (rest.length > 1 || !['scheduled', 'posted', 'failed'].includes(view)) throw new UsageError('Use: builtiz posts [scheduled|posted|failed].');
  return view;
}

async function wordsFrom(rest, io) {
  if (rest.length === 1 && rest[0] === '-') {
    let text = '';
    for await (const chunk of io.stdin) text += chunk;
    return text.replace(/\n$/, '');
  }
  if (rest.length === 0) throw new UsageError('Give the words in quotes, or - to read them from standard input.');
  return rest.join(' ');
}

// ---- Signing in ----

async function login(ctx, { openBrowser }) {
  const endpoints = await discover(ctx.server, ctx.deps.fetchImpl);
  // One sign-in per computer: an earlier one is handed back first, before any new key exists, so nothing about the old
  // key can end the new one. If Builtiz does not answer, nothing changes and the earlier sign-in stays.
  const endedBefore = await withLock(ctx.dir, async () => {
    const before = await readAnySignIn(ctx.dir);
    if (!before) return false;
    if (!(await handBack(before, ctx.deps.fetchImpl))) {
      throw new SignInError(`Builtiz couldn't end the earlier sign-in on this computer, so nothing was changed. Try again in 1 minute. If it keeps happening, disconnect "Command line" in Settings, under AI assistants, then run builtiz logout.`, 'unreachable');
    }
    await forgetSignIn(ctx.dir);
    return true;
  });
  if (endedBefore) ctx.out('The earlier sign-in on this computer was ended.');
  const code = await requestCode(endpoints, ctx.server, ctx.deps.fetchImpl);
  ctx.out('To sign in, open this page and type the code:');
  ctx.out();
  ctx.out(`  ${code.page}`);
  ctx.out(`  Code: ${shownCode(code.userCode)}`);
  ctx.out();
  ctx.out('Waiting for you to allow it in Builtiz (Ctrl+C to stop)…');
  // Only the page itself is opened, never a link with the code in it: typing the code is what proves it is yours.
  if (openBrowser) (ctx.io.openUrl ?? openUrl)(code.page);
  const signIn = await waitForYes(endpoints, ctx.server, code, ctx.deps);
  await withLock(ctx.dir, () => writeSignIn(ctx.dir, signIn));
  const mayPost = signIn.scope.split(' ').includes('posts');
  ctx.out(mayPost ? 'Signed in. This computer can write drafts and schedule posts.' : 'Signed in. This computer can write drafts only.');
  ctx.out('Builtiz lists it as "Command line" in Settings, under AI assistants.');
  return 0;
}

async function logout(ctx) {
  const saved = await readAnySignIn(ctx.dir);
  if (!saved) {
    ctx.out('This computer is not signed in. Nothing was changed.');
    return 0;
  }
  // Under the lock: handing back renews the key first, as a command does.
  const handed = await withLock(ctx.dir, async () => {
    const current = (await readAnySignIn(ctx.dir)) ?? saved;
    const over = await handBack(current, ctx.deps.fetchImpl);
    await forgetSignIn(ctx.dir);
    return over;
  });
  ctx.out(handed ? 'Signed out on this computer.' : 'Signed out on this computer. Builtiz did not answer, so to be sure, disconnect "Command line" in Builtiz: Settings, under AI assistants.');
  ctx.out('Other computers signed in as "Command line" stay signed in until you disconnect it in Settings.');
  return 0;
}

async function status(ctx) {
  const saved = await readSignIn(ctx.dir, ctx.server);
  if (!saved) {
    ctx.out(`This computer is not signed in to ${ctx.server}. Run builtiz login.`);
    return 1;
  }
  const mayPost = saved.scope.split(' ').includes('posts');
  ctx.out(`Signed in to ${saved.server}. ${mayPost ? 'This computer can write drafts and schedule posts.' : 'This computer can write drafts only.'}`);
  return 0;
}

/** A key that works now: the kept one, or a renewed one. Renewing happens under the lock, so two commands never both renew. */
async function freshKey(ctx, { usedKey } = {}) {
  const saved = await readSignIn(ctx.dir, ctx.server);
  if (!saved) throw new SignInError(`This computer is not signed in to ${ctx.server}. Run builtiz login first.`, 'signed_out');
  if (stillGood(saved, ctx.deps.now) && saved.accessToken !== usedKey) return saved.accessToken;
  return withLock(ctx.dir, async () => {
    // Another command may have renewed it while this one waited.
    const current = await readSignIn(ctx.dir, ctx.server);
    if (!current) throw new SignInError('Your sign-in ended. Run builtiz login to sign in again.', 'signed_out');
    if (stillGood(current, ctx.deps.now) && current.accessToken !== usedKey) return current.accessToken;
    try {
      const renewed = await renew(current, ctx.deps);
      await writeSignIn(ctx.dir, renewed);
      return renewed.accessToken;
    } catch (error) {
      if (error instanceof SignInError && error.code === 'signed_out') await forgetSignIn(ctx.dir);
      throw error;
    }
  });
}

/** Calls a tool with the kept key; a key Builtiz refuses is renewed once and the call made again. */
async function callSignedIn(ctx, tool, args) {
  let key = await freshKey(ctx);
  try {
    return await callTool(ctx.server, key, tool, args, ctx.deps.fetchImpl);
  } catch (error) {
    if (!(error instanceof ToolError) || error.code !== 'signed_out') throw error;
    key = await freshKey(ctx, { usedKey: key });
    return callTool(ctx.server, key, tool, args, ctx.deps.fetchImpl);
  }
}

// ---- Tools ----

async function run(ctx, tool, args, { signedIn = true } = {}) {
  const answer = signedIn ? await callSignedIn(ctx, tool, args) : await callTool(ctx.server, undefined, tool, args, ctx.deps.fetchImpl);
  if (ctx.json) {
    ctx.out(JSON.stringify(answer.data ?? { message: answer.text, refused: answer.refused }, null, 2));
    return answer.refused ? 1 : 0;
  }
  if (answer.refused) {
    ctx.err(forTerminal(answer.text));
    return 1;
  }
  for (const line of shown(answer)) ctx.out(line);
  return 0;
}

/** Builtiz's sentences speak to an AI assistant; one that says to connect again means `builtiz login` here. */
function forTerminal(text) {
  const said = forPerson(text);
  return said;
}

const sentence = (text) => text.split('\n\n')[0];
/**
 * Builtiz's tool answers speak to an AI assistant about "the person". Here the person is the one reading, so those
 * few fixed phrases are said to them, and a step meant only for an AI ("Read it with get_post…") is left out.
 */
const PERSON = [
  [/ The person approves it in Builtiz: \S+$/, ''],
  [/ Read it with get_post before you tell the person[^.]*\./g, ''],
  [/If the person wants it again, they can/g, 'If you want it again, you can'],
  [/emailing the person/g, 'emailing you'],
  [/The person can /g, 'You can '],
  [/ This page has \d[\d,]*\./g, ''],
  [/ Send a later `publishAt`, or use post_now\./g, ' Use a later time with --at.'],
  [/ Send `socialAccountIds` from list_social_accounts\./g, ' Add --account <id> from builtiz accounts.'],
  [/ Read it again with get_draft, show the person the newest words, and send its revision\./g, ' Run builtiz schedule again to see the newest words.'],
  [/Connect Builtiz (again )?in your AI assistant[^.]*\./g, 'Run builtiz login.'],
  [/This AI assistant/g, 'This computer'],
  [/this AI assistant/g, 'this computer'],
];
const forPerson = (line) => PERSON.reduce((text, [pattern, said]) => text.replace(pattern, said), line);
const oneLine = (text, max) => {
  const line = String(text ?? '').replace(/\s+/g, ' ').trim();
  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
};

/** A time as this computer's clock shows it. */
export function localTime(iso, { now = Date.now(), zone = Intl.DateTimeFormat().resolvedOptions().timeZone } = {}) {
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return String(iso);
  const thisYear = new Date(now).toLocaleString('en-US', { year: 'numeric', timeZone: zone }) === at.toLocaleString('en-US', { year: 'numeric', timeZone: zone });
  const when = at.toLocaleString('en-US', { weekday: 'short', month: 'short', day: 'numeric', ...(thisYear ? {} : { year: 'numeric' }), hour: 'numeric', minute: '2-digit', timeZone: zone });
  return `${when} (${zoneName(zone)})`;
}

/** A time zone as people say it: the city's time, as Builtiz says it on screen ("Los Angeles time"). */
export function zoneName(zone) {
  if (!zone || /^(UTC|Etc\/UTC|Etc\/GMT|GMT)$/.test(zone)) return 'universal time';
  return `${zone.split('/').pop().replace(/_/g, ' ')} time`;
}

/** What a tool's answer prints: Builtiz's sentence, then its data as rows a person reads. */
export function shown({ text, data }) {
  const lines = [forPerson(sentence(text))];
  if (!data) return lines;
  if (Array.isArray(data.socialAccounts)) {
    for (const account of data.socialAccounts) {
      const may = account.mayPost ? 'may post' : 'may not post';
      const fix = account.needsReconnecting ? ', needs reconnecting in Builtiz' : '';
      lines.push(`  ${account.id}  ${account.network} @${account.handle}  (${may}${fix})`);
    }
  }
  if (Array.isArray(data.drafts)) {
    for (const draft of data.drafts) lines.push(`  ${draft.id}  ${oneLine(draft.title || draft.excerpt || draft.text || '', 70)}`);
    if (data.next) lines.push('  More drafts: search with --search, or see them all in Builtiz.');
  }
  if (Array.isArray(data.posts) && !data.draft) {
    for (const post of data.posts) {
      const at = post.postedAt ?? post.publishAt;
      const where = [post.network, post.handle ? `@${post.handle}` : ''].filter(Boolean).join(' ');
      lines.push(`  ${post.id}  ${at ? localTime(at) : ''}  ${where}  ${oneLine(post.title || post.excerpt || post.text || '', 50)}`.replace(/ {3,}/g, '  '));
    }
    if (data.next) lines.push('  More posts: search with --search, or see them all in Builtiz.');
  }
  if (data.draft) {
    const draft = data.draft;
    if (draft.title) lines.push(`Title: ${draft.title}`);
    if (typeof draft.text === 'string') lines.push('', draft.text, '');
    for (const [network, words] of Object.entries(draft.versions ?? {})) if (words) lines.push(`${network} version:`, words, '');
    if (draft.id) lines.push(`Draft ${draft.id}`);
    if (draft.link) lines.push(draft.link);
    if (data.approveLink) lines.push(`To schedule it: builtiz schedule ${draft.id} --at "YYYY-MM-DD HH:MM"`);
  } else if (data.post?.link && !lines[0].includes(data.post.link)) lines.push(data.post.link);
  else if (data.link && !lines[0].includes(data.link)) lines.push(data.link);
  if (Array.isArray(data.networks)) {
    for (const network of data.networks) {
      const verdict = network.fits ? 'fits' : network.tooManyLinks ? 'too many links' : 'too long';
      lines.push(`  ${network.network}: ${verdict} (${network.characters} of ${network.limit} characters)`);
    }
  }
  return lines;
}

// ---- Scheduling ----

/** A time from --at, with its offset. A time with no offset is read in this computer's time zone. */
export function readTime(value, now = new Date()) {
  if (!value) throw new UsageError('Say when with --at, like --at "2026-12-20 09:00".');
  const local = value.match(/^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})$/);
  if (!local) return value;
  const [, y, mo, d, h, mi] = local.map(Number);
  const at = new Date(y, mo - 1, d, h, mi);
  if (Number.isNaN(at.getTime()) || at.getMonth() !== mo - 1) throw new UsageError(`${value} is not a date and time.`);
  void now;
  const offset = -at.getTimezoneOffset();
  const sign = offset >= 0 ? '+' : '-';
  const pad = (n) => String(Math.abs(n)).padStart(2, '0');
  return `${y}-${pad(mo)}-${pad(d)}T${pad(h)}:${pad(mi)}:00${sign}${pad(Math.trunc(offset / 60))}:${pad(offset % 60)}`;
}

async function schedule(ctx, draftId, values) {
  const publishAt = readTime(values.at);
  const read = await callSignedIn(ctx, 'get_draft', { id: draftId });
  if (read.refused || !read.data?.draft) {
    ctx.err(forTerminal(read.text));
    return 1;
  }
  const draft = read.data.draft;
  const accounts = await callSignedIn(ctx, 'list_social_accounts', {});
  const known = new Map((accounts.data?.socialAccounts ?? []).map((account) => [account.id, account]));
  const chosen = values.account ?? draft.socialAccountIds ?? [];
  if (chosen.length === 0) {
    ctx.err('This draft has no social account to post to. Nothing was scheduled. Add --account <id> from builtiz accounts.');
    return 1;
  }
  // With --json the words are not shown, so there is nothing to say yes to: only --yes schedules.
  if (ctx.json && !values.yes) throw new UsageError('builtiz schedule --json shows no words to say yes to. Nothing was scheduled. Add --yes to schedule without asking.');
  // What will post, where and when, shown before the yes: the person's yes is to these exact words.
  if (!ctx.json) {
    ctx.out('This will be scheduled:');
    ctx.out();
    if (draft.title) ctx.out(`  Title: ${draft.title}`);
    for (const line of String(draft.text ?? '').split('\n')) ctx.out(`  ${line}`);
    for (const [network, words] of Object.entries(draft.versions ?? {})) if (words) ctx.out(`  (${network} version: ${oneLine(words, 60)})`);
    ctx.out();
    const where = chosen.map((id) => (known.has(id) ? `${known.get(id).network} @${known.get(id).handle}` : id));
    ctx.out(`  On: ${where.join(', ')}`);
    ctx.out(`  At: ${localTime(publishAt)}`);
    ctx.out();
  }
  if (!values.yes) {
    const ask = ctx.io.ask ?? askInTerminal(ctx.io);
    if (!ask) throw new UsageError('builtiz schedule asks before it schedules, and nobody can answer here. Nothing was scheduled. Add --yes to schedule without asking.');
    const reply = await ask('Schedule it? Type y to schedule: ');
    if (!/^y(es)?$/i.test(reply.trim())) {
      ctx.out('Nothing was scheduled.');
      return 0;
    }
  }
  return run(ctx, 'schedule_post', { draftId: draft.id, revision: draft.revision, publishAt, ...(values.account ? { socialAccountIds: values.account } : {}) });
}

/** A question asked in the terminal, or none when standard input is not one (a script, a pipe). */
function askInTerminal(io) {
  if (!io.stdin?.isTTY) return undefined;
  return async (question) => {
    const lines = createInterface({ input: io.stdin, output: io.stdout });
    try {
      return await lines.question(question);
    } finally {
      lines.close();
    }
  };
}

/** Opens a page in the person's browser. A failure is fine: the address is printed above. */
export function openUrl(url) {
  if (!/^https?:\/\//.test(url)) return;
  const [command, args] =
    process.platform === 'darwin' ? ['open', [url]] : process.platform === 'win32' ? ['rundll32', ['url.dll,FileProtocolHandler', url]] : ['xdg-open', [url]];
  try {
    const child = spawn(command, args, { stdio: 'ignore', detached: true });
    child.on('error', () => undefined);
    child.unref();
  } catch {}
}
