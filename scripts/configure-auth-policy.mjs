// Hosted Supabase Auth settings only; no user records or credentials are printed.
// node scripts/configure-auth-policy.mjs --check | --apply
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const AUTH_SETTINGS = Object.freeze({
  external_email_enabled: true,
  disable_signup: false,
  mailer_autoconfirm: true,
  mailer_allow_unverified_email_sign_ins: false,
  security_update_password_require_reauthentication: true,
  security_update_password_require_current_password: true,
});

export async function configureAuth({
  args = process.argv.slice(2), env = process.env, fetchImpl = fetch, log = console.log,
} = {}) {
  if (args.length !== 1 || !['--check', '--apply'].includes(args[0])) {
    throw new Error('Usage: node scripts/configure-auth-policy.mjs --check | --apply');
  }
  const projectRef = env.SUPABASE_PROJECT_REF;
  const token = env.SUPABASE_ACCESS_TOKEN;
  if (!projectRef || !/^[a-z0-9]{20}$/.test(projectRef)) {
    throw new Error('SUPABASE_PROJECT_REF must be the hosted project\'s 20-character reference.');
  }
  if (!token || !token.trim() || /\s/.test(token)) {
    throw new Error('Set SUPABASE_ACCESS_TOKEN to a Supabase Management API access token.');
  }
  const url = `https://api.supabase.com/v1/projects/${projectRef}/config/auth`;
  async function request(method, body) {
    let response;
    try {
      response = await fetchImpl(url, {
        method, redirect: 'error', signal: AbortSignal.timeout(15_000),
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        ...(body ? { body: JSON.stringify(body) } : {}),
      });
    } catch {
      throw new Error(`Supabase Auth configuration ${method} failed. Check network access and retry --check.`);
    }
    if (!response.ok) {
      // Management API error bodies may include configuration or credential data.
      throw new Error(`Supabase Auth configuration ${method} failed (HTTP ${response.status}).`);
    }
    if (method !== 'GET') return;
    let config;
    try { config = await response.json(); } catch {
      throw new Error('Supabase returned an unreadable Auth configuration.');
    }
    if (!config || Array.isArray(config) || typeof config !== 'object'
      || Object.keys(AUTH_SETTINGS).some(key => !(key in config)
        || (config[key] !== null && typeof config[key] !== 'boolean'))) {
      throw new Error('Supabase did not return the required Auth settings. Check API support before applying changes.');
    }
    return config;
  }

  function report(config) {
    log(`Project: ${projectRef}`);
    for (const [key, desired] of Object.entries(AUTH_SETTINGS)) {
      log(`${key}: ${config[key] ?? 'unset'} -> ${desired}`);
    }
  }
  const before = await request('GET');
  report(before);
  const changes = Object.fromEntries(Object.entries(AUTH_SETTINGS).filter(([key, value]) => before[key] !== value));
  if (Object.keys(changes).length === 0) {
    log('Auth settings are ready.');
    return true;
  }
  if (args[0] === '--check') {
    log('Settings differ. Review the values above, then run --apply to update this project.');
    return false;
  }
  await request('PATCH', changes);
  const after = await request('GET');
  if (Object.entries(AUTH_SETTINGS).some(([key, value]) => after[key] !== value)) {
    report(after);
    throw new Error('Auth settings did not match after applying. Run --check again before deploying.');
  }
  log('Auth settings applied and verified. Existing pending users were not changed.');
  return true;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    process.exitCode = await configureAuth() ? 0 : 1;
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
