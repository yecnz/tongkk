// Isolated PostgreSQL: request identity checks require no external data or AI calls.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { randomUUID, createHash } from 'node:crypto';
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
const migration = readFileSync(new URL('../supabase/migrations/202612140004_preparation_idempotency.sql', import.meta.url), 'utf8');
assert.ok(schema.includes(migration), 'Fresh schema must include the idempotency migration');
await db.exec(schema.replace('create extension if not exists pgcrypto;', ''));
const user = randomUUID(), other = randomUUID(), course = randomUUID(), source = '원문';
const hash = createHash('sha256').update(source).digest('hex');
await db.query('insert into auth.users values($1),($2)', [user, other]);
await db.query('insert into courses(id,user_id,name) values($1,$2,$3)', [course, user, '검증 과목']);
await db.query('insert into materials(course_id,id,user_id,name,type,markdown) values($1,$2,$3,$4,$5,$6)', [course, 'm', user, '자료', 'file', source]);
await db.exec('set role service_role');
const create = async (owner, id, key) => (await db.query(
  'select preparation_create($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9::text[]) as result',
  [owner, id, course, 'm', hash, key, source, JSON.stringify({ pages: '' }), ['summary']],
)).rows[0].result;
const first = await create(user, randomUUID(), 'first');
assert.equal((await create(user, first.request.id, 'first')).request.id, first.request.id);
assert.equal((await create(user, randomUUID(), 'first')).request.id, first.request.id);
const second = await create(user, randomUUID(), 'second');
assert.notEqual(first.request.id, second.request.id);
await assert.rejects(() => create(user, first.request.id, 'second'), /LS_CONFLICT/);
await assert.rejects(() => create(user, first.request.id, 'new-payload'), /LS_CONFLICT/);
await assert.rejects(() => create(other, first.request.id, 'first'), /LS_CONFLICT/);
assert.equal((await db.query('select count(*)::int as count from preparation_requests')).rows[0].count, 2);
assert.equal((await db.query('select count(*)::int as count from preparation_artifacts')).rows[0].count, 2);
assert.equal((await db.query('select count(*)::int as count from background_jobs')).rows[0].count, 2);
assert.equal((await db.query('select preparation_read($1,$2) as result', [other, first.request.id])).rows[0].result, null);
await db.exec('set role authenticated');
await assert.rejects(() => create(user, first.request.id, 'first'), /permission denied/);
await db.close();
console.log('Preparation request retries, content deduplication and owner isolation passed.');
