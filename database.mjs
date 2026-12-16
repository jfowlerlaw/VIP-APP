import { mkdir, readFile, writeFile, rename, rm } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { getEventSchedule } from "./event-calendar.mjs";

export function createDatabase({ rootDir, seedDatabase }) {
  const dataDir = join(rootDir, "data");
  const dbPath = join(dataDir, "vip-db.json");
  const supabase = getSupabaseConfig();
  let perkWrites = Promise.resolve();

  return {
    mode: supabase ? "supabase" : "local-json",
    ensureDatabase,
    readDb,
    listMembers,
    getMemberById,
    createMember,
    createMembers,
    updateMember,
    deleteMember,
    listEvents,
    createEvent,
    updateEvent,
    deleteEvent,
    listNotifications,
    createNotification,
    markNotificationsRead,
    deleteNotification,
    listPerks,
    createPerk,
    updatePerk,
    deletePerk,
    reorderPerks,
    listRequests,
    createRequest,
    updateRequestStatus,
    listPushTokens,
    upsertPushToken,
    deletePushToken,
    getMemberSession,
    createMemberSession,
    deleteMemberSession,
    deleteMemberSessionsByMember,
  };

  async function ensureDatabase() {
    if (supabase) return;
    await mkdir(dataDir, { recursive: true });
    if (!existsSync(dbPath)) {
      await writeLocalDb(seedDatabase);
    }
  }

  async function readDb() {
    if (!supabase) return readLocalDb();

    const [members, events, perks, requests, pushTokens] = await Promise.all([
      listMembers(),
      listEvents(),
      listPerks(),
      listRequests(),
      listPushTokens(),
    ]);

    return { members, events, perks, requests, pushTokens };
  }

  async function listMembers() {
    if (!supabase) {
      const db = await readLocalDb();
      return db.members;
    }

    const members = [];
    const pageSize = 500;
    // Supabase caps each response; sign-in and import checks need the entire list.
    for (let offset = 0; ; offset += pageSize) {
      const rows = await supabaseRequest("vip_members", {
        query: queryString({ select: "*", order: "created_at.desc,id.desc", limit: String(pageSize), offset: String(offset) }),
      });
      members.push(...rows.map(memberFromRow));
      if (rows.length < pageSize) break;
    }
    return members;
  }

  async function getMemberById(id) {
    if (!supabase) {
      const db = await readLocalDb();
      return db.members.find((member) => member.id === id) || null;
    }

    const rows = await supabaseRequest("vip_members", {
      query: queryString({ select: "*", id: `eq.${id}` }),
    });
    return rows[0] ? memberFromRow(rows[0]) : null;
  }

  async function createMember(member) {
    if (!supabase) {
      const db = await readLocalDb();
      db.members.unshift(member);
      await writeLocalDb(db);
      return member;
    }

    const rows = await supabaseRequest("vip_members", {
      method: "POST",
      body: memberToRow(member),
      headers: { Prefer: "return=representation" },
    });
    return memberFromRow(rows[0]);
  }

  async function createMembers(members) {
    if (!members.length) return [];

    if (!supabase) {
      const db = await readLocalDb();
      db.members.unshift(...members);
      await writeLocalDb(db);
      return members;
    }

    const rows = await supabaseRequest("vip_members", {
      method: "POST",
      body: members.map(memberToRow),
      headers: { Prefer: "return=representation" },
    });
    return rows.map(memberFromRow);
  }

  async function updateMember(id, patch) {
    if (!supabase) {
      const db = await readLocalDb();
      const member = db.members.find((item) => item.id === id);
      if (!member) return null;
      Object.assign(member, patch);
      await writeLocalDb(db);
      return member;
    }

    const rows = await supabaseRequest("vip_members", {
      method: "PATCH",
      query: queryString({ select: "*", id: `eq.${id}` }),
      body: memberPatchToRow(patch),
      headers: { Prefer: "return=representation" },
    });
    return rows[0] ? memberFromRow(rows[0]) : null;
  }

  async function deleteMember(id) {
    if (!supabase) {
      const db = await readLocalDb();
      const memberIndex = db.members.findIndex((member) => member.id === id);
      if (memberIndex === -1) return null;

      const [deletedMember] = db.members.splice(memberIndex, 1);
      const originalRequestCount = db.requests.length;
      db.requests = db.requests.filter((request) => request.memberId !== id);
      db.pushTokens = (db.pushTokens || []).filter((pushToken) => pushToken.memberId !== id);
      db.memberSessions = (db.memberSessions || []).filter((session) => session.memberId !== id);
      const removedNotifications = new Set((db.notifications || []).filter((item) => item.memberId === id).map((item) => item.id));
      db.notifications = (db.notifications || []).filter((item) => item.memberId !== id);
      db.notificationReads = (db.notificationReads || []).filter((item) => item.memberId !== id && !removedNotifications.has(item.notificationId));
      await writeLocalDb(db);

      return {
        deletedMember,
        deletedRequests: originalRequestCount - db.requests.length,
      };
    }

    const [memberRows, requestRows] = await Promise.all([
      supabaseRequest("vip_members", {
        query: queryString({ select: "*", id: `eq.${id}` }),
      }),
      supabaseRequest("vip_requests", {
        query: queryString({ select: "id", member_id: `eq.${id}` }),
      }),
    ]);

    if (!memberRows[0]) return null;

    const deletedRows = await supabaseRequest("vip_members", {
      method: "DELETE",
      query: queryString({ select: "id", id: `eq.${id}` }),
      headers: { Prefer: "return=representation" },
    });
    if (!deletedRows?.some((row) => row.id === id)) throw new Error("Member deletion could not be confirmed.");

    return {
      deletedMember: memberFromRow(memberRows[0]),
      deletedRequests: requestRows.length,
    };
  }

  async function listEvents({ visibleOnly = false } = {}) {
    let events;
    if (!supabase) {
      const db = await readLocalDb();
      events = db.events;
    } else {
      const query = visibleOnly
        ? queryString({ select: "*", visible: "eq.true", order: "created_at.desc" })
        : queryString({ select: "*", order: "created_at.desc" });
      const rows = await supabaseRequest("vip_events", { query });
      events = rows.map(eventFromRow);
    }
    if (!visibleOnly) return events;
    const now = Date.now();
    return events.filter((event) => event.visible !== false)
      .map((event) => ({ ...event, ...getEventSchedule(event) }))
      .filter((event) => !event.expiresAt || Date.parse(event.expiresAt) > now);
  }

  async function createEvent(event) {
    if (!supabase) {
      const db = await readLocalDb();
      const stored = { ...event, createdAt: new Date(Date.now()).toISOString() };
      db.events.unshift(stored);
      await writeLocalDb(db);
      return stored;
    }

    const rows = await supabaseRequest("vip_events", {
      method: "POST",
      body: eventToRow(event),
      headers: { Prefer: "return=representation" },
    });
    return eventFromRow(rows[0]);
  }

  async function deleteEvent(id) {
    if (!supabase) {
      const db = await readLocalDb();
      const eventIndex = db.events.findIndex((event) => event.id === id);
      if (eventIndex === -1) return null;
      const [deletedEvent] = db.events.splice(eventIndex, 1);
      await writeLocalDb(db);
      return deletedEvent;
    }

    const rows = await supabaseRequest("vip_events", {
      method: "DELETE",
      query: queryString({ select: "*", id: `eq.${id}` }),
      headers: { Prefer: "return=representation" },
    });
    return rows[0] ? eventFromRow(rows[0]) : null;
  }

  async function updateEvent(id, event) {
    if (!supabase) {
      const db = await readLocalDb();
      const stored = db.events.find((item) => item.id === id);
      if (!stored) return null;
      Object.assign(stored, event, { id });
      await writeLocalDb(db);
      return stored;
    }
    const { id: ignored, ...body } = eventToRow(event);
    const rows = await supabaseRequest("vip_events", {
      method: "PATCH",
      query: queryString({ id: `eq.${id}` }),
      body,
      headers: { Prefer: "return=representation" },
    });
    return rows[0] ? eventFromRow(rows[0]) : null;
  }

  async function listNotifications(memberId) {
    if (!supabase) {
      const db = await readLocalDb();
      return (db.notifications || [])
        .filter((item) => (!item.memberId || item.memberId === memberId) && !(db.notificationReads || []).some(
          (read) => read.memberId === memberId && read.notificationId === item.id && read.deletedAt,
        ))
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
        .slice(0, 200)
        .map((item) => ({ ...item, readAt: (db.notificationReads || []).find(
          (read) => read.memberId === memberId && read.notificationId === item.id,
        )?.readAt || null }));
    }
    const quotedMemberId = `"${String(memberId).replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
    const notifications = [];
    const pageSize = 200;
    // Filter saved deletions explicitly, then page until the visible inbox is full.
    for (let offset = 0; notifications.length < 200; offset += pageSize) {
      const rows = await supabaseRequest("vip_notifications", {
        query: queryString({
          select: "*,vip_notification_reads(member_id,read_at,deleted_at)",
          or: `(member_id.is.null,member_id.eq.${quotedMemberId})`,
          // Plain equality keeps quotes literally; only OR/IN values need quoting.
          "vip_notification_reads.member_id": `eq.${memberId}`,
          order: "created_at.desc,id.desc", limit: String(pageSize), offset: String(offset),
        }),
      });
      for (const row of rows) {
        const receipt = row.vip_notification_reads?.find((read) => read.member_id === memberId);
        if (receipt?.deleted_at || (row.member_id && row.member_id !== memberId)) continue;
        notifications.push({
          id: row.id, title: row.title, body: row.body, actionView: row.action_view,
          memberId: row.member_id, createdAt: row.created_at, readAt: receipt?.read_at || null,
        });
        if (notifications.length === 200) break;
      }
      if (rows.length < pageSize) break;
    }
    return notifications;
  }

  async function createNotification(notification) {
    if (!supabase) {
      const db = await readLocalDb();
      db.notifications ||= [];
      db.notifications.unshift(notification);
      await writeLocalDb(db);
      return notification;
    }
    await supabaseRequest("vip_notifications", {
      method: "POST",
      body: { id: notification.id, title: notification.title, body: notification.body,
        member_id: notification.memberId || null, action_view: notification.actionView,
        created_at: notification.createdAt },
    });
    return notification;
  }

  async function markNotificationsRead(memberId, notificationIds) {
    if (!notificationIds.length) return;
    const readAt = new Date().toISOString();
    if (!supabase) {
      const db = await readLocalDb();
      db.notificationReads ||= [];
      for (const notificationId of notificationIds) {
        if (!db.notificationReads.some((read) => read.memberId === memberId && read.notificationId === notificationId)) {
          db.notificationReads.push({ memberId, notificationId, readAt });
        }
      }
      await writeLocalDb(db);
      return;
    }
    await supabaseRequest("vip_notification_reads", {
      method: "POST",
      body: notificationIds.map((notificationId) => ({ notification_id: notificationId, member_id: memberId, read_at: readAt })),
      headers: { Prefer: "resolution=ignore-duplicates" },
    });
  }

  async function deleteNotification(memberId, notificationId) {
    const deletedAt = new Date().toISOString();
    if (!supabase) {
      const db = await readLocalDb();
      const notification = (db.notifications || []).find((item) => item.id === notificationId && (!item.memberId || item.memberId === memberId));
      if (!notification) return false;
      db.notificationReads ||= [];
      const receipt = db.notificationReads.find((read) => read.memberId === memberId && read.notificationId === notificationId);
      if (receipt) receipt.deletedAt ||= deletedAt;
      else db.notificationReads.push({ memberId, notificationId, readAt: deletedAt, deletedAt });
      await writeLocalDb(db);
      return true;
    }
    const quotedMemberId = `"${String(memberId).replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
    const rows = await supabaseRequest("vip_notifications", {
      query: queryString({ select: "id", id: `eq.${notificationId}`,
        or: `(member_id.is.null,member_id.eq.${quotedMemberId})` }),
    });
    if (!rows.length) return false;
    const saved = await supabaseRequest("vip_notification_reads", {
      method: "POST",
      query: queryString({ on_conflict: "notification_id,member_id", select: "notification_id,member_id,deleted_at" }),
      body: { notification_id: notificationId, member_id: memberId, deleted_at: deletedAt },
      headers: { Prefer: "resolution=merge-duplicates,return=representation" },
    });
    if (!Array.isArray(saved) || !saved.some((row) => row.notification_id === notificationId &&
      row.member_id === memberId && row.deleted_at && Number.isFinite(Date.parse(row.deleted_at)))) {
      throw new Error("Notification deletion could not be verified.");
    }
    return true;
  }

  async function listPerks({ visibleOnly = false } = {}) {
    if (!supabase) {
      const db = await readLocalDb();
      const perks = db.perks || [];
      return visibleOnly ? perks.filter((perk) => perk.visible !== false) : perks;
    }

    const filters = { select: "*", ...(visibleOnly ? { visible: "eq.true" } : {}) };
    const query = queryString({ ...filters, order: "sort_order.asc,created_at.desc,id.asc" });
    try {
      const rows = await supabaseRequest("vip_perks", { query });
      return rows.map(perkFromRow);
    } catch (error) {
      if (/sort_order/i.test(error.message || "")) {
        const rows = await supabaseRequest("vip_perks", {
          query: queryString({ ...filters, order: "created_at.desc" }),
        });
        return rows.map(perkFromRow);
      }
      if (/vip_perks/i.test(error.message || "")) {
        const perks = seedDatabase.perks || [];
        return visibleOnly ? perks.filter((perk) => perk.visible !== false) : perks;
      }
      throw error;
    }
  }

  async function createPerk(perk) {
    if (!supabase) {
      return withPerkWrite(async () => {
        const db = await readLocalDb();
        db.perks ||= [];
        db.perks.unshift(perk);
        await writeLocalDb(db);
        return perk;
      });
    }

    const rows = await supabaseRequest("vip_perks", {
      method: "POST",
      body: perkToRow(perk),
      headers: { Prefer: "return=representation" },
    });
    return perkFromRow(rows[0]);
  }

  async function updatePerk(id, patch) {
    if (!supabase) {
      return withPerkWrite(async () => {
        const db = await readLocalDb();
        const perk = (db.perks || []).find((item) => item.id === id);
        if (!perk) return null;
        Object.assign(perk, patch);
        await writeLocalDb(db);
        return perk;
      });
    }

    const rows = await supabaseRequest("vip_perks", {
      method: "PATCH",
      query: queryString({ select: "*", id: `eq.${id}` }),
      body: perkPatchToRow(patch),
      headers: { Prefer: "return=representation" },
    });
    return rows[0] ? perkFromRow(rows[0]) : null;
  }

  async function deletePerk(id) {
    if (!supabase) {
      return withPerkWrite(async () => {
        const db = await readLocalDb();
        const perks = db.perks || [];
        const perkIndex = perks.findIndex((perk) => perk.id === id);
        if (perkIndex === -1) return null;
        const [deletedPerk] = perks.splice(perkIndex, 1);
        db.perks = perks;
        await writeLocalDb(db);
        return deletedPerk;
      });
    }

    const rows = await supabaseRequest("vip_perks", {
      method: "DELETE",
      query: queryString({ select: "*", id: `eq.${id}` }),
      headers: { Prefer: "return=representation" },
    });
    return rows[0] ? perkFromRow(rows[0]) : null;
  }

  function withPerkWrite(write) {
    const result = perkWrites.then(write);
    perkWrites = result.catch(() => {});
    return result;
  }

  async function reorderPerks(ids) {
    if (!Array.isArray(ids) || ids.length > 5000 || ids.some((id) => typeof id !== "string" || !id.trim()) || new Set(ids).size !== ids.length) {
      throw Object.assign(new Error("Invalid perk order."), { status: 400 });
    }
    const changed = () => Object.assign(new Error("Perks changed while reordering. Refresh the page and try again."), { status: 409 });
    if (!supabase) {
      return withPerkWrite(async () => {
        const db = await readLocalDb();
        const perks = new Map((db.perks || []).map((perk) => [perk.id, perk]));
        if (ids.length !== perks.size || ids.some((id) => !perks.has(id))) throw changed();
        db.perks = ids.map((id) => perks.get(id));
        await writeLocalDb(db);
        return db.perks;
      });
    }
    try {
      const rows = await supabaseRequest("rpc/reorder_vip_perks", { method: "POST", body: { perk_ids: ids } });
      if (!Array.isArray(rows) || rows.length !== ids.length || rows.some((row, index) => row.id !== ids[index])) {
        throw new Error("The saved perk order could not be verified. Refresh before trying again.");
      }
      return rows.map(perkFromRow);
    } catch (error) {
      if (/PERK_ORDER_CHANGED/.test(error.message || "")) throw changed();
      if (/reorder_vip_perks/.test(error.message || "") && [400, 404].includes(error.status)) {
        throw Object.assign(new Error("Perk ordering is not ready. Run supabase/add_perk_ordering.sql in Supabase first."), { status: 503 });
      }
      throw error;
    }
  }

  async function listRequests() {
    if (!supabase) {
      const db = await readLocalDb();
      return db.requests;
    }

    const rows = await supabaseRequest("vip_requests", {
      query: queryString({ select: "*", order: "created_at.desc" }),
    });
    return rows.map(requestFromRow);
  }

  async function createRequest(request) {
    if (!supabase) {
      const db = await readLocalDb();
      db.requests.unshift(request);
      await writeLocalDb(db);
      return request;
    }

    const rows = await supabaseRequest("vip_requests", {
      method: "POST",
      body: requestToRow(request),
      headers: { Prefer: "return=representation" },
    });
    return requestFromRow(rows[0]);
  }

  async function updateRequestStatus(id, status) {
    if (!supabase) {
      const db = await readLocalDb();
      const request = db.requests.find((item) => item.id === id);
      if (!request) return null;
      request.status = status;
      await writeLocalDb(db);
      return request;
    }

    const rows = await supabaseRequest("vip_requests", {
      method: "PATCH",
      query: queryString({ select: "*", id: `eq.${id}` }),
      body: { status },
      headers: { Prefer: "return=representation" },
    });
    return rows[0] ? requestFromRow(rows[0]) : null;
  }

  async function listPushTokens({ memberId, enabledOnly = false } = {}) {
    if (!supabase) {
      const db = await readLocalDb();
      return (db.pushTokens || []).filter((pushToken) => {
        const memberMatches = !memberId || pushToken.memberId === memberId;
        const enabledMatches = !enabledOnly || pushToken.enabled !== false;
        return memberMatches && enabledMatches;
      });
    }

    const params = { select: "*", order: "updated_at.desc" };
    if (memberId) params.member_id = `eq.${memberId}`;
    if (enabledOnly) params.enabled = "eq.true";

    const rows = await supabaseRequest("vip_push_tokens", {
      query: queryString(params),
    });
    return rows.map(pushTokenFromRow);
  }

  async function upsertPushToken(pushToken) {
    if (!supabase) {
      const db = await readLocalDb();
      db.pushTokens ||= [];
      const existing = db.pushTokens.find((item) => item.token === pushToken.token);
      if (existing) {
        Object.assign(existing, pushToken, {
          id: existing.id,
          createdAt: existing.createdAt || pushToken.createdAt,
        });
        await writeLocalDb(db);
        return existing;
      }

      db.pushTokens.unshift(pushToken);
      await writeLocalDb(db);
      return pushToken;
    }

    const rows = await supabaseRequest("vip_push_tokens", {
      method: "POST",
      query: queryString({ on_conflict: "token" }),
      body: pushTokenToRow(pushToken),
      headers: { Prefer: "resolution=merge-duplicates,return=representation" },
    });
    return pushTokenFromRow(rows[0]);
  }

  async function deletePushToken({ id, memberId, token } = {}) {
    if (!id && !memberId && !token) return [];

    if (!supabase) {
      const db = await readLocalDb();
      const pushTokens = db.pushTokens || [];
      const deleted = [];
      db.pushTokens = pushTokens.filter((pushToken) => {
        const idMatches = !id || pushToken.id === id;
        const memberMatches = !memberId || pushToken.memberId === memberId;
        const tokenMatches = !token || pushToken.token === token;
        const shouldDelete = idMatches && memberMatches && tokenMatches;
        if (shouldDelete) deleted.push(pushToken);
        return !shouldDelete;
      });
      await writeLocalDb(db);
      return deleted;
    }

    const params = { select: "*" };
    if (id) params.id = `eq.${id}`;
    if (memberId) params.member_id = `eq.${memberId}`;
    if (token) params.token = `eq.${token}`;

    const rows = await supabaseRequest("vip_push_tokens", {
      method: "DELETE",
      query: queryString(params),
      headers: { Prefer: "return=representation" },
    });
    return rows ? rows.map(pushTokenFromRow) : [];
  }

  async function getMemberSession(sessionToken) {
    if (!sessionToken) return null;

    if (!supabase) {
      const db = await readLocalDb();
      const session = (db.memberSessions || []).find((item) => item.token === sessionToken);
      return session || null;
    }

    const rows = await supabaseRequest("vip_member_sessions", {
      query: queryString({ select: "*", token: `eq.${sessionToken}` }),
    });
    return rows[0] ? memberSessionFromRow(rows[0]) : null;
  }

  async function createMemberSession(session) {
    if (!supabase) {
      const db = await readLocalDb();
      db.memberSessions ||= [];
      db.memberSessions = db.memberSessions.filter((item) => item.token !== session.token);
      db.memberSessions.unshift(session);
      await writeLocalDb(db);
      return session;
    }

    const rows = await supabaseRequest("vip_member_sessions", {
      method: "POST",
      body: memberSessionToRow(session),
      headers: { Prefer: "return=representation" },
    });
    return rows[0] ? memberSessionFromRow(rows[0]) : session;
  }

  async function deleteMemberSession(sessionToken) {
    if (!sessionToken) return [];

    if (!supabase) {
      const db = await readLocalDb();
      const sessions = db.memberSessions || [];
      const deleted = sessions.filter((session) => session.token === sessionToken);
      db.memberSessions = sessions.filter((session) => session.token !== sessionToken);
      await writeLocalDb(db);
      return deleted;
    }

    const rows = await supabaseRequest("vip_member_sessions", {
      method: "DELETE",
      query: queryString({ select: "*", token: `eq.${sessionToken}` }),
      headers: { Prefer: "return=representation" },
    });
    return rows ? rows.map(memberSessionFromRow) : [];
  }

  async function deleteMemberSessionsByMember(memberId) {
    if (!memberId) return [];

    if (!supabase) {
      const db = await readLocalDb();
      const sessions = db.memberSessions || [];
      const deleted = sessions.filter((session) => session.memberId === memberId);
      db.memberSessions = sessions.filter((session) => session.memberId !== memberId);
      await writeLocalDb(db);
      return deleted;
    }

    const rows = await supabaseRequest("vip_member_sessions", {
      method: "DELETE",
      query: queryString({ select: "*", member_id: `eq.${memberId}` }),
      headers: { Prefer: "return=representation" },
    });
    return rows ? rows.map(memberSessionFromRow) : [];
  }

  async function readLocalDb() {
    await ensureDatabase();
    const raw = await readFile(dbPath, "utf8");
    const stored = JSON.parse(raw);
    return {
      ...seedDatabase,
      ...stored,
      members: stored.members || seedDatabase.members,
      events: stored.events || seedDatabase.events,
      perks: stored.perks || seedDatabase.perks || [],
      requests: stored.requests || seedDatabase.requests,
      pushTokens: stored.pushTokens || seedDatabase.pushTokens || [],
      memberSessions: stored.memberSessions || seedDatabase.memberSessions || [],
    };
  }

  async function writeLocalDb(db) {
    await mkdir(dataDir, { recursive: true });
    const temporaryPath = `${dbPath}.${randomUUID()}.tmp`;
    try {
      await writeFile(temporaryPath, `${JSON.stringify(db, null, 2)}\n`);
      await rename(temporaryPath, dbPath);
    } finally {
      await rm(temporaryPath, { force: true });
    }
  }

  async function supabaseRequest(table, { method = "GET", query = "", body, headers = {} } = {}) {
    const url = `${supabase.url}/rest/v1/${table}${query ? `?${query}` : ""}`;
    const response = await fetch(url, {
      method,
      headers: {
        apikey: supabase.key,
        Authorization: `Bearer ${supabase.key}`,
        "Content-Type": "application/json",
        ...headers,
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });

    if (!response.ok) {
      const errorText = await response.text();
      const error = new Error(
        `Supabase ${method} ${table} failed (${response.status}): ${errorText || response.statusText}`
      );
      error.status = response.status;
      throw error;
    }

    if (response.status === 204) return null;
    const text = await response.text();
    return text ? JSON.parse(text) : null;
  }
}

function getSupabaseConfig() {
  const url = process.env.SUPABASE_URL?.trim();
  const key =
    process.env.SUPABASE_SECRET_KEY?.trim() ||
    process.env.SUPABASE_SERVICE_KEY?.trim() ||
    process.env.SUPABASE_SERVICE_ROLE_KEY?.trim();

  if (!url || !key) return null;

  return {
    url: url.replace(/\/+$/, ""),
    key,
  };
}

function queryString(params) {
  return new URLSearchParams(params).toString();
}

function memberFromRow(row) {
  const name = displayNameFromParts({
    firstName: row.first_name,
    lastName: row.last_name,
    name: row.name,
  });
  return {
    id: row.id,
    firstName: row.first_name || firstNameFromName(name),
    lastName: row.last_name || lastNameFromName(name),
    name,
    cardName: row.card_name || name,
    email: row.email || "",
    phone: row.phone || "",
    addressLine1: row.address_line1 || "",
    addressLine2: row.address_line2 || "",
    city: row.city || "",
    state: row.state || "",
    postalCode: row.postal_code || "",
    country: row.country || "",
    memberId: row.member_id || "",
    joined: row.joined || "",
    status: row.status || "Unclaimed",
    claimedAt: row.claimed_at,
    passwordHash: row.password_hash || "",
    passwordSetAt: row.password_set_at || null,
    preferences: row.preferences || {},
  };
}

function memberToRow(member) {
  const name = displayNameFromParts(member);
  return {
    id: member.id,
    first_name: member.firstName || firstNameFromName(name),
    last_name: member.lastName || lastNameFromName(name),
    name,
    card_name: member.cardName || name,
    email: member.email || "",
    phone: member.phone || "",
    address_line1: member.addressLine1 || "",
    address_line2: member.addressLine2 || "",
    city: member.city || "",
    state: member.state || "",
    postal_code: member.postalCode || "",
    country: member.country || "",
    member_id: member.memberId || "",
    joined: member.joined || "",
    status: member.status || "Unclaimed",
    claimed_at: member.claimedAt || null,
    preferences: member.preferences || {},
  };
}

function memberPatchToRow(patch) {
  const row = {};
  if ("firstName" in patch) row.first_name = patch.firstName;
  if ("lastName" in patch) row.last_name = patch.lastName;
  if ("name" in patch) row.name = patch.name;
  if ("cardName" in patch) row.card_name = patch.cardName;
  if ("email" in patch) row.email = patch.email;
  if ("phone" in patch) row.phone = patch.phone;
  if ("addressLine1" in patch) row.address_line1 = patch.addressLine1;
  if ("addressLine2" in patch) row.address_line2 = patch.addressLine2;
  if ("city" in patch) row.city = patch.city;
  if ("state" in patch) row.state = patch.state;
  if ("postalCode" in patch) row.postal_code = patch.postalCode;
  if ("country" in patch) row.country = patch.country;
  if ("memberId" in patch) row.member_id = patch.memberId;
  if ("joined" in patch) row.joined = patch.joined;
  if ("status" in patch) row.status = patch.status;
  if ("claimedAt" in patch) row.claimed_at = patch.claimedAt;
  if ("passwordHash" in patch) row.password_hash = patch.passwordHash;
  if ("passwordSetAt" in patch) row.password_set_at = patch.passwordSetAt;
  if ("preferences" in patch) row.preferences = patch.preferences;
  return row;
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

function eventFromRow(row) {
  return {
    id: row.id,
    title: row.title,
    copy: row.copy,
    city: row.city,
    dateLabel: row.date_label,
    timeLabel: row.time_label,
    location: row.location,
    source: row.source,
    eventbriteUrl: row.eventbrite_url,
    image: row.image,
    visible: row.visible,
    startsAt: row.starts_at || null,
    endsAt: row.ends_at || null,
    timeZone: row.time_zone || "America/New_York",
    address: row.address || "",
    createdAt: row.created_at || null,
  };
}

function eventToRow(event) {
  return {
    id: event.id,
    title: event.title,
    copy: event.copy,
    city: event.city,
    date_label: event.dateLabel,
    time_label: event.timeLabel,
    location: event.location,
    source: event.source,
    eventbrite_url: event.eventbriteUrl,
    image: event.image,
    visible: event.visible !== false,
    starts_at: event.startsAt || null,
    ends_at: event.endsAt || null,
    time_zone: event.timeZone || "America/New_York",
    address: event.address || "",
  };
}

function perkFromRow(row) {
  return {
    id: row.id,
    title: row.title,
    description: row.description,
    note: row.note,
    icon: row.icon,
    accent: row.accent,
    buttonLabel: row.button_label,
    actionUrl: row.action_url,
    actionMessage: row.action_message,
    visible: row.visible,
    sortOrder: row.sort_order ?? 0,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function perkToRow(perk) {
  return {
    id: perk.id,
    title: perk.title,
    description: perk.description || "",
    note: perk.note || "",
    icon: perk.icon || "star",
    accent: perk.accent || "red",
    button_label: perk.buttonLabel || "View",
    action_url: perk.actionUrl || "",
    action_message: perk.actionMessage || "",
    visible: perk.visible !== false,
  };
}

function perkPatchToRow(patch) {
  const row = {};
  if ("title" in patch) row.title = patch.title;
  if ("description" in patch) row.description = patch.description;
  if ("note" in patch) row.note = patch.note;
  if ("icon" in patch) row.icon = patch.icon;
  if ("accent" in patch) row.accent = patch.accent;
  if ("buttonLabel" in patch) row.button_label = patch.buttonLabel;
  if ("actionUrl" in patch) row.action_url = patch.actionUrl;
  if ("actionMessage" in patch) row.action_message = patch.actionMessage;
  if ("visible" in patch) row.visible = patch.visible;
  return row;
}

function requestFromRow(row) {
  return {
    id: row.id,
    memberId: row.member_id,
    memberName: row.member_name,
    type: row.type,
    message: row.message,
    emailTo: row.email_to,
    status: row.status,
    createdAt: row.created_at,
    emailStatus: row.email_status,
    emailSentAt: row.email_sent_at,
    emailError: row.email_error,
  };
}

function requestToRow(request) {
  return {
    id: request.id,
    member_id: request.memberId,
    member_name: request.memberName,
    type: request.type,
    message: request.message,
    email_to: request.emailTo,
    status: request.status,
    created_at: request.createdAt,
    email_status: request.emailStatus,
    email_sent_at: request.emailSentAt,
    email_error: request.emailError,
  };
}

function pushTokenFromRow(row) {
  return {
    id: row.id,
    memberId: row.member_id,
    token: row.token,
    platform: row.platform || "ios",
    provider: row.provider || "capacitor",
    device: row.device || "",
    enabled: row.enabled !== false,
    lastRegisteredAt: row.last_registered_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function pushTokenToRow(pushToken) {
  return {
    id: pushToken.id,
    member_id: pushToken.memberId,
    token: pushToken.token,
    platform: pushToken.platform || "ios",
    provider: pushToken.provider || "capacitor",
    device: pushToken.device || "",
    enabled: pushToken.enabled !== false,
    last_registered_at: pushToken.lastRegisteredAt,
    created_at: pushToken.createdAt,
    updated_at: pushToken.updatedAt,
  };
}

function memberSessionFromRow(row) {
  return {
    token: row.token,
    memberId: row.member_id,
    expiresAt: row.expires_at,
    createdAt: row.created_at,
  };
}

function memberSessionToRow(session) {
  return {
    token: session.token,
    member_id: session.memberId,
    expires_at: session.expiresAt,
    created_at: session.createdAt,
  };
}
