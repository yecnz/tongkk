// Isolated PostgreSQL in memory; no connection to a project database.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';
const db = new PGlite();
const migration = readFileSync(new URL('../supabase/migrations/202612140002_learning_history_page.sql', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
assert.ok(readFileSync(new URL('../supabase/schema.sql', import.meta.url), 'utf8').replace(/\r\n/g, '\n').includes(migration));
await db.exec(`create role anon; create role authenticated; create role service_role;
create table learning_session_packs(id uuid primary key,user_id uuid,material_name text);
create table learning_sessions(id uuid primary key,user_id uuid,pack_id uuid,status text,updated_at timestamptz);
grant usage on schema public to service_role,anon,authenticated;
grant select on all tables in schema public to service_role;`);
await db.exec(migration);
const owner = randomUUID(), other = randomUUID(), pack = randomUUID(), otherPack = randomUUID();
await db.query('insert into learning_session_packs values($1,$2,$3),($4,$5,$6)', [pack, owner, '내 자료', otherPack, other, '다른 자료']);
const expected = Array.from({ length: 76 }, () => randomUUID()).sort().reverse();
for (const id of expected) await db.query("insert into learning_sessions values($1,$2,$3,'completed','2026-12-14T00:00:00Z')", [id, owner, pack]);
await db.query("insert into learning_sessions values($1,$2,$3,'completed','2026-12-14T00:00:00Z'),($4,$5,$6,'active','2026-12-14T00:00:00Z')", [randomUUID(), other, otherPack, randomUUID(), owner, pack]);
await db.exec('set role service_role');
const page = async cursor => (await db.query('select learning_session_history_page($1,30,$2,$3) data', [owner, cursor?.updated_at ?? null, cursor?.id ?? null])).rows[0].data;
const seen = [];
let cursor;
for (;;) {
  const rows = await page(cursor);
  assert.ok(rows.every(row => row.material_name === '내 자료' && row.status === 'completed'));
  const visible = rows.slice(0, 30); seen.push(...visible.map(row => row.id));
  if (rows.length <= 30) break;
  cursor = visible.at(-1);
}
assert.deepEqual(seen, expected);
assert.equal(new Set(seen).size, 76);
await db.exec('reset role');
await db.query("insert into learning_sessions values($1,$2,$3,'completed','2026-12-15T00:00:00Z')", [randomUUID(), owner, pack]);
await db.exec('set role service_role');
assert.deepEqual((await page({ updated_at: '2026-12-14T00:00:00Z', id: expected[29] })).slice(0, 30).map(row => row.id), expected.slice(30, 60));
for (const role of ['anon', 'authenticated']) {
  await db.exec(`reset role; set role ${role}`);
  await assert.rejects(db.query('select learning_session_history_page($1,30)', [owner]), /permission denied/);
}
await db.close();
console.log('Learning history pagination: 76 records, tied timestamps, new insert, ownership and RPC permissions passed');
