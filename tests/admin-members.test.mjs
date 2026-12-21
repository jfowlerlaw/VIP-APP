import test from "node:test";
import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import vm from "node:vm";
import { load } from "cheerio";
import { startTestServer, signInMember } from "./test-server.mjs";

const request = (server, path, { method = "GET", body, token, cookie } = {}) => fetch(server.origin + path, {
  method, headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(cookie ? { Cookie: cookie } : {}) },
  body: body === undefined ? undefined : JSON.stringify(body),
});
const login = async (server) => {
  const response = await request(server, "/api/admin/login", { method: "POST", body: { password: "local-feature-test" } });
  assert.equal(response.status, 200);
  return response.headers.get("set-cookie").split(";")[0];
};
const edit = (server, cookie, id, body) => request(server, `/api/admin/members/${encodeURIComponent(id)}`, { method: "PATCH", cookie, body });
const stored = (server) => readFile(join(server.directory, "data/vip-db.json"), "utf8").then(JSON.parse);

test("admin email corrections persist without changing membership data, revoke sessions and old codes, and support the new sign-in", async (t) => {
  const server = await startTestServer();
  t.after(server.close);
  const session = await signInMember(server.origin);
  const second = await signInMember(server.origin);
  const other = await signInMember(server.origin, "jordan@example.com", "Rivera");
  const claim = await request(server, "/api/claim/start", { method: "POST", body: { identity: session.member.email, lastName: "Mitchell" } }).then((r) => r.json());
  const pendingChange = await request(server, "/api/profile/email/start", {
    method: "POST", token: session.sessionToken, body: { email: "pending@example.com" },
  }).then((r) => r.json());
  assert.ok(pendingChange.changeToken);
  const before = await stored(server);
  const original = before.members.find((m) => m.id === session.member.id);
  const path = `/api/admin/members/${session.member.id}`;
  const body = { email: " CORRECTED@EXAMPLE.COM ", status: "Paused", memberId: "Injected", preferences: { appReview: true }, passwordHash: "Injected" };
  assert.equal((await request(server, path, { method: "PATCH", body })).status, 401);
  assert.equal((await request(server, path, { method: "PATCH", body, token: session.sessionToken })).status, 401);
  const cookie = await login(server);
  const response = await edit(server, cookie, session.member.id, body);
  assert.equal(response.status, 200);
  const { member } = await response.json();
  assert.equal(member.email, "corrected@example.com");
  assert.equal(member.id, original.id);
  const after = await stored(server);
  assert.deepEqual(after.members.find((m) => m.id === original.id), { ...original, email: "corrected@example.com" });
  assert.deepEqual(after.members.filter((m) => m.id !== original.id), before.members.filter((m) => m.id !== original.id));
  assert.ok(!after.memberSessions.some((s) => s.memberId === original.id));
  for (const token of [session.sessionToken, second.sessionToken]) {
    assert.equal((await request(server, "/api/me", { token })).status, 401);
  }
  assert.equal((await request(server, "/api/me", { token: other.sessionToken })).status, 200);
  const stale = await request(server, "/api/claim/verify", { method: "POST", body: { claimToken: claim.claimToken, code: claim.devCode } });
  assert.equal(stale.status, 400);
  assert.equal((await request(server, "/api/claim/start", { method: "POST", body: { identity: original.email, lastName: original.lastName } })).status, 404);
  const fresh = await signInMember(server.origin, "corrected@example.com", original.lastName);
  assert.equal(fresh.member.id, original.id);
  const staleChange = await request(server, "/api/profile/email/verify", { method: "POST", token: fresh.sessionToken,
    body: { changeToken: pendingChange.changeToken, code: pendingChange.devCode, currentCode: pendingChange.devCurrentCode } });
  assert.equal(staleChange.status, 400);
  const listed = await request(server, "/api/admin/members", { cookie }).then((r) => r.json());
  assert.equal(listed.members.find((m) => m.id === original.id).email, "corrected@example.com");
});

test("admin member validation is atomic, rejects duplicate emails regardless of case, and preserves sessions on failed edits", async (t) => {
  const server = await startTestServer();
  t.after(server.close);
  const session = await signInMember(server.origin);
  const cookie = await login(server);
  const before = await stored(server);
  for (const body of [null, [], {}, { email: null }, { email: {} }, { email: 123 }, { email: "" }, { email: "bad" },
    { email: "a@b.example\nBCC:someone@example.com" }, { email: `${"a".repeat(249)}@b.com` },
    { firstName: "Changed", lastName: "Mitchell", email: "bad" }, { email: "new@example.com", firstName: "", lastName: "Mitchell" }]) {
    assert.equal((await edit(server, cookie, session.member.id, body)).status, 400, JSON.stringify(body));
    assert.deepEqual((await stored(server)).members, before.members);
  }
  const duplicate = await edit(server, cookie, session.member.id, { firstName: "Must not save", lastName: "Mitchell", email: " JORDAN@EXAMPLE.COM " });
  assert.equal(duplicate.status, 409);
  assert.match((await duplicate.json()).message, /already connected/);
  assert.deepEqual((await stored(server)).members, before.members);
  assert.equal((await request(server, "/api/me", { token: session.sessionToken })).status, 200);
  assert.equal((await edit(server, cookie, "missing", { email: "new@example.com" })).status, 404);
});

test("concurrent admin edits cannot assign the same new email to different members", async (t) => {
  const server = await startTestServer();
  t.after(server.close);
  const cookie = await login(server);
  const members = (await stored(server)).members.slice(0, 2);
  const responses = await Promise.all(members.map((member) => edit(server, cookie, member.id, { email: "shared-new@example.com" })));
  assert.deepEqual(responses.map((r) => r.status).sort(), [200, 409]);
  assert.equal((await stored(server)).members.filter((m) => m.email === "shared-new@example.com").length, 1);
});

test("unchanged shared emails and name-only edits preserve existing sessions, while missing emails can be corrected", async (t) => {
  const server = await startTestServer();
  t.after(server.close);
  const db = await stored(server);
  const [first, second] = db.members;
  first.email = "shared@example.com";
  second.email = "shared@example.com";
  await writeFile(join(server.directory, "data/vip-db.json"), JSON.stringify(db));
  const session = await signInMember(server.origin, first.email, first.lastName);
  const cookie = await login(server);
  const same = await edit(server, cookie, first.id, { email: " SHARED@EXAMPLE.COM ", firstName: "Updated", lastName: session.member.lastName, updateCardName: true });
  assert.equal(same.status, 200);
  const renamed = (await same.json()).member;
  assert.equal(renamed.email, "shared@example.com");
  assert.equal(renamed.cardName, renamed.name);
  assert.equal((await request(server, "/api/me", { token: session.sessionToken })).status, 200);
  const legacyDb = await stored(server);
  legacyDb.members.find((m) => m.id === second.id).email = "";
  await writeFile(join(server.directory, "data/vip-db.json"), JSON.stringify(legacyDb));
  const nameOnly = await edit(server, cookie, second.id, { firstName: "Jordan", lastName: "Rivera" });
  assert.equal(nameOnly.status, 200);
  assert.equal((await nameOnly.json()).member.email, "");
  const corrected = await edit(server, cookie, second.id, { email: "jordan-fixed@example.com" });
  assert.equal(corrected.status, 200);
  assert.equal((await signInMember(server.origin, "jordan-fixed@example.com", "Rivera")).member.id, second.id);
});

test("admin email edits keep reviewer accounts isolated and do not send email automatically", async (t) => {
  const reviewCode = "836291";
  const server = await startTestServer({ reviewCode, mailStatus: 202 });
  t.after(server.close);
  const cookie = await login(server);
  const real = (await stored(server)).members[0];
  assert.equal((await edit(server, cookie, real.id, { email: "REVIEWER@MOEVIP.EXAMPLE" })).status, 400);
  const claim = await request(server, "/api/claim/start", { method: "POST", body: { identity: "reviewer@moevip.example", lastName: "Review" } }).then((r) => r.json());
  const review = await request(server, "/api/claim/verify", { method: "POST", body: { claimToken: claim.claimToken, code: reviewCode } }).then((r) => r.json());
  assert.ok(review.member.isReviewAccount);
  assert.equal((await edit(server, cookie, review.member.id, { email: "real@example.com" })).status, 400);
  const sample = await edit(server, cookie, review.member.id, { email: "updated@moevip.example" });
  assert.equal(sample.status, 200);
  assert.equal((await sample.json()).member.isReviewAccount, true);
  assert.equal((await edit(server, cookie, real.id, { email: "corrected@example.com" })).status, 200);
  await assert.rejects(readFile(join(server.directory, "mail.jsonl")), { code: "ENOENT" });
});

const source = await readFile(new URL("../admin.js", import.meta.url), "utf8");
function element(value = "") {
  const attributes = {};
  return { value, dataset: {}, hidden: false, disabled: false, textContent: "", listeners: {},
    classList: { add() {}, remove() {}, toggle() {} },
    setAttribute(key, value) { attributes[key] = value; }, getAttribute(key) { return attributes[key] ?? null; }, removeAttribute(key) { delete attributes[key]; },
    addEventListener(name, handler) { this.listeners[name] = handler; }, querySelectorAll() { return []; } };
}

function memberEditor(t, fetch = async () => new Response("{}")) {
  const fields = Object.fromEntries(["id", "firstName", "lastName", "email", "updateCardName"].map((name) => [name, element()]));
  fields.updateCardName.type = "checkbox";
  const form = element();
  form.elements = { namedItem: (name) => fields[name] };
  form.reset = () => { for (const field of Object.values(fields)) { field.value = ""; field.checked = false; } };
  const note = element();
  const error = element();
  form.querySelector = (key) => key === "[data-edit-member-email-note]" ? note : error;
  const dialog = element();
  const submit = element();
  const cancel = element();
  dialog.querySelector = () => element();
  dialog.querySelectorAll = () => [...Object.values(fields), submit, cancel];
  dialog.showModal = () => { dialog.open = true; };
  dialog.close = () => { dialog.open = false; };
  const toast = element();
  const table = element();
  const row = { dataset: { memberId: "member-a" }, replaceWith(updated) { this.updated = updated; } };
  table.querySelectorAll = () => [row];
  const elements = { "#edit-member-dialog": dialog, "[data-edit-member-form]": form, "[data-member-table]": table,
    ".toast": toast, "[data-event-start-label]": element(), "[data-event-end-label]": element() };
  const timers = [];
  const context = vm.createContext({ console, URL, URLSearchParams, fetch, EventLinkImporter: class {},
    FormData: class { constructor(form) {
      this.data = Object.fromEntries(Object.entries(fields).map(([key, field]) => [key, field.disabled ? null : field.type === "checkbox" ? field.checked ? "on" : null : field.value]));
    } get(key) { return this.data[key]; } },
    localStorage: { getItem() { return null; }, setItem() {} },
    document: { querySelector: (key) => elements[key] || null, querySelectorAll: () => [], documentElement: { dataset: {} } },
    window: { matchMedia: () => ({ matches: false, addEventListener() {} }), addEventListener() {}, clearTimeout,
      setTimeout: (fn, delay) => { const timer = setTimeout(fn, delay); timers.push(timer); return timer; } },
  });
  const run = (code) => vm.runInContext(code, context);
  run(source);
  run('adminApiReady = true; addMemberRow = (member) => member; filterMembers = () => {};');
  context.member = { id: "member-a", firstName: "Avery", lastName: "Mitchell", email: "avery@example.com", cardName: "Avery Mitchell" };
  run("editMember(member)");
  t.after(() => timers.forEach(clearTimeout));
  return { context, run, fields, form, dialog, submit, cancel, note, error, toast, row,
    save: () => form.listeners.submit({ preventDefault() {} }) };
}

test("member editor exposes email, warns only for real address changes, and sends normalized corrections", async (t) => {
  const $ = load(await readFile(new URL("../admin.html", import.meta.url), "utf8"));
  assert.equal($("#edit-member-dialog input[name=email]").attr("type"), "email");
  assert.equal($("#edit-member-dialog-title").text(), "Edit Member");
  const calls = [];
  let resolve;
  const editor = memberEditor(t, (path, options) => {
    calls.push({ path, options });
    return new Promise((done) => { resolve = done; });
  });
  assert.equal(editor.dialog.open, true);
  assert.equal(editor.fields.email.value, "avery@example.com");
  assert.equal(editor.note.hidden, true);
  editor.fields.email.value = " AVERY@EXAMPLE.COM ";
  editor.fields.email.listeners.input();
  assert.equal(editor.note.hidden, true);
  editor.fields.email.value = " Corrected@Example.com ";
  editor.fields.email.listeners.input();
  assert.equal(editor.note.hidden, false);
  const saving = editor.save();
  await editor.save();
  assert.equal(calls.length, 1);
  assert.equal(editor.submit.disabled, true);
  assert.equal(editor.cancel.disabled, true);
  let prevented = false;
  editor.dialog.listeners.cancel({ preventDefault() { prevented = true; } });
  assert.ok(prevented);
  assert.equal(calls[0].path, "/api/admin/members/member-a");
  assert.deepEqual(JSON.parse(calls[0].options.body), { firstName: "Avery", lastName: "Mitchell", email: "corrected@example.com", updateCardName: true });
  resolve(new Response(JSON.stringify({ member: { ...editor.context.member, email: "corrected@example.com" } })));
  await saving;
  assert.equal(editor.dialog.open, false);
  assert.equal(editor.row.updated.email, "corrected@example.com");
  assert.equal(editor.toast.textContent, "VIP member updated.");
  assert.equal(editor.submit.disabled, false);
});

test("unchanged emails are omitted, and save failures preserve the editor and original row", async (t) => {
  const calls = [];
  const editor = memberEditor(t, async (path, options) => {
    calls.push({ path, options });
    return new Response(JSON.stringify({ message: "That email is already connected to another VIP account." }), { status: 409 });
  });
  editor.fields.email.value = " AVERY@EXAMPLE.COM ";
  await editor.save();
  assert.equal(JSON.parse(calls[0].options.body).email, undefined);
  assert.equal(editor.dialog.open, true);
  assert.equal(editor.row.updated, undefined);
  assert.equal(editor.error.hidden, false);
  assert.match(editor.error.textContent, /already connected/);
  assert.equal(editor.submit.disabled, false);
  editor.run("adminApiReady = false");
  await editor.save();
  assert.equal(calls.length, 1);
  assert.match(editor.error.textContent, /Connect to the admin portal/);
});
