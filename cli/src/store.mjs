// Where the command line keeps its sign-in: one file only the person can read, in a folder only they can open.
// A system keychain would need a native package; like `gh` and `npm`, Builtiz keeps it in a file.

import { chmod, mkdir, open, readFile, rename, rm, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';

/** The folder: `$BUILTIZ_CONFIG_DIR`, else `$XDG_CONFIG_HOME/builtiz`, else `%APPDATA%\builtiz` on Windows, else `~/.config/builtiz`. */
export function configDir(env = process.env) {
  if (env.BUILTIZ_CONFIG_DIR) return env.BUILTIZ_CONFIG_DIR;
  if (env.XDG_CONFIG_HOME) return join(env.XDG_CONFIG_HOME, 'builtiz');
  if (process.platform === 'win32' && env.APPDATA) return join(env.APPDATA, 'builtiz');
  return join(homedir(), '.config', 'builtiz');
}

const FILE = 'sign-in.json';
const LOCK = 'sign-in.lock';

/**
 * @typedef {object} SignIn
 * @property {string} server The MCP server's address this sign-in is for, as the person gave it.
 * @property {string} resource The MCP server's own name for itself, which its keys are for.
 * @property {string} tokenEndpoint
 * @property {string | undefined} revocationEndpoint
 * @property {string} accessToken
 * @property {number} accessExpiresAt When the access key ends, in milliseconds since 1970.
 * @property {string | undefined} refreshToken
 * @property {string} scope
 */

/** The sign-in kept for `server`, or undefined when there is none, or it is for another server. */
export async function readSignIn(dir, server) {
  let text;
  try {
    text = await readFile(join(dir, FILE), 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') return undefined;
    throw error;
  }
  // A file someone else could read is closed again before it is used (a copy or an unpack may have opened it).
  if (process.platform !== 'win32') {
    const { mode } = await stat(join(dir, FILE));
    if ((mode & 0o077) !== 0) await chmod(join(dir, FILE), 0o600);
  }
  let saved;
  try {
    saved = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (!saved || typeof saved !== 'object' || saved.server !== server || typeof saved.accessToken !== 'string' || typeof saved.tokenEndpoint !== 'string') return undefined;
  return saved;
}

/** The sign-in this computer holds, whichever server it is for (for `builtiz logout` and `builtiz status`). */
export async function readAnySignIn(dir) {
  try {
    const saved = JSON.parse(await readFile(join(dir, FILE), 'utf8'));
    return saved && typeof saved.server === 'string' ? saved : undefined;
  } catch {
    return undefined;
  }
}

/** Keeps a sign-in: written whole to a new file only the person can read, then put in place, so it is never half written. */
export async function writeSignIn(dir, signIn) {
  await mkdir(dir, { recursive: true, mode: 0o700 });
  if (process.platform !== 'win32') await chmod(dir, 0o700);
  const temporary = join(dir, `${FILE}.${process.pid}.${Date.now()}.tmp`);
  const handle = await open(temporary, 'wx', 0o600);
  try {
    try {
      await handle.writeFile(`${JSON.stringify(signIn, null, 2)}\n`);
      await handle.sync();
    } finally {
      await handle.close();
    }
    await rename(temporary, join(dir, FILE));
  } catch (error) {
    // A sign-in half written is never left behind.
    await rm(temporary, { force: true });
    throw error;
  }
}

export async function forgetSignIn(dir) {
  await rm(join(dir, FILE), { force: true });
}

/**
 * Runs `work` while holding the sign-in lock, so two commands never renew the same key at once: Builtiz reads a renewal
 * sent twice as a stolen key and ends the sign-in. A lock older than `staleMs` is from a command that stopped, and is taken.
 */
export async function withLock(dir, work, { waitMs = 20_000, staleMs = 120_000, stepMs = 100 } = {}) {
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const path = join(dir, LOCK);
  // Each lock says whose it is, so a command removes only its own. Stale only well past a request's 30 seconds, so a
  // slow renewal is never run twice (Builtiz reads one key renewed twice as stolen, and ends them all).
  const mine = `${process.pid}-${randomUUID()}`;
  const started = Date.now();
  for (;;) {
    try {
      const handle = await open(path, 'wx', 0o600);
      await handle.writeFile(mine);
      await handle.close();
      break;
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
      const age = await stat(path).then((info) => Date.now() - info.mtimeMs, () => 0);
      if (age > staleMs) {
        await takeStale(path, mine);
        continue;
      }
      if (Date.now() - started > waitMs) throw new Error('Another builtiz command is signing in. Try again in a moment.');
      await new Promise((resolve) => setTimeout(resolve, stepMs));
    }
  }
  try {
    return await work();
  } finally {
    const holder = await readFile(path, 'utf8').catch(() => undefined);
    if (holder === mine) await rm(path, { force: true });
  }
}

/**
 * Moves a stale lock aside by renaming it, which only one command can do. If what was moved is not the stale lock (a
 * command took it over between the look and the move), it is put back.
 */
async function takeStale(path, mine) {
  const stale = await readFile(path, 'utf8').catch(() => undefined);
  const aside = `${path}.${mine}`;
  try {
    await rename(path, aside);
  } catch {
    return;
  }
  const moved = await readFile(aside, 'utf8').catch(() => undefined);
  if (moved !== stale) await rename(aside, path).catch(() => undefined);
  else await rm(aside, { force: true });
}
