import test from "node:test";
import assert from "node:assert/strict";
import { tmpdir } from "node:os";
import { createDatabase } from "../database.mjs";
import { startTestServer, signInMember } from "./test-server.mjs";

function supabaseDatabase() {
  const previousUrl = process.env.SUPABASE_URL;
  const previousKey = process.env.SUPABASE_SECRET_KEY;
  process.env.SUPABASE_URL = "https://database.example";
  process.env.SUPABASE_SECRET_KEY = "test-only";
  const db = createDatabase({ rootDir: tmpdir(), seedDatabase: {} });
  if (previousUrl === undefined) delete process.env.SUPABASE_URL;
  else process.env.SUPABASE_URL = previousUrl;
  if (previousKey === undefined) delete process.env.SUPABASE_SECRET_KEY;
  else process.env.SUPABASE_SECRET_KEY = previousKey;
  return db;
}

test("Supabase member lists page beyond 1000 with deterministic ordering, including exact page boundaries", async (t) => {
  const db = supabaseDatabase();
  let rows = [];
  const calls = [];
  t.mock.method(globalThis, "fetch", async (input) => {
    const url = new URL(input);
    calls.push(url);
    assert.equal(url.pathname, "/rest/v1/vip_members");
    assert.equal(url.searchParams.get("order"), "created_at.desc,id.desc");
    assert.equal(url.searchParams.get("limit"), "500");
    const offset = Number(url.searchParams.get("offset"));
    return new Response(JSON.stringify(rows.slice(offset, offset + 500)));
  });
  for (const count of [0, 499, 500, 1000, 1251]) {
    rows = Array.from({ length: count }, (_, index) => ({ id: `member-${index}`, name: `Member ${index}`, email: `m${index}@example.com` }));
    calls.length = 0;
    const members = await db.listMembers();
    assert.deepEqual(members.map((member) => member.id), rows.map((row) => row.id));
    assert.equal(calls.length, Math.floor(count / 500) + 1);
    assert.deepEqual(calls.map((url) => Number(url.searchParams.get("offset"))), calls.map((_, index) => index * 500));
  }
});

test("a failed later member page rejects instead of presenting a partial list as complete", async (t) => {
  const db = supabaseDatabase();
  t.mock.method(globalThis, "fetch", async (input) => Number(new URL(input).searchParams.get("offset")) === 0
    ? new Response(JSON.stringify(Array.from({ length: 500 }, (_, id) => ({ id: String(id) }))))
    : new Response(JSON.stringify({ message: "Database unavailable" }), { status: 503 }));
  await assert.rejects(db.listMembers(), /Database unavailable/);
});

test("VIPs outside the first 1000 can sign in and are recognized by admin duplicate checks", async (t) => {
  const server = await startTestServer({ memberFixture: true });
  t.after(server.close);
  const session = await signInMember(server.origin, "MEMBER0@EXAMPLE.COM", "TESTER0");
  assert.equal(session.member?.id, "member-0000");
  assert.ok(session.sessionToken);
  const me = await fetch(server.origin + "/api/me", { headers: { Authorization: `Bearer ${session.sessionToken}` } });
  assert.equal(me.status, 200);
  assert.equal((await me.json()).member.id, "member-0000");
  const admin = await fetch(server.origin + "/api/admin/login", { method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ password: "local-feature-test" }) });
  const cookie = admin.headers.get("set-cookie").split(";")[0];
  const listed = await fetch(server.origin + "/api/admin/members", { headers: { Cookie: cookie } }).then((response) => response.json());
  assert.equal(listed.members.length, 1105);
  assert.ok(listed.members.some((member) => member.id === "member-0000"));
  const imported = await fetch(server.origin + "/api/admin/import", { method: "POST", headers: { Cookie: cookie, "Content-Type": "application/json" },
    body: JSON.stringify({ records: [{ firstName: "Member", lastName: "Tester0", email: "member0@example.com" }] }) });
  assert.equal(imported.status, 200);
  const result = await imported.json();
  assert.equal(result.imported.length, 0);
  assert.equal(result.skipped.length, 1);
  assert.equal(result.members.length, 1105);
});
