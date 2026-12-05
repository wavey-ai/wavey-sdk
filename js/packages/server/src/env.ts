// Reads WAVEY_URL, WAVEY_API_KEY, WAVEY_API_SECRET and WAVEY_TOKEN when the
// runtime has a process environment (Node, Bun, Deno with node compat).
// Workers have none: pass the values explicitly (from the Worker's env).

import { ENV, HOSTS } from '@wavey/protocol';

type EnvName = (typeof ENV)[keyof typeof ENV];

export function readEnv(name: EnvName): string | undefined {
  const proc = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process;
  const value = proc?.env?.[name];
  return value === undefined || value === '' ? undefined : value;
}

/** The API base URL with no trailing slash: explicit, else WAVEY_URL, else https://api.wavey.io. */
export function resolveUrl(url?: string): string {
  const raw = url ?? readEnv(ENV.url) ?? HOSTS.api;
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new TypeError(`not a URL: ${raw}`);
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new TypeError(`URL must be http(s): ${raw}`);
  }
  return parsed.toString().replace(/\/+$/, '');
}
