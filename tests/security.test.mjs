import test from "node:test";
import assert from "node:assert/strict";
import { mkdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { startTestServer } from "./test-server.mjs";

const post = (server, path, body = {}, headers = {}) => fetch(server.origin + path, {
  method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body),
});
const claim = (server, identity = "avery@example.com", headers = {}) =>
  post(server, "/api/claim/start", { identity, lastName: "Mitchell" }, headers);
const clock = (server, milliseconds) => writeFile(join(server.directory, "clock-offset"), String(milliseconds));

test("static downloads allow only public app files and assets, never private files or symlinks", async (t) => {
  const server = await startTestServer();
  t.after(server.close);
  await writeFile(join(server.directory, ".env"), "AUDIT_SECRET=not-a-real-secret");
  await mkdir(join(server.directory, ".git"));
  await writeFile(join(server.directory, ".git/config"), "private-repository-configuration");
  await writeFile(join(server.directory, "assets/private.json"), '{"secret":"not-real"}');
  await mkdir(join(server.directory, "assets/.private"));
  await writeFile(join(server.directory, "assets/.private/secret.png"), "private");
  await symlink(join(server.directory, ".env"), join(server.directory, "assets/secret.png"));
  for (const path of ["/.env", "/%2eenv", "/.git/config", "/server.mjs", "/database.mjs", "/data/vip-db.json",
    "/package.json", "/assets/private.json", "/assets/.private/secret.png", "/assets/secret.png", "/assets/", "/assets/missing.png",
    "/assets/%2e%2e/server.mjs", "/assets/%5c..%5c.env"]) {
    for (const method of ["GET", "HEAD"]) {
      const response = await fetch(server.origin + path, { method });
      assert.equal(response.status, 404, `${method} ${path}`);
      assert.ok(!(await response.text()).includes("AUDIT_SECRET"));
    }
  }
  for (const path of ["/", "/index.html", "/admin.html", "/app.js", "/admin.js", "/admin-event-import.js", "/styles.css", "/admin.css",
    "/assets/lucide.min.js", "/assets/lucide.LICENSE", "/assets/just-call-moe-logo.png", "/assets/just-call-moe-vip-card.png"]) {
    const response = await fetch(server.origin + path);
    assert.equal(response.status, 200, path);
    assert.equal(response.headers.get("x-content-type-options"), "nosniff");
    assert.ok((await response.arrayBuffer()).byteLength > 0);
  }
  assert.equal((await fetch(server.origin + "/bad%ZZ")).status, 400);
  assert.equal((await post(server, "/index.html")).status, 405);
  await rm(join(server.directory, "index.html"));
  await symlink(join(server.directory, ".env"), join(server.directory, "index.html"));
  assert.equal((await fetch(server.origin + "/index.html")).status, 404);
});

test("verification email limits follow the member across email case, phone matching and client addresses", async (t) => {
  const server = await startTestServer({ mailStatus: 202, mockClock: true, trustedProxyHops: 1 });
  t.after(server.close);
  for (const [identity, address] of [["avery@example.com", "203.0.113.1"], [" AVERY@EXAMPLE.COM ", "203.0.113.2"], ["4075550188", "203.0.113.3"]]) {
    assert.equal((await claim(server, identity, { "X-Forwarded-For": address })).status, 200);
  }
  const limited = await claim(server, "avery@example.com", { "X-Forwarded-For": "203.0.113.4" });
  assert.equal(limited.status, 429);
  assert.ok(Number(limited.headers.get("retry-after")) > 0);
  assert.equal((await limited.json()).claimToken, undefined);
  assert.equal((await readFile(join(server.directory, "mail.jsonl"), "utf8")).trim().split("\n").length, 3);
  await clock(server, 16 * 60 * 1000);
  assert.equal((await claim(server)).status, 200);
});

test("unknown-member requests are bounded before database work and forwarded headers cannot bypass local limits", async (t) => {
  const server = await startTestServer({ mockClock: true });
  t.after(server.close);
  for (let index = 0; index < 120; index++) {
    assert.equal((await claim(server, `missing${index}@example.com`, { "X-Forwarded-For": `203.0.113.${index}`, "CF-Connecting-IP": `198.51.100.${index}` })).status, 404);
  }
  const limited = await claim(server, "missing-next@example.com", { "X-Forwarded-For": "192.0.2.1" });
  assert.equal(limited.status, 429);
  assert.ok(Number(limited.headers.get("retry-after")) > 0);
  assert.equal((await post(server, "/api/signup/start", {})).status, 429);
  assert.equal((await fetch(server.origin + "/api/health")).status, 200);
  await clock(server, 16 * 60 * 1000);
  assert.equal((await claim(server, "missing@example.com")).status, 404);
});

test("admin brute-force limits use only trusted, canonical client addresses and expire", async (t) => {
  const server = await startTestServer({ mockClock: true, trustedProxyHops: 1 });
  t.after(server.close);
  for (let index = 0; index < 10; index++) {
    assert.equal((await post(server, "/api/admin/login", { password: "wrong" }, { "X-Forwarded-For": `192.0.2.${index}, ::ffff:203.0.113.8` })).status, 401);
  }
  const blocked = await post(server, "/api/admin/login", { password: "local-feature-test" }, { "X-Forwarded-For": "198.51.100.4, 203.0.113.8" });
  assert.equal(blocked.status, 429);
  assert.ok(Number(blocked.headers.get("retry-after")) > 0);
  assert.equal((await post(server, "/api/admin/login", { password: "local-feature-test" }, { "X-Forwarded-For": "203.0.113.9" })).status, 200);
  await clock(server, 16 * 60 * 1000);
  assert.equal((await post(server, "/api/admin/login", { password: "local-feature-test" }, { "X-Forwarded-For": "203.0.113.8" })).status, 200);
});

test("Render uses the edge-verified client address instead of combining all visitors behind a proxy", async (t) => {
  const server = await startTestServer({ render: true, mailStatus: 202, mockClock: true });
  t.after(server.close);
  for (let index = 0; index < 10; index++) {
    assert.equal((await post(server, "/api/admin/login", { password: "wrong" }, { "CF-Connecting-IP": "203.0.113.5", "X-Forwarded-For": `192.0.2.${index}` })).status, 401);
  }
  assert.equal((await post(server, "/api/admin/login", { password: "wrong" }, { "CF-Connecting-IP": "203.0.113.5", "X-Forwarded-For": "192.0.2.200" })).status, 429);
  const response = await post(server, "/api/admin/login", { password: "local-feature-test" }, { "CF-Connecting-IP": "203.0.113.6" });
  assert.equal(response.status, 200);
  assert.match(response.headers.get("set-cookie"), /; Secure/);
  const started = await claim(server, "avery@example.com", { "CF-Connecting-IP": "203.0.113.7" });
  assert.equal((await started.json()).devCode, undefined);
});

test("password attempts are throttled by normalized account as well as client address", async (t) => {
  const server = await startTestServer({ mockClock: true });
  t.after(server.close);
  for (let index = 0; index < 10; index++) {
    assert.equal((await post(server, "/api/login/password", { email: index % 2 ? "AVERY@EXAMPLE.COM" : "avery@example.com", password: "wrong" })).status, 401);
  }
  const limited = await post(server, "/api/login/password", { email: "avery@example.com", password: "wrong" });
  assert.equal(limited.status, 429);
  assert.ok(Number(limited.headers.get("retry-after")) > 0);
  assert.equal((await claim(server)).status, 200);
  await clock(server, 16 * 60 * 1000);
  assert.equal((await post(server, "/api/login/password", { email: "avery@example.com", password: "wrong" })).status, 401);
});

test("admin logout revokes only that session; successful sign-in resets failures and production never logs credentials", async (t) => {
  const server = await startTestServer({ production: true, mailStatus: 202, mockClock: true });
  t.after(server.close);
  const login = () => post(server, "/api/admin/login", { password: "local-feature-test" });
  for (let index = 0; index < 9; index++) assert.equal((await post(server, "/api/admin/login", { password: "wrong" })).status, 401);
  const first = await login();
  assert.equal(first.status, 200);
  const firstCookie = first.headers.get("set-cookie").split(";")[0];
  assert.match(first.headers.get("set-cookie"), /HttpOnly/);
  assert.match(first.headers.get("set-cookie"), /Secure/);
  const second = await login();
  assert.equal(second.status, 200);
  const secondCookie = second.headers.get("set-cookie").split(";")[0];
  const logout = await post(server, "/api/admin/logout", {}, { Cookie: firstCookie });
  assert.equal(logout.status, 200);
  assert.match(logout.headers.get("set-cookie"), /Max-Age=0/);
  assert.equal((await fetch(server.origin + "/api/admin/members", { headers: { Cookie: firstCookie } })).status, 401);
  assert.equal((await fetch(server.origin + "/api/admin/members", { headers: { Cookie: secondCookie } })).status, 200);
  await clock(server, 13 * 60 * 60 * 1000);
  assert.equal((await fetch(server.origin + "/api/admin/members", { headers: { Cookie: secondCookie } })).status, 401);
  assert.ok(!server.readLogs().includes("local-feature-test"));
  assert.ok(!server.readLogs().includes("Local admin password"));
});

test("production requires an explicit admin password and failed email delivery cannot yield a claim challenge", async (t) => {
  await assert.rejects(startTestServer({ production: true, adminPassword: "" }), /Set VIP_ADMIN_PASSWORD/);
  const server = await startTestServer({ production: true, mailStatus: 500 });
  t.after(server.close);
  const response = await claim(server);
  assert.equal(response.status, 502);
  const result = await response.json();
  assert.equal(result.claimToken, undefined);
  assert.equal(result.devCode, undefined);
  assert.ok(!server.readLogs().includes("local-feature-test"));
  assert.ok(!server.readLogs().includes("Verification code for"));
});

test("the iOS wrapper and JavaScript bridge use the same patched framework and retain push registration", async () => {
  const root = new URL("../", import.meta.url);
  const manifest = JSON.parse(await readFile(new URL("package.json", root), "utf8"));
  const lock = JSON.parse(await readFile(new URL("package-lock.json", root), "utf8"));
  const version = lock.packages["node_modules/@capacitor/ios"].version;
  assert.match(version, /^\d+\.\d+\.\d+$/);
  const [major, minor] = version.split(".").map(Number);
  assert.ok(major > 8 || (major === 8 && minor >= 7), "Use a release including the proxy and native-bridge security fixes.");
  assert.equal(manifest.dependencies["@capacitor/ios"], version);
  assert.equal(manifest.dependencies["@capacitor/core"], version);
  assert.equal(lock.packages["node_modules/@capacitor/core"].version, version);
  const swiftPackage = await readFile(new URL("ios/App/CapApp-SPM/Package.swift", root), "utf8");
  assert.ok(swiftPackage.includes(`exact: "${version}"`));
  const pushPlugin = await readFile(new URL("ios/App/App/PushNotificationsPlugin.swift", root), "utf8");
  assert.ok(pushPlugin.includes("@objc(PushNotificationsPlugin)"));
  assert.ok(pushPlugin.includes('public let jsName = "PushNotifications"'));
  const project = await readFile(new URL("ios/App/App.xcodeproj/project.pbxproj", root), "utf8");
  assert.ok(project.includes("PushNotificationsPlugin.swift in Sources"));
});
