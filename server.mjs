import { createServer } from "node:http";
import http2 from "node:http2";
import { realpath, stat } from "node:fs/promises";
import { createReadStream, existsSync, readFileSync } from "node:fs";
import { extname, join, normalize, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { createSign, randomBytes, randomInt, randomUUID, scrypt, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";
import { createDatabase } from "./database.mjs";
import { buildEventCalendar } from "./event-calendar.mjs";
import { importEvent, EventImportError } from "./event-import.mjs";
import ipaddr from "ipaddr.js";

const rootDir = fileURLToPath(new URL(".", import.meta.url));
loadLocalEnv();

const productionMode = process.env.NODE_ENV === "production" || process.env.RENDER === "true";
if (productionMode && !String(process.env.VIP_ADMIN_PASSWORD || "").trim()) {
  throw new Error("Set VIP_ADMIN_PASSWORD to a private password before starting production.");
}
const scryptAsync = promisify(scrypt);
const port = Number(process.env.PORT || process.argv.at(2) || 8787);
const host = process.env.HOST || "127.0.0.1";
const memberSessions = new Map();
const adminSessions = new Map();
const pendingClaims = new Map();
const signupSendLimits = new Map();
const emailChangeSendLimits = new Map();
const pendingEmailChanges = new Map();
const accountDeletionSendLimits = new Map();
const pendingAccountDeletions = new Map();
const reviewSignInLimits = new Map();
const authRequestLimits = new Map();
const claimSendLimits = new Map();
const adminLoginLimits = new Map();
const passwordLoginLimits = new Map();
const reviewEmail = "reviewer@moevip.example";
const reviewCode = String(process.env.VIP_REVIEW_CODE || "").trim();
if (reviewCode && !/^\d{6}$/.test(reviewCode)) throw new Error("VIP_REVIEW_CODE must be a private six-digit code, or empty to disable App Review access.");
let memberWriteQueue = Promise.resolve();
const mailingFieldNames = ["addressLine1", "addressLine2", "city", "state", "postalCode", "country"];
const claimDurationMs = 1000 * 60 * 15;
const signupConflictMessage = "That email or phone number is already connected to a VIP account. Sign in instead, or email vip@justcallmoe.com for help.";
const maxBodyBytes = 1_000_000;
const conciergeEmail = process.env.VIP_REQUEST_EMAIL || "vip@justcallmoe.com";
const memberSessionDurationMs = 1000 * 60 * 60 * 24 * 90;
const passwordMinLength = 8;
const passwordHashParams = { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };
const apnsJwtCache = {
  cacheKey: "",
  token: "",
  createdAt: 0,
};
const nativeCorsOrigins = new Set([
  "capacitor://localhost",
  "ionic://localhost",
  "https://localhost",
  "http://localhost",
  ...(process.env.VIP_NATIVE_ORIGINS || "")
    .split(",")
    .map((origin) => origin.trim())
    .filter(Boolean),
]);

const mimeTypes = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
  ".md": "text/markdown; charset=utf-8",
};
const publicEntryFiles = new Set([
  "/index.html", "/admin.html", "/styles.css", "/admin.css", "/app.js", "/admin.js", "/admin-event-import.js",
]);
const publicAssetExtensions = new Set([".js", ".css", ".png", ".jpg", ".jpeg", ".webp", ".svg", ".ico", ".woff", ".woff2"]);

const seedDatabase = {
  members: [
    {
      id: "mem_avery_mitchell",
      name: "Avery Mitchell",
      cardName: "Avery Mitchell",
      email: "avery@example.com",
      phone: "4075550188",
      city: "Orlando",
      memberId: "JCM-VIP-0248",
      joined: "2024",
      status: "Active",
      claimedAt: null,
      preferences: {
        smsAlerts: true,
        emailUpdates: true,
        walletUpdates: true,
      },
    },
    {
      id: "mem_jordan_rivera",
      name: "Jordan Rivera",
      cardName: "Jordan Rivera",
      email: "jordan@example.com",
      phone: "4075550199",
      city: "Tampa",
      memberId: "JCM-VIP-0249",
      joined: "2025",
      status: "Active",
      claimedAt: null,
      preferences: {
        smsAlerts: true,
        emailUpdates: true,
        walletUpdates: true,
      },
    },
    {
      id: "mem_sam_carter",
      name: "Sam Carter",
      cardName: "Sam Carter",
      email: "sam@example.com",
      phone: "4075550177",
      city: "West Palm Beach",
      memberId: "JCM-VIP-0250",
      joined: "2024",
      status: "Paused",
      claimedAt: null,
      preferences: {
        smsAlerts: false,
        emailUpdates: true,
        walletUpdates: true,
      },
    },
  ],
  events: [
    {
      id: "evt_restaurant_night",
      title: "VIP Restaurant Night",
      copy: "Local restaurant invite for VIP members and guests.",
      city: "Orlando",
      dateLabel: "Jun 18, 2026",
      timeLabel: "6:30 PM",
      location: "Orlando",
      source: "",
      eventbriteUrl:
        "https://www.eventbrite.com/e/second-annual-just-call-moe-celebrity-bowl-o-rama-tickets-1237735242429",
      image:
        "https://justcallmoe.com/wp-content/uploads/2024/04/Just-Call-Moe-VIP-Signup-4.webp",
      visible: true,
    },
    {
      id: "evt_party_tampa",
      title: "Just Call Moe Party",
      copy: "Members-only celebration with VIP member welcome table.",
      city: "Tampa",
      dateLabel: "Jul 09, 2026",
      timeLabel: "7:00 PM",
      location: "Tampa",
      source: "",
      eventbriteUrl:
        "https://www.eventbrite.com/e/second-annual-just-call-moe-celebrity-bowl-o-rama-tickets-1237735242429",
      image:
        "https://justcallmoe.com/wp-content/uploads/2024/04/Just-Call-Moe-VIP-Signup-1.webp",
      visible: true,
    },
  ],
  perks: [
    {
      id: "perk_shop_discount",
      title: "Shop discount",
      description: "Use code MOEVIP for merchandise at Shop.JustCallMoe.com.",
      note: "Available now",
      icon: "badge-percent",
      accent: "red",
      buttonLabel: "Copy",
      actionUrl: "",
      actionMessage: "VIP shop code copied: MOEVIP",
      visible: true,
    },
    {
      id: "perk_merch_alerts",
      title: "Free merch alerts",
      description: "Be first to hear when new VIP merchandise drops.",
      note: "SMS and email eligible",
      icon: "megaphone",
      accent: "blue",
      buttonLabel: "On",
      actionUrl: "",
      actionMessage: "Merch alerts enabled.",
      visible: true,
    },
    {
      id: "perk_private_group",
      title: "Private group",
      description: "Access the members-only Just Call Moe VIP Facebook community.",
      note: "Members-only access",
      icon: "users",
      accent: "green",
      buttonLabel: "Join",
      actionUrl: "https://www.facebook.com/share/g/1B5JVZj46a/",
      actionMessage: "",
      visible: true,
    },
  ],
  requests: [
    {
      id: "req_avery_event_help",
      memberId: "mem_avery_mitchell",
      memberName: "Avery Mitchell",
      type: "Event help",
      message: "Can you send details about the next VIP event?",
      emailTo: "vip@justcallmoe.com",
      status: "Open",
      createdAt: "2026-06-05T13:00:00.000Z",
    },
    {
      id: "req_jordan_profile",
      memberId: "mem_jordan_rivera",
      memberName: "Jordan Rivera",
      type: "Profile help",
      message: "Asked about VIP contact preferences.",
      emailTo: "vip@justcallmoe.com",
      status: "In review",
      createdAt: "2026-06-05T13:10:00.000Z",
    },
  ],
  pushTokens: [],
};

const vipDb = createDatabase({ rootDir, seedDatabase });

const server = createServer(async (req, res) => {
  try {
    const url = new URL(req.url, `http://${req.headers.host || "localhost"}`);

    if (url.pathname.startsWith("/api/")) {
      applyCors(req, res);
      if (req.method === "OPTIONS") {
        res.writeHead(204);
        res.end();
        return;
      }

      await handleApi(req, res, url);
      return;
    }

    await serveStatic(req, res, url);
  } catch (error) {
    console.error(error);
    sendJson(res, 500, { message: "Server error" });
  }
});

await vipDb.ensureDatabase();

server.listen(port, host, () => {
  const listeningPort = server.address().port;
  console.log(`VIP beta server running at http://127.0.0.1:${listeningPort}/index.html`);
  console.log(`Admin dashboard available at http://127.0.0.1:${listeningPort}/admin.html`);
  if (host !== "127.0.0.1") {
    console.log(`Network host enabled on ${host}:${port}`);
  }
});

async function handleApi(req, res, url) {
  const route = `${req.method} ${url.pathname}`;

  if (["POST /api/claim/start", "POST /api/signup/start"].includes(route)) {
    const retryAfter = reserveRateLimit(authRequestLimits, [[clientAddress(req), 120]]);
    if (retryAfter) {
      res.setHeader("Retry-After", String(retryAfter));
      sendJson(res, 429, { message: "Too many sign-in requests. Please wait 15 minutes before trying again." });
      return;
    }
  }

  if (route === "GET /api/health") {
    sendJson(res, 200, { ok: true, mode: "vip-beta", database: vipDb.mode });
    return;
  }

  if (route === "GET /api/events") {
    sendJson(res, 200, {
      events: await vipDb.listEvents({ visibleOnly: true }),
    });
    return;
  }

  const calendarMatch = url.pathname.match(/^\/api\/events\/([^/]+)\/calendar\.ics$/);
  if (req.method === "GET" && calendarMatch) {
    const event = (await vipDb.listEvents({ visibleOnly: true })).find((item) => item.id === decodeURIComponent(calendarMatch[1]));
    if (!event) {
      sendJson(res, 404, { message: "Event not found." });
      return;
    }
    let calendar;
    try {
      calendar = buildEventCalendar(event);
    } catch (error) {
      sendJson(res, 400, { message: error.message });
      return;
    }
    res.writeHead(200, {
      "Content-Type": "text/calendar; charset=utf-8",
      "Content-Disposition": 'attachment; filename="vip-event.ics"',
      "Cache-Control": "no-store",
    });
    res.end(calendar);
    return;
  }

  if (req.method === "DELETE" && /^\/api\/notifications\/[^/]+$/.test(url.pathname)) {
    const member = await requireMember(req);
    if (!member) {
      sendJson(res, 401, { message: "Not signed in" });
      return;
    }
    const id = decodeURIComponent(url.pathname.split("/")[3]);
    if (!await vipDb.deleteNotification(member.id, id)) {
      sendJson(res, 404, { message: "Notification not found." });
      return;
    }
    sendJson(res, 200, { ok: true });
    return;
  }

  if (route === "GET /api/notifications" || route === "POST /api/notifications/read-all" ||
      (req.method === "PATCH" && /^\/api\/notifications\/[^/]+\/read$/.test(url.pathname))) {
    const member = await requireMember(req);
    if (!member) {
      sendJson(res, 401, { message: "Not signed in" });
      return;
    }
    const notifications = await vipDb.listNotifications(member.id);
    if (req.method !== "GET") {
      const id = req.method === "PATCH" ? decodeURIComponent(url.pathname.split("/")[3]) : null;
      const selected = id ? notifications.filter((item) => item.id === id) : notifications;
      if (id && !selected.length) {
        sendJson(res, 404, { message: "Notification not found." });
        return;
      }
      await vipDb.markNotificationsRead(member.id, selected.filter((item) => !item.readAt).map((item) => item.id));
      sendJson(res, 200, { ok: true });
      return;
    }
    sendJson(res, 200, { notifications: notifications.map(({ memberId, ...item }) => item) });
    return;
  }

  if (route === "GET /api/perks") {
    const perks = await vipDb.listPerks({ visibleOnly: true });
    sendJson(res, 200, { perks: perks.map(publicPerk) });
    return;
  }

  if (route === "GET /api/me") {
    const member = await requireMember(req);
    if (!member) {
      sendJson(res, 401, { message: "Not signed in" });
      return;
    }
    sendJson(res, 200, { member: publicMember(member) });
    return;
  }

  if (route === "POST /api/logout") {
    const sessionToken = memberSessionTokenFromRequest(req);
    if (sessionToken) {
      await forgetMemberSession(sessionToken);
    }
    clearCookie(res, "vip_session");
    sendJson(res, 200, { ok: true });
    return;
  }

  if (route === "POST /api/claim/start") {
    const body = await readJsonBody(req);
    const identity = String(body.identity || "");
    const lastName = String(body.lastName || "");
    const reviewLogin = identity.trim().toLowerCase() === reviewEmail;
    let member;
    if (reviewLogin) {
      if (reviewCode && lastName.trim().toLowerCase() === "review") {
        const retryAfter = reserveRateLimit(reviewSignInLimits, [["all", 30]]);
        if (retryAfter) {
          res.setHeader("Retry-After", String(retryAfter));
          sendJson(res, 429, { message: "Too many App Review sign-in requests. Please wait 15 minutes before trying again." });
          return;
        }
        member = await ensureReviewMember();
      }
    } else {
      const db = await vipDb.readDb();
      member = findMemberForClaim(db.members, identity, lastName);
    }

    if (!member) {
      sendJson(res, 404, {
        message: "If this matches a VIP record, a verification code will be sent.",
      });
      return;
    }

    removeExpiredClaims();
    const claimToken = token();
    const code = verificationCodeForMember(member);
    if (!reviewLogin) {
      const retryAfter = reserveRateLimit(claimSendLimits, [[member.id, 3]]);
      if (retryAfter) {
        res.setHeader("Retry-After", String(retryAfter));
        sendJson(res, 429, { message: "Too many verification code requests. Use a code already sent, or wait 15 minutes before requesting another." });
        return;
      }
    }
    pendingClaims.set(claimToken, {
      code,
      memberId: member.id,
      reviewAccount: isReviewMember(member),
      expiresAt: Date.now() + claimDurationMs,
    });

    if (showDevCodes() && !reviewLogin) {
      console.log(`[vip beta] Verification code for ${member.name}: ${code}`);
    }
    const email = await sendVerificationEmail({ member, code });
    if (!mailReady(email) && !showDevCodes()) {
      pendingClaims.delete(claimToken);
      sendJson(res, 502, { message: "The verification email could not be sent. Please try again later or email vip@justcallmoe.com for help." });
      return;
    }

    sendJson(res, 200, {
      claimToken,
      destination: maskDestination(member, identity),
      devCode: showDevCodes() && !reviewLogin ? code : undefined,
      reviewAccount: reviewLogin || undefined,
      email,
    });
    return;
  }

  if (route === "POST /api/signup/start") {
    const body = await readJsonBody(req);
    const signup = normalizeSignup(body);
    if (!signup) {
      sendJson(res, 400, { message: "Enter your name and a valid email. Check any optional phone or mailing address fields you entered." });
      return;
    }
    if (signup.email === reviewEmail) {
      sendJson(res, 409, { message: "That address is reserved for the App Review sample account." });
      return;
    }
    if (signupConflicts(await vipDb.listMembers(), signup)) {
      sendJson(res, 409, { message: signupConflictMessage });
      return;
    }
    const retryAfter = reserveSignupEmail(signup.email);
    if (retryAfter) {
      res.setHeader("Retry-After", String(retryAfter));
      sendJson(res, 429, { message: "Too many sign-up code requests. Please wait 15 minutes before trying again." });
      return;
    }
    removeExpiredClaims();
    const claimToken = token();
    const code = verificationCode();
    pendingClaims.set(claimToken, { code, signup, expiresAt: Date.now() + claimDurationMs });
    const email = await sendVerificationEmail({ member: { ...signup, name: `${signup.firstName} ${signup.lastName}` }, code });
    if (email.status !== "sent" && !showDevCodes()) {
      pendingClaims.delete(claimToken);
      sendJson(res, 502, { message: "The verification email could not be sent. Please try again later or email vip@justcallmoe.com for help." });
      return;
    }
    sendJson(res, 200, {
      claimToken,
      destination: maskDestination(signup, signup.email),
      devCode: showDevCodes() ? code : undefined,
      email,
    });
    return;
  }

  if (route === "POST /api/claim/verify") {
    const body = await readJsonBody(req);
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      sendJson(res, 400, { message: "Enter your verification code." });
      return;
    }
    const claimToken = String(body.claimToken || "");
    const claim = pendingClaims.get(claimToken);
    const code = String(body.code || "").trim();

    if (!claim || claim.expiresAt < Date.now() || (claim.reviewAccount && (!reviewCode || !safeEqual(claim.code, reviewCode)))) {
      pendingClaims.delete(claimToken);
      sendJson(res, 400, { message: "That code expired or is no longer valid. Request a new one." });
      return;
    }
    if (claim.verifying) {
      sendJson(res, 409, { message: "Your code is already being verified. Please wait." });
      return;
    }
    if (!safeEqual(code, claim.code)) {
      claim.attempts = (claim.attempts || 0) + 1;
      if (claim.attempts >= 6) {
        pendingClaims.delete(claimToken);
        sendJson(res, 400, { message: "Too many incorrect codes. Request a new one." });
        return;
      }
      sendJson(res, 400, { message: "That code did not match." });
      return;
    }

    claim.verifying = true;
    try {
      let updatedMember;
      if (claim.signup) {
        updatedMember = await registerVerifiedMember(claim.signup);
        if (!updatedMember) {
          pendingClaims.delete(claimToken);
          sendJson(res, 409, { message: signupConflictMessage });
          return;
        }
      } else {
        const member = await vipDb.getMemberById(claim.memberId);
        if (!member || isPausedStatus(member.status)) {
          pendingClaims.delete(claimToken);
          sendJson(res, 404, { message: "Member record is unavailable. Please contact vip@justcallmoe.com." });
          return;
        }
        updatedMember = await withMemberWrite(() => vipDb.updateMember(member.id, {
          claimedAt: new Date().toISOString(),
          status: memberStatusAfterClaim(member.status),
        }));
        if (!updatedMember) {
          sendJson(res, 404, { message: "Member record not found." });
          return;
        }
      }
      pendingClaims.delete(claimToken);
      const sessionToken = await createMemberSession(req, res, updatedMember.id);
      sendJson(res, 200, { member: publicMember(updatedMember), sessionToken, createdAccount: Boolean(claim.signup) });
    } finally {
      claim.verifying = false;
    }
    return;
  }

  if (route === "POST /api/login/password") {
    const body = await readJsonBody(req);
    const email = String(body.email || "").trim().toLowerCase();
    const password = String(body.password || "");
    const failedLoginMessage =
      "Email or password did not match. If you have not created a password yet, use Email code first.";

    const address = clientAddress(req);
    const emailKey = `email:${email.slice(0, 320)}`;
    const retryAfter = reserveRateLimit(passwordLoginLimits, [[`ip:${address}`, 30], [emailKey, 10]]);
    if (retryAfter) {
      res.setHeader("Retry-After", String(retryAfter));
      sendJson(res, 429, { message: "Too many password attempts. Use Email code, or wait 15 minutes before trying again." });
      return;
    }

    if (!email.includes("@") || password.length === 0) {
      sendJson(res, 400, { message: "Enter your email and password." });
      return;
    }

    const db = await vipDb.readDb();
    const member = findMemberByEmail(db.members, email);
    if (!member || member.status === "Paused" || isReviewMember(member)) {
      sendJson(res, 401, { message: failedLoginMessage });
      return;
    }

    if (!member.passwordHash) {
      sendJson(res, 401, { message: failedLoginMessage });
      return;
    }

    if (!(await verifyPassword(password, member.passwordHash))) {
      sendJson(res, 401, { message: failedLoginMessage });
      return;
    }

    passwordLoginLimits.delete(`ip:${address}`);
    passwordLoginLimits.delete(emailKey);

    const sessionToken = await createMemberSession(req, res, member.id);
    sendJson(res, 200, { member: publicMember(member), sessionToken });
    return;
  }

  if (route === "POST /api/profile") {
    const member = await requireMember(req);
    if (!member) {
      sendJson(res, 401, { message: "Not signed in" });
      return;
    }

    const body = await readJsonBody(req);
    try {
      const result = await withMemberWrite(async () => {
        const current = await vipDb.getMemberById(member.id);
        if (!current) return { status: 404, message: "Member record not found." };
        const patch = normalizeProfilePatch(current, body);
        if (patch.error) return { status: 400, message: patch.error };
        if (patch.phone && (await vipDb.listMembers()).some((other) => other.id !== member.id && digitsOnly(other.phone) === patch.phone)) {
          return { status: 409, message: "That phone number is already connected to another VIP account." };
        }
        const updated = Object.keys(patch).length ? await vipDb.updateMember(member.id, patch) : current;
        return updated ? { member: updated } : { status: 404, message: "Member record not found." };
      });
      sendJson(res, result.status || 200, result.status ? { message: result.message } : { member: publicMember(result.member) });
    } catch (error) {
      if (error.status !== 409) throw error;
      sendJson(res, 409, { message: "That phone number is already connected to another VIP account." });
    }
    return;
  }

  if (["POST /api/profile/email/start", "POST /api/profile/email/verify", "DELETE /api/profile/email"].includes(route)) {
    const member = await requireMember(req);
    if (!member || isPausedStatus(member.status)) {
      sendJson(res, 401, { message: "Please sign in to update your email." });
      return;
    }
    const body = await readJsonBody(req);
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      sendJson(res, 400, { message: "Enter your new email or verification code." });
      return;
    }
    if (route === "POST /api/profile/email/start") {
      const email = cleanMemberField(body.email).toLowerCase();
      if (!validMemberEmail(email) || email === member.email.trim().toLowerCase()) {
        sendJson(res, 400, { message: "Enter a valid new email address, different from your current one." });
        return;
      }
      if ((isReviewMember(member) && !email.endsWith(".example")) || (!isReviewMember(member) && email === reviewEmail)) {
        sendJson(res, 400, { message: isReviewMember(member)
          ? "Use an address ending in .example for the App Review sample account. No real email will be sent."
          : "That email is reserved for App Review. Choose a different email address." });
        return;
      }
      if ((await vipDb.listMembers()).some((other) => other.id !== member.id && other.email.trim().toLowerCase() === email)) {
        sendJson(res, 409, { message: "That email is already connected to another VIP account." });
        return;
      }
      if (pendingEmailChanges.get(member.id)?.verifying) {
        sendJson(res, 409, { message: "Your email is being updated. Please wait." });
        return;
      }
      const retryAfter = reserveRateLimit(emailChangeSendLimits, [[`member:${member.id}`, 3], [`email:${email}`, 3], ["all", 100]]);
      if (retryAfter) {
        res.setHeader("Retry-After", String(retryAfter));
        sendJson(res, 429, { message: "Too many email-change code requests. Please wait 15 minutes before trying again." });
        return;
      }
      for (const [id, pending] of pendingEmailChanges) {
        if (pending.expiresAt < Date.now() && !pending.verifying) pendingEmailChanges.delete(id);
      }
      const pending = { token: token(), email, currentEmail: member.email, code: verificationCodeForMember(member), expiresAt: Date.now() + claimDurationMs, attempts: 0 };
      pending.currentCode = verificationCodeForMember(member);
      while (!showDevCodes() && !isReviewMember(member) && pending.currentCode === pending.code) pending.currentCode = verificationCode();
      pendingEmailChanges.set(member.id, pending);
      const currentEmailResult = await sendVerificationEmail({ member, code: pending.currentCode, purpose: "email-change-current", proposedEmail: email });
      const emailResult = ["sent", "review"].includes(currentEmailResult.status) || showDevCodes()
        ? await sendVerificationEmail({ member: { ...member, email }, code: pending.code, purpose: "email-change" })
        : currentEmailResult;
      if (pendingEmailChanges.get(member.id) !== pending) {
        sendJson(res, 409, { message: "Another email-change request was started. Use the latest code." });
        return;
      }
      if ((!mailReady(emailResult) || !mailReady(currentEmailResult)) && !showDevCodes()) {
        pendingEmailChanges.delete(member.id);
        sendJson(res, 502, { message: "The verification email could not be sent. Your current email has not changed. Please try again later." });
        return;
      }
      sendJson(res, 200, { changeToken: pending.token, destination: maskDestination({ email }, email), currentDestination: maskDestination(member, member.email),
        devCode: showDevCodes() && !isReviewMember(member) ? pending.code : undefined, devCurrentCode: showDevCodes() && !isReviewMember(member) ? pending.currentCode : undefined,
        reviewAccount: isReviewMember(member) || undefined });
      return;
    }
    const pending = pendingEmailChanges.get(member.id);
    if (route === "DELETE /api/profile/email") {
      if (pending?.verifying) {
        sendJson(res, 409, { message: "Your email is being updated. Please wait." });
        return;
      }
      if (pending?.token === body.changeToken) pendingEmailChanges.delete(member.id);
      sendJson(res, 200, { ok: true });
      return;
    }
    if (!pending || pending.token !== body.changeToken || pending.expiresAt < Date.now()) {
      if (pending?.expiresAt < Date.now()) pendingEmailChanges.delete(member.id);
      sendJson(res, 400, { message: "That code expired or is no longer valid. Request a new one." });
      return;
    }
    if (pending.verifying) {
      sendJson(res, 409, { message: "Your email is already being verified. Please wait." });
      return;
    }
    const newCodeMatches = safeEqual(String(body.code || "").trim(), pending.code);
    const currentCodeMatches = safeEqual(String(body.currentCode || "").trim(), pending.currentCode);
    if (!newCodeMatches || !currentCodeMatches) {
      pending.attempts += 1;
      if (pending.attempts >= 6) pendingEmailChanges.delete(member.id);
      sendJson(res, 400, { message: pending.attempts >= 6 ? "Too many incorrect codes. Request a new one." : "That code did not match." });
      return;
    }
    pending.verifying = true;
    try {
      const result = await withMemberWrite(async () => {
        const current = await vipDb.getMemberById(member.id);
        if (!current || current.email !== pending.currentEmail || isPausedStatus(current.status)) {
          return { status: 409, message: "Your account changed. Start a new email verification." };
        }
        if ((await vipDb.listMembers()).some((other) => other.id !== member.id && other.email.trim().toLowerCase() === pending.email)) {
          return { status: 409, message: "That email is already connected to another VIP account." };
        }
        const updated = await vipDb.updateMember(member.id, { email: pending.email });
        return updated ? { member: updated } : { status: 404, message: "Member record not found." };
      });
      pendingEmailChanges.delete(member.id);
      if (result.status) {
        sendJson(res, result.status, { message: result.message });
        return;
      }
      await removeMemberSessions(member.id);
      const sessionToken = await createMemberSession(req, res, member.id);
      sendJson(res, 200, { member: publicMember(result.member), sessionToken });
      void sendEmailChangeNotice(member, pending.email).catch(() => console.warn("Email-change notice could not be sent."));
    } catch (error) {
      if (error.status !== 409) throw error;
      pendingEmailChanges.delete(member.id);
      sendJson(res, 409, { message: "That email is already connected to another VIP account." });
    } finally {
      pending.verifying = false;
    }
    return;
  }

  if (route === "POST /api/profile/delete/start" || route === "DELETE /api/profile") {
    const member = await requireMember(req);
    if (!member) {
      sendJson(res, 401, { message: "Please sign in to delete your account." });
      return;
    }
    const body = await readJsonBody(req);
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      sendJson(res, 400, { message: "Enter the account deletion code from your email." });
      return;
    }
    if (route === "POST /api/profile/delete/start") {
      if (pendingAccountDeletions.get(member.id)?.deleting) {
        sendJson(res, 409, { message: "Your account is being deleted. Please wait." });
        return;
      }
      const retryAfter = reserveRateLimit(accountDeletionSendLimits, [[member.id, 3], ["all", 100]]);
      if (retryAfter) {
        res.setHeader("Retry-After", String(retryAfter));
        sendJson(res, 429, { message: "Too many deletion code requests. Please wait 15 minutes before trying again." });
        return;
      }
      for (const [id, pending] of pendingAccountDeletions) {
        if (pending.expiresAt < Date.now() && !pending.deleting) pendingAccountDeletions.delete(id);
      }
      const pending = { token: token(), email: member.email, code: verificationCodeForMember(member), expiresAt: Date.now() + claimDurationMs, attempts: 0 };
      pendingAccountDeletions.set(member.id, pending);
      const email = await sendVerificationEmail({ member, code: pending.code, purpose: "account-deletion" });
      if (pendingAccountDeletions.get(member.id) !== pending) {
        sendJson(res, 409, { message: "Your account or deletion request changed. Request a new code." });
        return;
      }
      if (!mailReady(email) && !showDevCodes()) {
        pendingAccountDeletions.delete(member.id);
        sendJson(res, 502, { message: "The deletion code could not be sent. Your account has not been deleted. Please try again later." });
        return;
      }
      sendJson(res, 200, { deleteToken: pending.token, destination: maskDestination(member, member.email),
        devCode: showDevCodes() && !isReviewMember(member) ? pending.code : undefined, reviewAccount: isReviewMember(member) || undefined });
      return;
    }
    const pending = pendingAccountDeletions.get(member.id);
    if (!pending || pending.token !== body.deleteToken || pending.expiresAt < Date.now()) {
      if (pending?.expiresAt < Date.now()) pendingAccountDeletions.delete(member.id);
      sendJson(res, 400, { message: "That deletion code expired or is no longer valid. Request a new one." });
      return;
    }
    if (pending.deleting) {
      sendJson(res, 409, { message: "Your account is already being deleted. Please wait." });
      return;
    }
    if (!safeEqual(String(body.code || "").trim(), pending.code)) {
      pending.attempts += 1;
      if (pending.attempts >= 6) pendingAccountDeletions.delete(member.id);
      sendJson(res, 400, { message: pending.attempts >= 6 ? "Too many incorrect codes. Request a new one." : "That deletion code did not match." });
      return;
    }
    pending.deleting = true;
    try {
      const result = await withMemberWrite(async () => {
        const current = await vipDb.getMemberById(member.id);
        if (!current || current.email !== pending.email || pendingAccountDeletions.get(member.id) !== pending) return null;
        return vipDb.deleteMember(member.id);
      });
      if (!result) {
        pendingAccountDeletions.delete(member.id);
        sendJson(res, 409, { message: "Your account changed. Request a new deletion code." });
        return;
      }
      await removeMemberSessions(member.id);
      clearCookie(res, "vip_session");
      sendJson(res, 200, { ok: true });
    } finally {
      pending.deleting = false;
    }
    return;
  }

  if (route === "POST /api/profile/password") {
    const member = await requireMember(req);
    if (!member) {
      sendJson(res, 401, { message: "Not signed in" });
      return;
    }

    const body = await readJsonBody(req);
    const password = String(body.password || "");
    if (password.length < passwordMinLength) {
      sendJson(res, 400, { message: `Use at least ${passwordMinLength} characters for your password.` });
      return;
    }

    let storedMember;
    try {
      storedMember = await vipDb.updateMember(member.id, {
        passwordHash: await hashPassword(password),
        passwordSetAt: new Date().toISOString(),
        claimedAt: member.claimedAt || new Date().toISOString(),
        status: memberStatusAfterClaim(member.status),
      });
    } catch (error) {
      if (/password_hash|password_set_at/i.test(error.message || "")) {
        sendJson(res, 500, {
          message: "Password storage is not set up yet. Run the latest Supabase schema SQL first.",
        });
        return;
      }
      throw error;
    }

    if (!storedMember) {
      sendJson(res, 404, { message: "Member record not found." });
      return;
    }
    sendJson(res, 200, { member: publicMember(storedMember) });
    return;
  }

  if (route === "GET /api/push/status") {
    const member = await requireMember(req);
    if (!member) {
      sendJson(res, 401, { message: "Not signed in" });
      return;
    }

    const tokens = await vipDb.listPushTokens({ memberId: member.id, enabledOnly: true });
    sendJson(res, 200, {
      enabled: tokens.length > 0,
      tokens: tokens.map(publicPushToken),
    });
    return;
  }

  if (route === "POST /api/push/register") {
    const member = await requireMember(req);
    if (!member) {
      sendJson(res, 401, { message: "Not signed in" });
      return;
    }

    const body = await readJsonBody(req);
    const tokenValue = String(body.token || body.value || "").trim();
    if (tokenValue.length < 10) {
      sendJson(res, 400, { message: "Push token was not available yet." });
      return;
    }

    const now = new Date().toISOString();
    const pushToken = {
      id: `push_${Date.now()}_${randomBytes(3).toString("hex")}`,
      memberId: member.id,
      token: tokenValue,
      platform: normalizePushPlatform(body.platform),
      provider: String(body.provider || "capacitor").trim().slice(0, 40) || "capacitor",
      device: String(body.device || "").trim().slice(0, 160),
      enabled: true,
      lastRegisteredAt: now,
      createdAt: now,
      updatedAt: now,
    };

    let storedToken;
    try {
      storedToken = await vipDb.upsertPushToken(pushToken);
    } catch (error) {
      if (/vip_push_tokens/i.test(error.message || "")) {
        sendJson(res, 500, {
          message: "Push notification storage is not set up yet. Run the latest Supabase schema SQL first.",
        });
        return;
      }
      throw error;
    }

    sendJson(res, 200, {
      enabled: true,
      token: publicPushToken(storedToken),
    });
    return;
  }

  if (route === "POST /api/push/unregister") {
    const member = await requireMember(req);
    if (!member) {
      sendJson(res, 401, { message: "Not signed in" });
      return;
    }

    const body = await readJsonBody(req);
    const tokenValue = String(body.token || "").trim();
    const deletedTokens = await vipDb.deletePushToken({
      memberId: member.id,
      token: tokenValue || undefined,
    });

    sendJson(res, 200, {
      enabled: false,
      deleted: deletedTokens.length,
    });
    return;
  }

  if (route === "POST /api/requests") {
    const member = await requireMember(req);
    if (!member) {
      sendJson(res, 401, { message: "Not signed in" });
      return;
    }

    const body = await readJsonBody(req);
    const type = String(body.type || "VIP request").trim() || "VIP request";
    const phone = String(body.phone || "").trim();
    const message = String(body.message || "").trim();
    if (!phone) {
      sendJson(res, 400, { message: "Add a phone number before sending." });
      return;
    }

    if (!message) {
      sendJson(res, 400, { message: "Add a short message before sending." });
      return;
    }

    const request = {
      id: `req_${Date.now()}_${randomBytes(3).toString("hex")}`,
      memberId: member.id,
      memberName: member.cardName || member.name,
      type,
      phone,
      message: type === "App feedback / bug report" ? appendFeedbackDetails(message, body.appInfo) : message,
      emailTo: conciergeEmail,
      status: "Open",
      createdAt: new Date().toISOString(),
    };

    const email = await sendConciergeEmail({ member, request });
    request.emailStatus = email.status;
    if (email.sentAt) request.emailSentAt = email.sentAt;
    if (email.error) request.emailError = email.error;

    await vipDb.createRequest(request);
    if (!mailReady(email)) {
      sendJson(res, 502, {
        message:
          "The VIP desk email could not be sent. Please call 833-MOE-WINS or email vip@justcallmoe.com.",
        request,
        email,
      });
      return;
    }

    sendJson(res, 201, { request, email });
    return;
  }

  if (route === "POST /api/admin/login") {
    const address = clientAddress(req);
    const retryAfter = reserveRateLimit(adminLoginLimits, [[`ip:${address}`, 10], ["all", 100]]);
    if (retryAfter) {
      res.setHeader("Retry-After", String(retryAfter));
      sendJson(res, 429, { message: "Too many admin sign-in attempts. Please wait 15 minutes before trying again." });
      return;
    }
    const body = await readJsonBody(req);
    if (!safeEqual(String(body.password || ""), adminPassword())) {
      sendJson(res, 401, { message: "Incorrect admin password." });
      return;
    }

    adminLoginLimits.delete(`ip:${address}`);
    for (const [key, session] of adminSessions) {
      if (session.expiresAt <= Date.now()) adminSessions.delete(key);
    }

    const sessionToken = token();
    adminSessions.set(sessionToken, {
      expiresAt: Date.now() + 1000 * 60 * 60 * 12,
    });
    setCookie(res, "vip_admin", sessionToken, {
      maxAge: 60 * 60 * 12,
      httpOnly: true,
      secure: productionMode,
    });
    sendJson(res, 200, { ok: true });
    return;
  }

  if (route === "POST /api/admin/logout") {
    adminSessions.delete(parseCookies(req).vip_admin);
    clearCookie(res, "vip_admin");
    sendJson(res, 200, { ok: true });
    return;
  }

  if (url.pathname.startsWith("/api/admin/")) {
    if (!requireAdmin(req)) {
      sendJson(res, 401, { message: "Admin login required." });
      return;
    }
    await handleAdminApi(req, res, url);
    return;
  }

  sendJson(res, 404, { message: "API route not found" });
}

async function handleAdminApi(req, res, url) {
  const route = `${req.method} ${url.pathname}`;

  if (route === "GET /api/admin/summary") {
    const db = await vipDb.readDb();
    sendJson(res, 200, { summary: buildSummary(db) });
    return;
  }

  if (route === "GET /api/admin/members") {
    const members = await vipDb.listMembers();
    sendJson(res, 200, { members: members.map(publicMember) });
    return;
  }

  if (route === "POST /api/admin/members") {
    const body = await readJsonBody(req);
    const members = await vipDb.listMembers();
    const member = await vipDb.createMember(normalizeMemberRecord(body, members.length));
    const db = await vipDb.readDb();
    sendJson(res, 201, {
      member: publicMember(member),
      summary: buildSummary(db),
    });
    return;
  }

  if (req.method === "PATCH" && url.pathname.startsWith("/api/admin/members/")) {
    const id = decodeURIComponent(url.pathname.replace("/api/admin/members/", ""));
    const body = await readJsonBody(req);
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      sendJson(res, 400, { message: "Enter valid member details." });
      return;
    }
    const patch = {};
    if ("firstName" in body || "lastName" in body) {
      const firstName = typeof body.firstName === "string" ? cleanMemberField(body.firstName) : "";
      const lastName = typeof body.lastName === "string" ? cleanMemberField(body.lastName) : "";
      if (!firstName || !lastName || firstName.length > 100 || lastName.length > 100) {
        sendJson(res, 400, { message: "Enter a first and last name, each 100 characters or fewer." });
        return;
      }
      const name = `${firstName} ${lastName}`;
      Object.assign(patch, { firstName, lastName, name, ...(body.updateCardName === true ? { cardName: name } : {}) });
    }
    if ("email" in body) {
      const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
      if (!validMemberEmail(email)) {
        sendJson(res, 400, { message: "Enter a valid email address." });
        return;
      }
      patch.email = email;
    }
    if (!Object.keys(patch).length) {
      sendJson(res, 400, { message: "Enter a member name or email to update." });
      return;
    }
    try {
      const result = await withMemberWrite(async () => {
        const current = await vipDb.getMemberById(id);
        if (!current) return { status: 404, message: "Member not found." };
        const emailChanged = "email" in patch && patch.email !== current.email.trim().toLowerCase();
        if (emailChanged) {
          if ((isReviewMember(current) && !patch.email.endsWith(".example")) || (!isReviewMember(current) && patch.email === reviewEmail)) {
            return { status: 400, message: isReviewMember(current)
              ? "Use an address ending in .example for the App Review sample account."
              : "That email is reserved for App Review. Choose a different email address." };
          }
          if ((await vipDb.listMembers()).some((other) => other.id !== id && other.email.trim().toLowerCase() === patch.email)) {
            return { status: 409, message: "That email is already connected to another VIP account." };
          }
        }
        const member = await vipDb.updateMember(id, patch);
        return member ? { member, emailChanged } : { status: 404, message: "Member not found." };
      });
      if (result.status) {
        sendJson(res, result.status, { message: result.message });
        return;
      }
      if (result.emailChanged) await removeMemberSessions(id);
      sendJson(res, 200, { member: publicMember(result.member) });
    } catch (error) {
      if (error.status !== 409) throw error;
      sendJson(res, 409, { message: "That email is already connected to another VIP account." });
    }
    return;
  }

  if (req.method === "DELETE" && url.pathname.startsWith("/api/admin/members/")) {
    const id = decodeURIComponent(url.pathname.replace("/api/admin/members/", ""));
    const result = await vipDb.deleteMember(id);
    if (!result) {
      sendJson(res, 404, { message: "Member not found." });
      return;
    }

    await removeMemberSessions(id);
    const db = await vipDb.readDb();
    sendJson(res, 200, {
      deletedMember: publicMember(result.deletedMember),
      deletedRequests: result.deletedRequests,
      members: db.members.map(publicMember),
      requests: db.requests,
      summary: buildSummary(db),
    });
    return;
  }

  if (route === "POST /api/admin/import") {
    const body = await readJsonBody(req);
    const records = Array.isArray(body.records) ? body.records : [];
    const defaultStatus = String(body.status || "Unclaimed");
    const existingMembers = await vipDb.listMembers();
    const knownMembers = [...existingMembers];
    const imported = [];
    const skipped = [];
    const membersToCreate = [];

    records.forEach((record) => {
      const hasEmail = String(record.email || "").trim();
      const phone = digitsOnly(String(record.phone || ""));
      const duplicate = knownMembers.find((member) => {
        return (
          (hasEmail && member.email.toLowerCase() === hasEmail.toLowerCase()) ||
          (phone && member.phone === phone)
        );
      });

      if (duplicate) {
        skipped.push({ ...record, reason: "Duplicate email or phone" });
        return;
      }

      const status = String(record.status || defaultStatus);
      const member = normalizeMemberRecord({ ...record, status }, knownMembers.length + imported.length);
      knownMembers.unshift(member);
      membersToCreate.push(member);
      imported.push(publicMember(member));
    });

    await vipDb.createMembers(membersToCreate);
    const db = await vipDb.readDb();
    sendJson(res, 200, {
      imported,
      skipped,
      members: db.members.map(publicMember),
      summary: buildSummary(db),
    });
    return;
  }

  if (route === "GET /api/admin/events") {
    sendJson(res, 200, { events: await vipDb.listEvents() });
    return;
  }

  if (route === "POST /api/admin/events/import") {
    const body = await readJsonBody(req);
    try {
      sendJson(res, 200, await importEvent(String(body.url || "")));
    } catch (error) {
      sendJson(res, error instanceof EventImportError ? error.status : 422, {
        message: error instanceof EventImportError ? error.message : "This event could not be imported. Enter the details manually.",
      });
    }
    return;
  }

  if (route === "POST /api/admin/events") {
    const body = await readJsonBody(req);
    let event;
    try {
      event = { ...normalizeEventDetails(body), id: `evt_${randomUUID()}` };
    } catch (error) {
      sendJson(res, 400, { message: error.message });
      return;
    }
    const storedEvent = await vipDb.createEvent(event);
    const db = await vipDb.readDb();
    sendJson(res, 201, {
      event: storedEvent,
      events: db.events,
      summary: buildSummary(db),
    });
    return;
  }

  if (req.method === "PATCH" && url.pathname.startsWith("/api/admin/events/")) {
    const id = decodeURIComponent(url.pathname.replace("/api/admin/events/", ""));
    const current = (await vipDb.listEvents()).find((item) => item.id === id);
    if (!current) {
      sendJson(res, 404, { message: "Event not found." });
      return;
    }
    let event;
    try {
      event = normalizeEventDetails({ ...current, ...await readJsonBody(req) });
    } catch (error) {
      sendJson(res, 400, { message: error.message });
      return;
    }
    const storedEvent = await vipDb.updateEvent(id, { ...event, id });
    const db = await vipDb.readDb();
    sendJson(res, 200, { event: storedEvent, events: db.events, summary: buildSummary(db) });
    return;
  }

  if (req.method === "DELETE" && url.pathname.startsWith("/api/admin/events/")) {
    const id = decodeURIComponent(url.pathname.replace("/api/admin/events/", ""));
    const deletedEvent = await vipDb.deleteEvent(id);
    if (!deletedEvent) {
      sendJson(res, 404, { message: "Event not found." });
      return;
    }

    const db = await vipDb.readDb();
    sendJson(res, 200, {
      deletedEvent,
      events: db.events,
      summary: buildSummary(db),
    });
    return;
  }

  if (route === "GET /api/admin/perks") {
    const perks = await vipDb.listPerks();
    sendJson(res, 200, { perks: perks.map(publicPerk) });
    return;
  }

  if (route === "POST /api/admin/perks") {
    const body = await readJsonBody(req);
    const perk = await vipDb.createPerk(normalizePerkRecord(body));
    const db = await vipDb.readDb();
    sendJson(res, 201, {
      perk: publicPerk(perk),
      perks: (db.perks || []).map(publicPerk),
      summary: buildSummary(db),
    });
    return;
  }

  if (route === "POST /api/admin/perks/reorder") {
    const body = await readJsonBody(req);
    try {
      const perks = await vipDb.reorderPerks(body.ids);
      sendJson(res, 200, { perks: perks.map(publicPerk) });
    } catch (error) {
      if (![400, 409, 503].includes(error.status)) throw error;
      sendJson(res, error.status, { message: error.message });
    }
    return;
  }

  if (req.method === "PATCH" && url.pathname.startsWith("/api/admin/perks/")) {
    const id = decodeURIComponent(url.pathname.replace("/api/admin/perks/", ""));
    const body = await readJsonBody(req);
    const perk = await vipDb.updatePerk(id, normalizePerkPatch(body));
    if (!perk) {
      sendJson(res, 404, { message: "Perk not found." });
      return;
    }

    const db = await vipDb.readDb();
    sendJson(res, 200, {
      perk: publicPerk(perk),
      perks: (db.perks || []).map(publicPerk),
      summary: buildSummary(db),
    });
    return;
  }

  if (req.method === "DELETE" && url.pathname.startsWith("/api/admin/perks/")) {
    const id = decodeURIComponent(url.pathname.replace("/api/admin/perks/", ""));
    const deletedPerk = await vipDb.deletePerk(id);
    if (!deletedPerk) {
      sendJson(res, 404, { message: "Perk not found." });
      return;
    }

    const db = await vipDb.readDb();
    sendJson(res, 200, {
      deletedPerk: publicPerk(deletedPerk),
      perks: (db.perks || []).map(publicPerk),
      summary: buildSummary(db),
    });
    return;
  }

  if (route === "GET /api/admin/requests") {
    sendJson(res, 200, { requests: await vipDb.listRequests() });
    return;
  }

  if (route === "GET /api/admin/push-tokens") {
    const tokens = await listAdminPushTokens();
    sendJson(res, 200, { tokens });
    return;
  }

  if (route === "GET /api/admin/push/status") {
    const tokens = await listAdminPushTokens();
    sendJson(res, 200, {
      apns: apnsSetupStatus(),
      tokens,
    });
    return;
  }

  if (req.method === "DELETE" && url.pathname.startsWith("/api/admin/push-tokens/")) {
    const id = decodeURIComponent(url.pathname.replace("/api/admin/push-tokens/", ""));
    if (!id) {
      sendJson(res, 400, { message: "Push device id is required." });
      return;
    }

    const deletedTokens = await vipDb.deletePushToken({ id });
    if (deletedTokens.length === 0) {
      sendJson(res, 404, { message: "Push device not found." });
      return;
    }

    const db = await vipDb.readDb();
    sendJson(res, 200, {
      deleted: deletedTokens.map(publicPushToken),
      apns: apnsSetupStatus(),
      tokens: await listAdminPushTokens(),
      summary: buildSummary(db),
    });
    return;
  }

  if (route === "POST /api/admin/push/send-test") {
    const body = await readJsonBody(req);
    const rawTokens = await vipDb.listPushTokens({ enabledOnly: true });
    const targetToken = selectPushTestToken(rawTokens, body.tokenId);

    if (!targetToken) {
      sendJson(res, 404, { message: "No enabled iPhone push token is available yet." });
      return;
    }

    const apnsStatus = apnsSetupStatus();
    if (!apnsStatus.configured) {
      sendJson(res, 400, {
        message: `APNs is missing: ${apnsStatus.missing.join(", ")}.`,
        apns: apnsStatus,
      });
      return;
    }

    const member = targetToken.memberId ? await vipDb.getMemberById(targetToken.memberId) : null;
    const title = normalizePushTitle(body.title);
    const message = normalizePushMessage(
      body.message || body.body,
      "This is a test notification from the VIP admin portal.",
    );
    const notification = createAnnouncement(title, message, body.actionView, targetToken.memberId);
    await vipDb.createNotification(notification);

    let result;
    try {
      result = await sendApnsNotification({
        token: targetToken.token,
        title,
        body: message,
        data: {
          view: "events",
          notificationId: notification.id,
          source: "admin-test",
        },
      });
    } catch (error) {
      sendJson(res, 502, {
        message: error.message || "APNs request failed.",
        apns: apnsStatus,
        token: publicAdminPushToken(targetToken, member),
      });
      return;
    }

    const publicToken = publicAdminPushToken(targetToken, member);
    if (!result.ok) {
      sendJson(res, 502, {
        message: apnsFailureMessage(result),
        apns: apnsStatus,
        token: publicToken,
        result,
      });
      return;
    }

    sendJson(res, 200, {
      message: `Test push sent to ${publicToken.memberName || publicToken.memberEmail || "the selected VIP device"}.`,
      apns: apnsStatus,
      token: publicToken,
      result,
      notificationId: notification.id,
    });
    return;
  }

  if (route === "POST /api/admin/push/broadcast") {
    const body = await readJsonBody(req);
    const title = normalizePushTitle(body.title);
    const message = normalizePushMessage(body.message || body.body, "You have a new VIP update from Just Call Moe.");
    const notification = createAnnouncement(title, message, body.actionView);
    await vipDb.createNotification(notification);
    const apnsStatus = apnsSetupStatus();
    if (!apnsStatus.configured) {
      sendJson(res, 200, {
        message: "Announcement saved to member inboxes. Push delivery is unavailable until APNs is configured.",
        notificationId: notification.id,
        summary: { requested: 0, sent: 0, failed: 0 },
        apns: apnsStatus,
      });
      return;
    }

    const targets = (await listAdminPushTokenRows()).filter(
      ({ pushToken }) => pushToken.enabled !== false && normalizePushPlatform(pushToken.platform) === "ios",
    );

    if (targets.length === 0) {
      sendJson(res, 200, {
        message: "Announcement saved to member inboxes. No iPhones have push enabled yet.",
        notificationId: notification.id,
        summary: { requested: 0, sent: 0, failed: 0 },
        apns: apnsStatus,
      });
      return;
    }

    const deliveries = [];
    const failures = [];

    for (const { pushToken, member } of targets) {
      const publicToken = publicAdminPushToken(pushToken, member);
      try {
        const result = await sendApnsNotification({
          token: pushToken.token,
          title,
          body: message,
          data: {
            view: "events",
            notificationId: notification.id,
            source: "admin-broadcast",
          },
        });

        if (result.ok) {
          deliveries.push({
            token: publicToken,
            apnsId: result.apnsId || "",
            status: result.status,
          });
        } else {
          failures.push({
            token: publicToken,
            status: result.status,
            reason: result.reason || "APNsRejected",
            message: apnsFailureMessage(result),
          });
        }
      } catch (error) {
        failures.push({
          token: publicToken,
          status: 0,
          reason: "RequestFailed",
          message: error.message || "APNs request failed.",
        });
      }
    }

    sendJson(res, 200, {
      message: `Announcement saved to member inboxes. Push: ${deliveries.length} sent, ${failures.length} failed.`,
      notificationId: notification.id,
      apns: apnsStatus,
      summary: {
        requested: targets.length,
        sent: deliveries.length,
        failed: failures.length,
      },
      failures: failures.slice(0, 20),
    });
    return;
  }

  if (req.method === "PATCH" && url.pathname.startsWith("/api/admin/requests/")) {
    const id = decodeURIComponent(url.pathname.replace("/api/admin/requests/", ""));
    const body = await readJsonBody(req);
    const request = await vipDb.updateRequestStatus(id, String(body.status || "Open"));
    if (!request) {
      sendJson(res, 404, { message: "Request not found." });
      return;
    }
    const db = await vipDb.readDb();
    sendJson(res, 200, { request, summary: buildSummary(db) });
    return;
  }

  sendJson(res, 404, { message: "Admin API route not found" });
}

async function serveStatic(req, res, url) {
  if (req.method !== "GET" && req.method !== "HEAD") {
    sendText(res, 405, "Method not allowed");
    return;
  }

  let pathname;
  try {
    pathname = url.pathname === "/" ? "/index.html" : decodeURIComponent(url.pathname);
  } catch {
    sendText(res, 400, "Invalid path");
    return;
  }
  const safeSegments = pathname.split("/").every((part) => !part.startsWith(".") && !part.includes("\\") && !part.includes("\0"));
  const asset = pathname.startsWith("/assets/") &&
    (publicAssetExtensions.has(extname(pathname).toLowerCase()) || pathname === "/assets/lucide.LICENSE");
  if (!safeSegments || (!publicEntryFiles.has(pathname) && !asset)) {
    sendText(res, 404, "Not found");
    return;
  }

  let filePath;
  try {
    const publicRoot = await realpath(rootDir);
    const requestedPath = normalize(join(publicRoot, pathname));
    filePath = await realpath(requestedPath);
    // Public-looking symlinks must not expose configuration, data, or source files.
    if (filePath !== requestedPath || relative(publicRoot, filePath).startsWith("..") || !(await stat(filePath)).isFile()) {
      sendText(res, 404, "Not found");
      return;
    }
  } catch (error) {
    if (!["ENOENT", "ENOTDIR", "EINVAL"].includes(error.code)) throw error;
    sendText(res, 404, "Not found");
    return;
  }

  res.writeHead(200, {
    "Content-Type": mimeTypes[extname(filePath)] || "application/octet-stream",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
  });

  if (req.method === "HEAD") {
    res.end();
    return;
  }

  createReadStream(filePath).on("error", () => res.destroy()).pipe(res);
}

async function listAdminPushTokens() {
  return (await listAdminPushTokenRows()).map(({ pushToken, member }) => publicAdminPushToken(pushToken, member));
}

async function listAdminPushTokenRows() {
  const [tokens, members] = await Promise.all([
    vipDb.listPushTokens({ enabledOnly: true }),
    vipDb.listMembers(),
  ]);
  const membersById = new Map(members.map((member) => [member.id, member]));

  return tokens
    .slice()
    .sort((left, right) => {
      const leftDate = new Date(left.lastRegisteredAt || left.updatedAt || left.createdAt || 0).getTime();
      const rightDate = new Date(right.lastRegisteredAt || right.updatedAt || right.createdAt || 0).getTime();
      return rightDate - leftDate;
    })
    .map((pushToken) => ({
      pushToken,
      member: membersById.get(pushToken.memberId),
    }));
}

function selectPushTestToken(tokens, tokenId) {
  const iosTokens = (tokens || [])
    .filter((pushToken) => pushToken.enabled !== false && normalizePushPlatform(pushToken.platform) === "ios")
    .sort((left, right) => {
      const leftDate = new Date(left.lastRegisteredAt || left.updatedAt || left.createdAt || 0).getTime();
      const rightDate = new Date(right.lastRegisteredAt || right.updatedAt || right.createdAt || 0).getTime();
      return rightDate - leftDate;
    });

  if (tokenId) {
    return iosTokens.find((pushToken) => pushToken.id === tokenId) || null;
  }

  return iosTokens[0] || null;
}

function createAnnouncement(title, body, actionView, memberId = null) {
  return {
    id: `notice_${randomUUID()}`, title, body, memberId,
    actionView: ["none", "events", "perks", "card", "concierge"].includes(actionView) ? actionView : "none",
    createdAt: new Date().toISOString(),
  };
}

function normalizeEventDetails(body) {
  const startsAt = body.startsAt ? new Date(body.startsAt) : null;
  const endsAt = body.endsAt ? new Date(body.endsAt) : null;
  if ((startsAt && !Number.isFinite(+startsAt)) ||
      (endsAt && (!startsAt || !Number.isFinite(+endsAt) || endsAt <= startsAt))) {
    throw new Error("Enter a valid start time. End is optional, but must be after the start when provided.");
  }
  const timeZone = String(body.timeZone || "America/New_York");
  try {
    new Intl.DateTimeFormat("en-US", { timeZone });
  } catch {
    throw new Error("Choose a valid event time zone.");
  }
  const image = normalizeOptionalUrl(body.image);
  if (body.image && (!image || !/^https?:\/\//i.test(image))) {
    throw new Error("The event photo must be an http or https image URL.");
  }
  return {
    title: String(body.title || body.eventName || "VIP Event").trim().slice(0, 150),
    copy: String(body.copy || body.eventCopy || "").trim().slice(0, 5000),
    city: String(body.city || body.location || body.eventLocation || "").trim().slice(0, 160),
    dateLabel: startsAt ? new Intl.DateTimeFormat("en-US", { timeZone, month: "short", day: "numeric", year: "numeric" }).format(startsAt) : String(body.dateLabel || body.eventDate || "Date TBD").slice(0, 100),
    timeLabel: startsAt ? new Intl.DateTimeFormat("en-US", { timeZone, hour: "numeric", minute: "2-digit", timeZoneName: "short" }).format(startsAt) : String(body.timeLabel || "").slice(0, 100),
    location: String(body.location || body.eventLocation || "").trim().slice(0, 200),
    address: String(body.address || "").trim().slice(0, 300),
    source: String(body.source || "").trim(),
    eventbriteUrl: normalizeOptionalUrl(body.eventbriteUrl || body.eventUrl),
    image, visible: body.visible !== false,
    startsAt: startsAt?.toISOString() || null, endsAt: endsAt?.toISOString() || null, timeZone,
  };
}

function normalizePushTitle(value, fallback = "Just Call Moe VIP") {
  return String(value || fallback).trim().slice(0, 80) || fallback;
}

function normalizePushMessage(value, fallback) {
  return String(value || fallback).trim().slice(0, 180) || fallback;
}

function apnsSetupStatus() {
  const environment = apnsEnvironment();
  const keyId = String(process.env.APNS_KEY_ID || "").trim();
  const teamId = String(process.env.APNS_TEAM_ID || "").trim();
  const bundleId = apnsBundleId();
  const privateKeyPath = String(process.env.APNS_PRIVATE_KEY_PATH || "").trim();
  const hasPrivateKeyValue = Boolean(String(process.env.APNS_PRIVATE_KEY || "").trim());
  const missing = [];

  if (!teamId) missing.push("APNS_TEAM_ID");
  if (!keyId) missing.push("APNS_KEY_ID");
  if (!bundleId) missing.push("APNS_BUNDLE_ID");
  if (!privateKeyPath && !hasPrivateKeyValue) {
    missing.push("APNS_PRIVATE_KEY_PATH or APNS_PRIVATE_KEY");
  } else if (privateKeyPath && !existsSync(privateKeyPath)) {
    missing.push(`APNS_PRIVATE_KEY_PATH file (${privateKeyPath})`);
  }

  return {
    configured: missing.length === 0,
    environment,
    host: apnsHost(environment).replace(/^https:\/\//, ""),
    bundleId,
    keyId: maskSecret(keyId),
    teamId: maskSecret(teamId),
    privateKeySource: privateKeyPath ? "secret file" : hasPrivateKeyValue ? "environment variable" : "missing",
    missing,
  };
}

function getApnsConfig() {
  const status = apnsSetupStatus();
  if (!status.configured) {
    throw new Error(`APNs is missing: ${status.missing.join(", ")}.`);
  }

  return {
    environment: status.environment,
    host: apnsHost(status.environment),
    keyId: String(process.env.APNS_KEY_ID || "").trim(),
    teamId: String(process.env.APNS_TEAM_ID || "").trim(),
    bundleId: apnsBundleId(),
    privateKey: readApnsPrivateKey(),
  };
}

function apnsEnvironment() {
  const environment = String(process.env.APNS_ENV || "sandbox").trim().toLowerCase();
  return environment === "production" || environment === "prod" ? "production" : "sandbox";
}

function apnsHost(environment) {
  return environment === "production" ? "https://api.push.apple.com" : "https://api.sandbox.push.apple.com";
}

function apnsBundleId() {
  return String(process.env.APNS_BUNDLE_ID || "com.justcallmoe.vipapp").trim();
}

function readApnsPrivateKey() {
  const privateKeyPath = String(process.env.APNS_PRIVATE_KEY_PATH || "").trim();
  if (privateKeyPath) {
    return normalizeApnsPrivateKey(readFileSync(privateKeyPath, "utf8"));
  }

  return normalizeApnsPrivateKey(process.env.APNS_PRIVATE_KEY || "");
}

function normalizeApnsPrivateKey(value) {
  return String(value || "")
    .trim()
    .replace(/^["']|["']$/g, "")
    .replace(/\\n/g, "\n");
}

function apnsProviderToken(config) {
  const now = Math.floor(Date.now() / 1000);
  const cacheKey = [config.teamId, config.keyId, config.privateKey].join(":");
  if (apnsJwtCache.cacheKey === cacheKey && apnsJwtCache.token && now - apnsJwtCache.createdAt < 20 * 60) {
    return apnsJwtCache.token;
  }

  const header = base64Url(JSON.stringify({ alg: "ES256", kid: config.keyId }));
  const claims = base64Url(JSON.stringify({ iss: config.teamId, iat: now }));
  const signingInput = `${header}.${claims}`;
  const signer = createSign("SHA256");
  signer.update(signingInput);
  signer.end();
  const signature = signer.sign({ key: config.privateKey, dsaEncoding: "ieee-p1363" });
  const token = `${signingInput}.${base64Url(signature)}`;

  apnsJwtCache.cacheKey = cacheKey;
  apnsJwtCache.token = token;
  apnsJwtCache.createdAt = now;

  return token;
}

function base64Url(value) {
  return Buffer.from(value)
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/g, "");
}

async function sendApnsNotification({ token, title, body, data = {} }) {
  const config = getApnsConfig();
  const authorization = `bearer ${apnsProviderToken(config)}`;
  const payload = JSON.stringify({
    aps: {
      alert: { title, body },
      sound: "default",
    },
    ...data,
  });
  const client = http2.connect(config.host);

  return new Promise((resolve, reject) => {
    let settled = false;
    let responseBody = "";
    let statusCode = 0;
    let apnsId = "";
    const timeout = setTimeout(() => {
      fail(new Error("APNs request timed out."));
      client.destroy();
    }, 15000);

    const finish = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      client.close();
      resolve(result);
    };

    const fail = (error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      client.destroy();
      reject(error);
    };

    client.on("error", fail);

    const request = client.request({
      ":method": "POST",
      ":path": `/3/device/${token}`,
      authorization,
      "apns-topic": config.bundleId,
      "apns-push-type": "alert",
      "apns-priority": "10",
      "apns-expiration": "0",
      "apns-request-id": randomUUID(),
      "content-type": "application/json",
    });

    request.setEncoding("utf8");
    request.on("response", (headers) => {
      statusCode = Number(headers[":status"] || 0);
      apnsId = String(headers["apns-id"] || "");
    });
    request.on("data", (chunk) => {
      responseBody += chunk;
    });
    request.on("error", fail);
    request.on("end", () => {
      const details = parseApnsResponseBody(responseBody);
      finish({
        ok: statusCode >= 200 && statusCode < 300,
        status: statusCode,
        apnsId,
        reason: details.reason || "",
        details,
      });
    });
    request.end(payload);
  });
}

function parseApnsResponseBody(rawBody) {
  if (!rawBody) return {};

  try {
    return JSON.parse(rawBody);
  } catch (error) {
    return { raw: rawBody };
  }
}

function apnsFailureMessage(result) {
  if (result.reason === "TopicDisallowed") {
    return "APNs rejected this app topic. Confirm APNS_BUNDLE_ID exactly matches the iOS bundle ID, Push Notifications is enabled for that App ID in Apple Developer, and the APNs key belongs to the same Apple team.";
  }

  if (result.reason === "DeviceTokenNotForTopic") {
    return "APNs says this device token belongs to a different app topic. Reinstall the latest app build, enable push again, and confirm APNS_BUNDLE_ID matches the iOS bundle ID.";
  }

  if (result.reason === "BadTopic") {
    return "APNs rejected the topic header. APNS_BUNDLE_ID should be the plain app bundle ID, such as com.justcallmoe.vipapp.";
  }

  if (result.reason === "InvalidProviderToken") {
    return "APNs rejected the provider token. Recheck APNS_TEAM_ID, APNS_KEY_ID, and the .p8 private key contents; the Key ID must match the downloaded AuthKey file and belong to the same Apple team.";
  }

  if (result.reason === "ExpiredProviderToken") {
    return "APNs says the provider token is expired. Redeploy Render so the server restarts and generates a fresh APNs token.";
  }

  if (result.reason === "BadEnvironmentKeyIdInToken") {
    return "APNs says the key ID does not match this APNs environment. Confirm APNS_ENV and the APNs key in Apple Developer.";
  }

  if (result.reason === "BadDeviceToken") {
    return "APNs rejected that device token. Make sure APNS_ENV matches this build: sandbox for Xcode, production for TestFlight/App Store.";
  }

  if (result.reason) {
    return `APNs rejected the test notification: ${result.reason}.`;
  }

  return `APNs rejected the test notification with status ${result.status || "unknown"}.`;
}

function appendFeedbackDetails(message, appInfo) {
  const info = appInfo && typeof appInfo === "object" ? appInfo : {};
  const detail = (value) => typeof value === "string" || typeof value === "number"
    ? String(value).replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, 80) || "Not available"
    : "Not available";
  return [message, "", "App details", `Version: ${detail(info.version)}`, `Build: ${detail(info.build)}`,
    `Platform: ${detail(info.platform)}`, `OS version: ${detail(info.osVersion)}`].join("\n");
}

async function sendConciergeEmail({ member, request }) {
  if (isReviewMember(member)) return { status: "review" };
  const memberEmail = member.email || "";
  const memberPhone = member.phone || "";
  const callbackPhone = request.phone || "";
  const subject = `Just Call Moe VIP Request - ${request.type}`;
  const content = [
    `VIP Member: ${request.memberName}`,
    `Member ID: ${member.memberId || "Unknown"}`,
    `Email: ${memberEmail || "Not provided"}`,
    `Callback Phone: ${callbackPhone || "Not provided"}`,
    `Member Record Phone: ${memberPhone || "Not provided"}`,
    `Request Type: ${request.type}`,
    `Submitted: ${request.createdAt}`,
    "",
    "Message:",
    request.message,
  ].join("\n");

  const payload = {
    personalizations: [
      {
        to: [{ email: conciergeEmail }],
        subject,
      },
    ],
    from: {
      email: process.env.VIP_FROM_EMAIL,
      name: process.env.VIP_FROM_NAME || "Just Call Moe VIP Portal",
    },
    content: [
      {
        type: "text/plain",
        value: content,
      },
    ],
  };

  if (memberEmail.includes("@")) {
    payload.reply_to = {
      email: memberEmail,
      name: request.memberName,
    };
  }

  return sendEmail(payload);
}

async function sendVerificationEmail({ member, code, purpose = "signin", proposedEmail = "" }) {
  if (isReviewMember(member)) return { status: "review" };
  const memberEmail = member.email || "";

  if (!memberEmail.includes("@")) {
    return {
      status: "failed",
      error: "VIP member record does not have a valid email address.",
    };
  }

  const content = [
    `Hi ${member.firstName || member.name || "there"},`,
    "",
    purpose === "account-deletion" ? "Use this code only if you want to permanently delete your Moe VIP account and its associated app data:"
      : purpose === "email-change-current" ? `Use this code to approve changing your Moe VIP email address to ${proposedEmail}:`
      : purpose === "email-change" ? "Use this code to confirm the new email address for your Moe VIP account:"
        : "Use this code to finish signing in to your Just Call Moe VIP portal:",
    "",
    code,
    "",
    "This code expires in 15 minutes.",
    "",
    "If you did not request this code, you can ignore this email.",
    "",
    "Just Call Moe VIP Team",
  ].join("\n");

  return sendEmail({
    personalizations: [
      {
        to: [{ email: memberEmail, name: member.name }],
        subject: purpose === "account-deletion" ? "Confirm deletion of your Moe VIP account"
          : purpose === "email-change-current" ? "Approve your Moe VIP email change"
          : purpose === "email-change" ? "Confirm your new Moe VIP email" : "Your Just Call Moe VIP sign-in code",
      },
    ],
    from: {
      email: process.env.VIP_FROM_EMAIL,
      name: process.env.VIP_FROM_NAME || "Just Call Moe VIP Portal",
    },
    content: [
      {
        type: "text/plain",
        value: content,
      },
    ],
  });
}

async function sendEmailChangeNotice(member, newEmail) {
  if (isReviewMember(member)) return;
  const result = await sendEmail({
    personalizations: [{ to: [{ email: member.email, name: member.name }], subject: "Your Moe VIP email address was changed" }],
    content: [{ type: "text/plain", value: `Your Moe VIP account email was changed to ${newEmail}.\n\nIf you did not make this change, contact vip@justcallmoe.com immediately.\n\nJust Call Moe VIP Team` }],
  });
  if (result.status !== "sent" && !showDevCodes()) console.warn("Email-change notice could not be sent.");
}

async function sendEmail(payload) {
  const apiKey = process.env.SENDGRID_API_KEY;
  const fromEmail = process.env.VIP_FROM_EMAIL;

  if (!apiKey || !fromEmail) {
    return {
      status: "not_configured",
      error: "Set SENDGRID_API_KEY and VIP_FROM_EMAIL to send email automatically.",
    };
  }

  payload.from = {
    email: payload.from?.email || fromEmail,
    name: payload.from?.name || process.env.VIP_FROM_NAME || "Just Call Moe VIP Portal",
  };

  try {
    const response = await fetch("https://api.sendgrid.com/v3/mail/send", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(payload),
    });

    if (response.status === 202) {
      return {
        status: "sent",
        sentAt: new Date().toISOString(),
      };
    }

    const errorText = await response.text();
    return {
      status: "failed",
      error: errorText || `SendGrid returned ${response.status}.`,
    };
  } catch (error) {
    return {
      status: "failed",
      error: error.message || "Email send failed.",
    };
  }
}

function loadLocalEnv() {
  const envPath = join(rootDir, ".env");
  if (!existsSync(envPath)) return;

  readFileSync(envPath, "utf8")
    .split(/\r?\n/)
    .forEach((line) => {
      const cleanLine = line.trim();
      if (!cleanLine || cleanLine.startsWith("#")) return;
      const equalsIndex = cleanLine.indexOf("=");
      if (equalsIndex === -1) return;
      const key = cleanLine.slice(0, equalsIndex).trim();
      const value = cleanLine.slice(equalsIndex + 1).trim();
      if (!process.env[key]) process.env[key] = value;
    });
}

function buildSummary(db) {
  return {
    activeMembers: db.members.filter((member) => !isPausedStatus(member.status)).length,
    openRequests: db.requests.filter((request) => request.status !== "Closed").length,
    eventLinks: db.events.filter((event) => event.visible !== false).length,
    pushDevices: (db.pushTokens || []).filter((pushToken) => pushToken.enabled !== false).length,
  };
}

function normalizeMemberRecord(record, index = 0) {
  const firstName = String(recordValue(record, [
    "firstName",
    "first_name",
    "first name",
    "firstname",
    "first",
    "given_name",
    "client_first_name",
    "contact_first_name",
  ])).trim();
  const lastName = String(recordValue(record, [
    "lastName",
    "last_name",
    "last name",
    "lastname",
    "last",
    "surname",
    "family_name",
    "client_last_name",
    "contact_last_name",
  ])).trim();
  const name = displayNameFromParts({
    firstName,
    lastName,
    name: recordValue(record, ["name", "fullName", "full_name", "full name", "fullname", "client_name"]),
  });
  const email = String(recordValue(record, ["email", "email_address", "emailaddress", "e_mail"])).trim().toLowerCase();
  const phone = digitsOnly(String(recordValue(record, ["phone", "phone_number", "phonenumber", "mobile", "mobile_phone"])));
  const joined = String(recordValue(record, ["joined", "join_year", "year_joined"]) || new Date().getFullYear());

  return {
    id: `mem_${Date.now()}_${index}_${randomBytes(3).toString("hex")}`,
    firstName: firstName || firstNameFromName(name),
    lastName: lastName || lastNameFromName(name),
    name,
    cardName: String(recordValue(record, ["cardName", "card_name", "card name"]) || name).trim(),
    email,
    phone,
    addressLine1: String(recordValue(record, ["addressLine1", "address_line1", "street_address", "street", "address"]) || "").trim(),
    addressLine2: String(recordValue(record, ["addressLine2", "address_line2", "address2", "apartment", "unit"]) || "").trim(),
    city: String(recordValue(record, ["city", "location", "market"]) || "Orlando").trim(),
    state: String(recordValue(record, ["state", "province", "state_province"]) || "").trim(),
    postalCode: String(recordValue(record, ["postalCode", "postal_code", "zip", "zip_code", "zipcode"]) || "").trim(),
    country: String(recordValue(record, ["country"]) || "").trim(),
    memberId: recordValue(record, ["memberId", "member_id", "member id", "vip_id", "vip id"]) || nextMemberId(index),
    joined,
    status: String(recordValue(record, ["status", "vip_status", "vip status"]) || "Unclaimed"),
    claimedAt: null,
    preferences: {
      smsAlerts: true,
      emailUpdates: true,
      walletUpdates: true,
    },
  };
}

function recordValue(record, aliases) {
  const normalizedEntries = Object.entries(record || {}).reduce((values, [key, value]) => {
    values[normalizeRecordKey(key)] = value;
    return values;
  }, {});

  for (const alias of aliases) {
    const value = normalizedEntries[normalizeRecordKey(alias)];
    if (value) return value;
  }

  return "";
}

function normalizeRecordKey(key) {
  return String(key || "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
}

function nextMemberId(index) {
  return `JCM-VIP-${String(251 + Number(index || 0)).padStart(4, "0")}`;
}

function normalizePerkRecord(record) {
  const patch = normalizePerkPatch(record);
  return {
    id: `perk_${Date.now()}_${randomBytes(3).toString("hex")}`,
    title: patch.title || "VIP Perk",
    description: patch.description || "",
    note: patch.note || "",
    icon: patch.icon || "star",
    accent: patch.accent || "red",
    buttonLabel: patch.buttonLabel || "View",
    actionUrl: patch.actionUrl || "",
    actionMessage: patch.actionMessage || "",
    visible: record.visible !== false,
  };
}

function normalizePerkPatch(record) {
  const patch = {};
  if ("title" in record) {
    patch.title = String(record.title || "VIP Perk").trim().slice(0, 80) || "VIP Perk";
  }
  if ("description" in record) {
    patch.description = String(record.description || "").trim().slice(0, 220);
  }
  if ("note" in record) {
    patch.note = String(record.note || "").trim().slice(0, 90);
  }
  if ("icon" in record) {
    patch.icon = normalizePerkIcon(record.icon);
  }
  if ("accent" in record) {
    patch.accent = normalizePerkAccent(record.accent);
  }
  if ("buttonLabel" in record) {
    patch.buttonLabel = String(record.buttonLabel || "View").trim().slice(0, 24) || "View";
  }
  if ("actionUrl" in record) {
    patch.actionUrl = normalizeOptionalUrl(record.actionUrl);
  }
  if ("actionMessage" in record) {
    patch.actionMessage = String(record.actionMessage || "").trim().slice(0, 120);
  }
  if ("visible" in record) {
    patch.visible = record.visible !== false;
  }

  return patch;
}

function normalizePerkIcon(icon) {
  const allowedIcons = new Set([
    "badge-percent",
    "bell",
    "calendar-days",
    "crown",
    "gift",
    "heart-handshake",
    "megaphone",
    "sparkles",
    "star",
    "ticket",
    "users",
  ]);
  const cleanIcon = String(icon || "").trim().toLowerCase();
  return allowedIcons.has(cleanIcon) ? cleanIcon : "star";
}

function normalizePerkAccent(accent) {
  const cleanAccent = String(accent || "").trim().toLowerCase();
  return ["red", "blue", "green", "yellow"].includes(cleanAccent) ? cleanAccent : "red";
}

function normalizeOptionalUrl(value) {
  const rawUrl = String(value || "").trim();
  if (!rawUrl) return "";
  const hasProtocol = /^[a-z][a-z\d+\-.]*:/i.test(rawUrl);
  const candidate = hasProtocol ? rawUrl : `https://${rawUrl}`;

  try {
    const url = new URL(candidate);
    return ["http:", "https:", "mailto:", "tel:"].includes(url.protocol) ? url.href : "";
  } catch (error) {
    return "";
  }
}

function publicMember(member) {
  const name = displayNameFromParts(member);
  const status = displayMemberStatus(member);
  return {
    id: member.id,
    firstName: member.firstName || firstNameFromName(name),
    lastName: member.lastName || lastNameFromName(name),
    name,
    cardName: member.cardName || name,
    email: member.email,
    phone: member.phone,
    addressLine1: member.addressLine1 || "",
    addressLine2: member.addressLine2 || "",
    city: member.city,
    state: member.state || "",
    postalCode: member.postalCode || "",
    country: member.country || "",
    memberId: member.memberId,
    joined: member.joined,
    status,
    claimedAt: member.claimedAt,
    hasPassword: Boolean(member.passwordHash),
    passwordSetAt: member.passwordSetAt || null,
    preferences: member.preferences || {},
    isReviewAccount: isReviewMember(member),
  };
}

function publicPerk(perk) {
  return {
    id: perk.id,
    title: perk.title || "VIP Perk",
    description: perk.description || "",
    note: perk.note || "",
    icon: normalizePerkIcon(perk.icon),
    accent: normalizePerkAccent(perk.accent),
    buttonLabel: perk.buttonLabel || "View",
    actionUrl: perk.actionUrl || "",
    actionMessage: perk.actionMessage || "",
    visible: perk.visible !== false,
  };
}

function publicPushToken(pushToken) {
  const tokenValue = String(pushToken.token || "");
  return {
    id: pushToken.id,
    memberId: pushToken.memberId,
    tokenPreview:
      tokenValue.length > 12 ? `${tokenValue.slice(0, 6)}...${tokenValue.slice(-6)}` : "registered",
    platform: pushToken.platform,
    provider: pushToken.provider,
    device: pushToken.device,
    enabled: pushToken.enabled !== false,
    lastRegisteredAt: pushToken.lastRegisteredAt,
    createdAt: pushToken.createdAt,
  };
}

function publicAdminPushToken(pushToken, member) {
  return {
    ...publicPushToken(pushToken),
    memberName: member ? displayNameFromParts(member) : "",
    memberEmail: member?.email || "",
    memberCity: member?.city || "",
  };
}

function maskSecret(value) {
  const cleanValue = String(value || "").trim();
  if (!cleanValue) return "";
  if (cleanValue.length <= 4) return "set";
  return `${cleanValue.slice(0, 3)}...${cleanValue.slice(-2)}`;
}

function normalizePushPlatform(platform) {
  const cleanPlatform = String(platform || "").trim().toLowerCase();
  if (cleanPlatform === "ios" || cleanPlatform === "android" || cleanPlatform === "web") {
    return cleanPlatform;
  }
  return "ios";
}

function cleanMemberField(value) {
  return typeof value === "string" ? value.trim().replace(/\s+/g, " ") : "";
}

function validMemberEmail(email) {
  return email.length <= 254 && /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(email);
}

function normalizeMemberPhone(value = "") {
  if (typeof value !== "string") return null;
  const raw = value.trim();
  const phone = digitsOnly(raw);
  return raw && (!/^[+()\d\s.-]+$/.test(raw) || phone.length < 7 || phone.length > 15) ? null : phone;
}

function normalizeMailingAddress(body) {
  if (mailingFieldNames.some((key) => body[key] !== undefined && typeof body[key] !== "string")) return null;
  const field = (key) => cleanMemberField(body[key]);
  const addressLine1 = field("addressLine1");
  const addressLine2 = field("addressLine2");
  const city = field("city");
  const isUnitedStates = /^(us|usa|united states(?: of america)?)$/i.test(field("country"));
  const country = isUnitedStates ? "United States" : field("country");
  const rawState = field("state");
  const state = isUnitedStates && rawState.length === 2 ? rawState.toUpperCase() : rawState;
  let postalCode = field("postalCode").toUpperCase();
  if (isUnitedStates && /^\d{9}$/.test(postalCode)) postalCode = `${postalCode.slice(0, 5)}-${postalCode.slice(5)}`;
  if (addressLine1.length > 200 || addressLine2.length > 200 ||
      city.length > 100 || state.length > 100 || country.length > 100 ||
      postalCode.length > 20 || (isUnitedStates && postalCode && !/^\d{5}(?:-\d{4})?$/.test(postalCode))) return null;
  return { addressLine1, addressLine2, city, state, postalCode, country };
}

function normalizeSignup(body) {
  if (!body || typeof body !== "object" || Array.isArray(body) ||
      ["firstName", "lastName", "email"].some((key) => typeof body[key] !== "string")) return null;
  const firstName = cleanMemberField(body.firstName);
  const lastName = cleanMemberField(body.lastName);
  const email = cleanMemberField(body.email).toLowerCase();
  const phone = normalizeMemberPhone(body.phone);
  const address = normalizeMailingAddress(body);
  if (!firstName || !lastName || firstName.length > 100 || lastName.length > 100 || !validMemberEmail(email) || phone === null || !address) return null;
  return { firstName, lastName, email, phone, ...address };
}

function normalizeProfilePatch(member, body) {
  const invalid = (error) => ({ error });
  if (!body || typeof body !== "object" || Array.isArray(body)) return invalid("Enter valid profile details.");
  const editable = ["firstName", "lastName", "phone", "cardName", "email", ...mailingFieldNames];
  if (editable.some((key) => body[key] !== undefined && typeof body[key] !== "string")) return invalid("Enter valid text for your profile details.");
  if ("email" in body && cleanMemberField(body.email).toLowerCase() !== member.email.trim().toLowerCase()) {
    return invalid("Use Email address in Settings to verify a new email before changing it.");
  }
  const patch = {};
  const previousName = displayNameFromParts(member);
  let name = previousName;
  if ("firstName" in body || "lastName" in body) {
    const firstName = cleanMemberField(body.firstName ?? member.firstName ?? firstNameFromName(previousName));
    const lastName = cleanMemberField(body.lastName ?? member.lastName ?? lastNameFromName(previousName));
    if (!firstName || !lastName || firstName.length > 100 || lastName.length > 100) return invalid("Enter a first and last name, each 100 characters or fewer.");
    name = `${firstName} ${lastName}`;
    Object.assign(patch, { firstName, lastName, name });
  }
  if ("phone" in body) {
    const phone = normalizeMemberPhone(body.phone);
    if (phone === null) return invalid("Use a phone number with 7 to 15 digits, or leave it blank.");
    patch.phone = phone;
  }
  const followsName = !member.cardName || member.cardName === previousName || member.cardName === member.name;
  if ("cardName" in body) {
    const cardName = cleanMemberField(body.cardName) || name;
    if (cardName.length > 201 && cardName !== member.cardName) return invalid("Use 201 characters or fewer for the card name.");
    patch.cardName = followsName && name !== previousName && cardName === previousName ? name : cardName;
  } else if (followsName && name !== previousName) patch.cardName = name;
  const addressChanged = mailingFieldNames.some((key) => key in body && cleanMemberField(body[key]) !== cleanMemberField(member[key]));
  if (addressChanged) {
    const address = normalizeMailingAddress(Object.fromEntries(mailingFieldNames.map((key) => [key, body[key] ?? member[key] ?? ""])));
    if (!address) return invalid("Check the optional mailing address fields and ZIP/postal code, or leave them blank.");
    Object.assign(patch, address);
  }
  if ("preferences" in body) {
    if (!body.preferences || typeof body.preferences !== "object" || Array.isArray(body.preferences)) return invalid("Enter valid preferences.");
    const preferences = { ...member.preferences };
    for (const key of ["smsAlerts", "emailUpdates", "walletUpdates"]) {
      if (!(key in body.preferences)) continue;
      if (typeof body.preferences[key] !== "boolean") return invalid("Enter valid preferences.");
      preferences[key] = body.preferences[key];
    }
    patch.preferences = preferences;
  }
  return patch;
}

function signupConflicts(members, signup) {
  return members.some((member) => String(member.email || "").trim().toLowerCase() === signup.email ||
    (signup.phone && digitsOnly(member.phone) === signup.phone));
}

function removeExpiredClaims() {
  for (const [key, claim] of pendingClaims) {
    if (claim.expiresAt < Date.now() && !claim.verifying) pendingClaims.delete(key);
  }
}

function reserveSignupEmail(email) {
  return reserveRateLimit(signupSendLimits, [[email, 3], ["all", 100]]);
}

function reserveRateLimit(store, limits) {
  const now = Date.now();
  for (const [key, limit] of store) {
    if (limit.expiresAt <= now) store.delete(key);
  }
  for (const [key, maximum] of limits) {
    const limit = store.get(key);
    if (limit?.count >= maximum) return Math.ceil((limit.expiresAt - now) / 1000);
  }
  if (store.size + limits.filter(([key]) => !store.has(key)).length > 10000) {
    return Math.max(1, Math.ceil((Math.min(...[...store.values()].map((limit) => limit.expiresAt)) - now) / 1000));
  }
  for (const [key] of limits) {
    const limit = store.get(key) || { count: 0, expiresAt: now + claimDurationMs };
    limit.count += 1;
    store.set(key, limit);
  }
  return 0;
}

async function withMemberWrite(write) {
  // Keep local account/session writes in order; Supabase also enforces unique contacts.
  const previous = memberWriteQueue;
  let release;
  memberWriteQueue = new Promise((resolve) => { release = resolve; });
  await previous;
  try {
    return await write();
  } finally {
    release();
  }
}

async function registerVerifiedMember(signup) {
  return withMemberWrite(async () => {
    const members = await vipDb.listMembers();
    if (signupConflicts(members, signup)) return null;
    try {
      return await vipDb.createMember({
        ...normalizeMemberRecord({ ...signup, status: "Active" }, members.length),
        city: signup.city,
        claimedAt: new Date().toISOString(),
        preferences: { smsAlerts: false, emailUpdates: false, walletUpdates: false },
      });
    } catch (error) {
      if (error.status === 409) return null;
      throw error;
    }
  });
}

function findMemberByEmail(members, email) {
  const cleanEmail = String(email || "").trim().toLowerCase();
  if (!cleanEmail) return null;
  return members.find((member) => String(member.email || "").toLowerCase() === cleanEmail) || null;
}

function findMemberForClaim(members, identity, lastName) {
  const cleanIdentity = String(identity || "").trim().toLowerCase();
  const cleanPhone = digitsOnly(identity);
  const cleanLastName = String(lastName || "").trim().toLowerCase();

  return members.find((member) => {
    if (isPausedStatus(member.status) || isReviewMember(member)) return false;

    const memberLastName = String(member.lastName || lastNameFromName(member.name)).toLowerCase();
    const emailMatches = member.email.toLowerCase() === cleanIdentity;
    const phoneMatches =
      cleanPhone.length >= 4 && (member.phone === cleanPhone || member.phone.endsWith(cleanPhone));

    return memberLastName === cleanLastName && (emailMatches || phoneMatches);
  });
}

function displayMemberStatus(member) {
  const status = String(member.status || "Unclaimed").trim() || "Unclaimed";
  const isClaimed = Boolean(member.claimedAt || member.passwordSetAt || member.passwordHash);
  return isClaimed && isUnclaimedStatus(status) ? "Active" : status;
}

function memberStatusAfterClaim(status) {
  const cleanStatus = String(status || "").trim();
  return !cleanStatus || isUnclaimedStatus(cleanStatus) ? "Active" : cleanStatus;
}

function isUnclaimedStatus(status) {
  return String(status || "").trim().toLowerCase() === "unclaimed";
}

function isPausedStatus(status) {
  return String(status || "").trim().toLowerCase() === "paused";
}

function displayNameFromParts(member) {
  const firstName = String(member.firstName || member.first_name || "").trim();
  const lastName = String(member.lastName || member.last_name || "").trim();
  const joinedName = [firstName, lastName].filter(Boolean).join(" ").trim();
  const fallbackName = String(member.name || "").trim();
  return joinedName || fallbackName || "VIP Member";
}

function firstNameFromName(name) {
  return String(name || "").trim().split(/\s+/).filter(Boolean).at(0) || "";
}

function lastNameFromName(name) {
  return String(name || "").trim().split(/\s+/).filter(Boolean).at(-1) || "";
}

async function requireMember(req) {
  const sessionToken = memberSessionTokenFromRequest(req);
  if (!sessionToken) return null;

  const transientSession = memberSessions.get(sessionToken);
  if (transientSession?.expiresAt && transientSession.expiresAt > Date.now()) {
    return getSessionMember(transientSession.memberId);
  }

  try {
    const session = await vipDb.getMemberSession(sessionToken);
    const expiresAt = new Date(session?.expiresAt || 0).getTime();
    if (!session || !Number.isFinite(expiresAt) || expiresAt < Date.now()) {
      await forgetMemberSession(sessionToken);
      return null;
    }

    memberSessions.set(sessionToken, {
      memberId: session.memberId,
      expiresAt,
    });

    return getSessionMember(session.memberId);
  } catch (error) {
    console.warn("Member session lookup failed.", error);
    if (!transientSession || transientSession.expiresAt < Date.now()) return null;
    return getSessionMember(transientSession.memberId);
  }
}

async function getSessionMember(memberId) {
  const member = await vipDb.getMemberById(memberId);
  return isReviewMember(member) && !reviewCode ? null : member;
}

function isReviewMember(member) {
  return Boolean(member?.id?.startsWith("review_") && member.preferences?.appReview === true);
}

function verificationCodeForMember(member) {
  return isReviewMember(member) ? reviewCode : verificationCode();
}

function mailReady(result) {
  return ["sent", "review"].includes(result.status);
}

async function ensureReviewMember() {
  return withMemberWrite(async () => {
    const members = await vipDb.listMembers();
    const existing = members.filter(isReviewMember);
    if (existing.length > 1) throw new Error("More than one App Review sample account exists. Remove the duplicate before continuing.");
    if (existing[0]) return existing[0];
    if (findMemberByEmail(members, reviewEmail)) throw new Error("The reserved App Review email is already assigned to another record.");
    const member = await vipDb.createMember({
      id: `review_${randomUUID()}`, firstName: "Apple", lastName: "Review", name: "Apple Review", cardName: "Apple Review",
      email: reviewEmail, phone: "", addressLine1: "123 Example Street", addressLine2: "", city: "Orlando", state: "FL",
      postalCode: "32801", country: "United States", memberId: "APP-REVIEW", joined: String(new Date().getUTCFullYear()),
      status: "Active", claimedAt: null, preferences: { appReview: true, smsAlerts: false, emailUpdates: false, walletUpdates: false },
    });
    await vipDb.createNotification({ id: `notice_${randomUUID()}`, memberId: member.id, title: "Welcome to Moe VIP",
      body: "This sample message belongs to your App Review account.", actionView: "none", createdAt: new Date().toISOString() });
    return member;
  });
}

function memberSessionTokenFromRequest(req) {
  const authorization = String(req.headers.authorization || "");
  if (authorization.toLowerCase().startsWith("bearer ")) {
    return authorization.slice(7).trim();
  }

  return parseCookies(req).vip_session;
}

async function createMemberSession(req, res, memberId) {
  const sessionToken = token();
  const expiresAtDate = new Date(Date.now() + memberSessionDurationMs);
  const createdAt = new Date().toISOString();
  memberSessions.set(sessionToken, {
    memberId,
    expiresAt: expiresAtDate.getTime(),
  });

  try {
    await withMemberWrite(() => vipDb.createMemberSession({
      token: sessionToken,
      memberId,
      expiresAt: expiresAtDate.toISOString(),
      createdAt,
    }));
  } catch (error) {
    console.warn("Member session could not be persisted.", error);
  }

  setCookie(res, "vip_session", sessionToken, {
    maxAge: Math.floor(memberSessionDurationMs / 1000),
    httpOnly: true,
    secure: productionMode,
    ...nativeCookieOptions(req),
  });
  return sessionToken;
}

async function forgetMemberSession(sessionToken) {
  memberSessions.delete(sessionToken);
  try {
    await withMemberWrite(() => vipDb.deleteMemberSession(sessionToken));
  } catch (error) {
    console.warn("Member session could not be deleted.", error);
  }
}

async function removeMemberSessions(memberId) {
  claimSendLimits.delete(memberId);
  pendingEmailChanges.delete(memberId);
  pendingAccountDeletions.delete(memberId);
  for (const [sessionToken, session] of memberSessions.entries()) {
    if (session.memberId === memberId) {
      memberSessions.delete(sessionToken);
    }
  }

  try {
    await withMemberWrite(() => vipDb.deleteMemberSessionsByMember(memberId));
  } catch (error) {
    console.warn("Member sessions could not be deleted.", error);
  }

  for (const [claimToken, claim] of pendingClaims.entries()) {
    if (claim.memberId === memberId) {
      pendingClaims.delete(claimToken);
    }
  }
}

function requireAdmin(req) {
  const cookies = parseCookies(req);
  const sessionToken = cookies.vip_admin;
  const session = sessionToken ? adminSessions.get(sessionToken) : null;
  if (session && session.expiresAt <= Date.now()) adminSessions.delete(sessionToken);
  return Boolean(session && session.expiresAt > Date.now());
}

function clientAddress(req) {
  const normalizeAddress = (value) => {
    try { return ipaddr.process(String(value || "").trim()).toNormalizedString(); } catch { return ""; }
  };
  if (process.env.RENDER === "true") {
    // Render's public ingress passes through Cloudflare, which overwrites this header.
    const edgeAddress = normalizeAddress(req.headers["cf-connecting-ip"]);
    if (edgeAddress) return edgeAddress;
  }
  const trustedHops = Number(process.env.VIP_TRUST_PROXY_HOPS || (process.env.RENDER === "true" ? 1 : 0));
  if (Number.isSafeInteger(trustedHops) && trustedHops > 0) {
    const forwarded = String(req.headers["x-forwarded-for"] || "").split(",");
    const address = normalizeAddress(forwarded.at(-trustedHops));
    if (address) return address;
  }
  return normalizeAddress(req.socket.remoteAddress) || "unknown";
}

async function readJsonBody(req) {
  const chunks = [];
  let bytes = 0;

  for await (const chunk of req) {
    bytes += chunk.length;
    if (bytes > maxBodyBytes) {
      throw new Error("Request body too large");
    }
    chunks.push(chunk);
  }

  const raw = Buffer.concat(chunks).toString("utf8");
  if (!raw) return {};
  return JSON.parse(raw);
}

function sendJson(res, statusCode, data) {
  res.writeHead(statusCode, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
  });
  res.end(JSON.stringify(data));
}

function sendText(res, statusCode, text) {
  res.writeHead(statusCode, {
    "Content-Type": "text/plain; charset=utf-8",
  });
  res.end(text);
}

function applyCors(req, res) {
  const origin = String(req.headers.origin || "");
  if (!nativeCorsOrigins.has(origin)) return;

  res.setHeader("Access-Control-Allow-Origin", origin);
  res.setHeader("Access-Control-Allow-Credentials", "true");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization");
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, PATCH, DELETE, OPTIONS");
  res.setHeader("Vary", "Origin");
}

function nativeCookieOptions(req) {
  const origin = String(req.headers.origin || "");
  if (!nativeCorsOrigins.has(origin)) return {};

  return {
    sameSite: "None",
    secure: true,
  };
}

function parseCookies(req) {
  return Object.fromEntries(
    String(req.headers.cookie || "")
      .split(";")
      .map((part) => part.trim())
      .filter(Boolean)
      .map((part) => {
        const [key, ...value] = part.split("=");
        return [key, decodeURIComponent(value.join("="))];
      })
  );
}

function setCookie(res, name, value, options = {}) {
  const pieces = [
    `${name}=${encodeURIComponent(value)}`,
    "Path=/",
    `SameSite=${options.sameSite || "Lax"}`,
    `Max-Age=${options.maxAge || 3600}`,
  ];
  if (options.httpOnly) pieces.push("HttpOnly");
  if (options.secure) pieces.push("Secure");
  res.setHeader("Set-Cookie", pieces.join("; "));
}

function clearCookie(res, name) {
  res.setHeader("Set-Cookie", `${name}=; Path=/; Max-Age=0; SameSite=Lax${productionMode ? "; Secure" : ""}`);
}

function maskDestination(member, identity) {
  if (String(identity).includes("@")) {
    const [user, domain] = member.email.split("@");
    return `${user.slice(0, 2)}***@${domain}`;
  }

  return `***-***-${member.phone.slice(-4)}`;
}

function digitsOnly(value) {
  return String(value || "").replace(/\D/g, "");
}

function token() {
  return randomBytes(24).toString("hex");
}

function verificationCode() {
  if (showDevCodes() && process.env.VIP_DEV_CODE) {
    return process.env.VIP_DEV_CODE;
  }

  return String(randomInt(100000, 999999));
}

async function hashPassword(password) {
  const salt = randomBytes(16).toString("hex");
  const derivedKey = await scryptAsync(password, salt, 64, passwordHashParams);
  return [
    "scrypt",
    passwordHashParams.N,
    passwordHashParams.r,
    passwordHashParams.p,
    salt,
    Buffer.from(derivedKey).toString("hex"),
  ].join("$");
}

async function verifyPassword(password, storedHash) {
  const [algorithm, rawN, rawR, rawP, salt, hash] = String(storedHash || "").split("$");
  if (algorithm !== "scrypt" || !salt || !hash) return false;

  const expected = Buffer.from(hash, "hex");
  if (expected.length === 0) return false;

  const options = {
    N: Number(rawN),
    r: Number(rawR),
    p: Number(rawP),
    maxmem: passwordHashParams.maxmem,
  };

  if (!Number.isFinite(options.N) || !Number.isFinite(options.r) || !Number.isFinite(options.p)) {
    return false;
  }

  try {
    const derivedKey = await scryptAsync(password, salt, expected.length, options);
    const actual = Buffer.from(derivedKey);
    return actual.length === expected.length && timingSafeEqual(actual, expected);
  } catch (error) {
    return false;
  }
}

function adminPassword() {
  return process.env.VIP_ADMIN_PASSWORD || "moe-beta";
}

function showDevCodes() {
  return !productionMode && process.env.VIP_SHOW_CODES !== "false";
}

function safeEqual(value, expected) {
  const left = Buffer.from(String(value));
  const right = Buffer.from(String(expected));
  if (left.length !== right.length) return false;
  return timingSafeEqual(left, right);
}
