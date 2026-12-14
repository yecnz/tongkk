import assert from 'node:assert/strict';
import test from 'node:test';
import { AUTH_SETTINGS, configureAuth } from './configure-auth-policy.mjs';

const env = { SUPABASE_PROJECT_REF: 'abcdefghijklmnopqrst', SUPABASE_ACCESS_TOKEN: 'test-secret' };
const before = { ...AUTH_SETTINGS, mailer_autoconfirm: false };
const json = (body, status = 200) => new Response(JSON.stringify(body), { status });

test('--check never writes and reports no configuration secrets', async () => {
  const requests = [], output = [];
  const ready = await configureAuth({ args: ['--check'], env, log: line => output.push(line),
    fetchImpl: async (url, options) => {
      requests.push({ url, ...options });
      return json({ ...before, smtp_pass: 'private-smtp-password', jwt_secret: 'private-jwt' });
    } });
  assert.equal(ready, false);
  assert.deepEqual(requests.map(r => r.method), ['GET']);
  assert.equal(requests[0].url, `https://api.supabase.com/v1/projects/${env.SUPABASE_PROJECT_REF}/config/auth`);
  assert.equal(requests[0].redirect, 'error');
  assert.ok(output.some(line => line.includes('mailer_autoconfirm: false -> true')));
  assert.doesNotMatch(output.join('\n'), /private|test-secret|smtp_pass|jwt_secret/);
});

test('--apply patches only differing settings and verifies with a second GET', async () => {
  const requests = [];
  const ready = await configureAuth({ args: ['--apply'], env, log: () => {},
    fetchImpl: async (_url, options) => {
      requests.push(options);
      return json(requests.length === 1 ? { ...before, password_min_length: 14 } : AUTH_SETTINGS);
    } });
  assert.equal(ready, true);
  assert.deepEqual(requests.map(r => r.method), ['GET', 'PATCH', 'GET']);
  assert.deepEqual(JSON.parse(requests[1].body), { mailer_autoconfirm: true });
  assert.equal(requests[1].headers.Authorization, 'Bearer test-secret');
});

test('--apply enables password protections while turning off signup confirmation', async () => {
  const requests = [];
  const oldPolicy = { ...AUTH_SETTINGS, mailer_autoconfirm: false,
    security_update_password_require_reauthentication: false,
    security_update_password_require_current_password: false };
  await configureAuth({ args: ['--apply'], env, log: () => {},
    fetchImpl: async (_url, options) => {
      requests.push(options);
      return json(requests.length === 1 ? oldPolicy : AUTH_SETTINGS);
    } });
  assert.deepEqual(JSON.parse(requests[1].body), {
    mailer_autoconfirm: true,
    security_update_password_require_reauthentication: true,
    security_update_password_require_current_password: true,
  });
});

test('already configured --apply is read-only', async () => {
  const methods = [];
  assert.equal(await configureAuth({ args: ['--apply'], env, log: () => {},
    fetchImpl: async (_url, options) => { methods.push(options.method); return json(AUTH_SETTINGS); } }), true);
  assert.deepEqual(methods, ['GET']);
});

test('missing required settings blocks writes', async () => {
  const methods = [];
  await assert.rejects(configureAuth({ args: ['--apply'], env, log: () => {},
    fetchImpl: async (_url, options) => { methods.push(options.method); return json({}); } }), /required Auth settings/);
  assert.deepEqual(methods, ['GET']);
});

test('failed verification is not reported as success', async () => {
  await assert.rejects(configureAuth({ args: ['--apply'], env, log: () => {},
    fetchImpl: async () => json(before) }), /did not match after applying/);
});

test('upstream and network failures do not expose credentials or raw response bodies', async () => {
  for (const fetchImpl of [
    async () => json({ message: 'test-secret private-smtp-password' }, 403),
    async () => { throw new Error('test-secret private-smtp-password'); },
  ]) {
    await assert.rejects(configureAuth({ args: ['--check'], env, log: () => {}, fetchImpl }), error => {
      assert.doesNotMatch(error.message, /test-secret|private-smtp-password/);
      return true;
    });
  }
});

test('explicit mode, project reference, and access token are required before networking', async () => {
  for (const options of [
    { args: [] }, { args: ['--check', '--apply'] },
    { env: { ...env, SUPABASE_PROJECT_REF: '../another-project' } },
    { env: { ...env, SUPABASE_ACCESS_TOKEN: '' } },
  ]) {
    let called = false;
    await assert.rejects(configureAuth({ args: ['--check'], env, log: () => {}, ...options,
      fetchImpl: async () => { called = true; return json(AUTH_SETTINGS); } }));
    assert.equal(called, false);
  }
});
