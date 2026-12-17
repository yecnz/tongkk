// Isolated PostgreSQL checks: no Supabase URL, credentials, or model calls.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';

const db = new PGlite();
await db.exec(`
create role anon; create role authenticated; create role service_role bypassrls;
create schema auth; create table auth.users(id uuid primary key);
create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
create schema storage;
create table storage.buckets(id text primary key,name text,public boolean,file_size_limit bigint,allowed_mime_types text[]);
create table storage.objects(id uuid primary key default gen_random_uuid(),bucket_id text,name text);
create function storage.foldername(text) returns text[] language sql immutable as $$ select string_to_array($1,'/') $$;
grant usage on schema public,auth to service_role,authenticated,anon;
`);
const schema = readFileSync(new URL('../supabase/schema.sql', import.meta.url), 'utf8');
const migration = readFileSync(new URL('../supabase/migrations/202612140001_worker_recovery.sql', import.meta.url), 'utf8');
assert.ok(schema.includes(migration.slice(migration.indexOf('create or replace function'), migration.lastIndexOf('commit;')).trim()));
await db.exec(schema.replace('create extension if not exists pgcrypto;', ''));
await db.exec(migration);
const deployment = readFileSync(new URL('./check-learning-deployment.sql', import.meta.url), 'utf8');
const [flags] = (await db.query(deployment)).rows;
for (const key of ['worker_recovery', 'learning_history_page', 'preparation_statuses', 'preparation_idempotency']) {
  assert.equal(flags[key], true, key);
}
const a = randomUUID(), b = randomUUID();
await db.query('insert into auth.users values($1),($2)', [a, b]);
const add = async (user, status = 'queued', minutes = 0, kind = 'calendar_sync') => {
  const id = randomUUID();
  await db.query(`insert into background_jobs(id,user_id,kind,target_id,status,run_after,lease_expires_at)
    values($1,$2,$3,$4,$5,now()+($6||' minutes')::interval,now()+interval '5 minutes')`,
  [id, user, kind, randomUUID(), status, minutes]);
  return id;
};
const claim = async () => (await db.query('select workflow_claim() as job')).rows[0].job;
await add(a, 'running'); await add(a, 'running');
const blocked = await add(a, 'queued', -2);
const available = await add(b, 'queued', -1);
assert.equal((await claim()).id, available, 'A user at capacity must not block another owner');
assert.equal(await claim(), null, 'Per-user concurrency stays limited to two');
assert.equal((await db.query('select status from background_jobs where id=$1', [blocked])).rows[0].status, 'queued');
await db.exec('delete from background_jobs');
await add(a, 'queued', -2, 'session'); // Deleted operation: skip without delaying the next job.
const next = await add(b, 'queued', -1);
assert.equal((await claim()).id, next);
await db.query("update background_jobs set lease_expires_at=now()-interval '1 second' where id=$1", [next]);
const retry = await claim();
assert.equal(retry.id, next, 'Unacknowledged transient failures are reclaimed');
assert.equal(retry.attempts, 2);
await db.query("update background_jobs set lease_expires_at=now()-interval '1 second' where id=$1", [next]);
assert.equal(await claim(), null);
const exhausted = (await db.query('select status,error_code from background_jobs where id=$1', [next])).rows[0];
assert.deepEqual(exhausted, { status: 'failed', error_code: 'WORKER_EXPIRED' });
await db.close();
console.log('Worker queue isolation, retry, and exhausted-lease checks passed.');
