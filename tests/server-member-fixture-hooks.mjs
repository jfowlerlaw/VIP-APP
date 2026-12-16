const originalFetch = globalThis.fetch;
const members = Array.from({ length: 1105 }, (_, index) => ({
  id: `member-${String(index).padStart(4, "0")}`, first_name: "Member", last_name: `Tester${index}`,
  name: `Member Tester${index}`, email: `member${index}@example.com`, phone: "", status: "Unclaimed",
  created_at: "2026-12-01T12:00:00Z", preferences: {},
})).reverse();
const sessions = [];
const json = (rows, status = 200) => new Response(JSON.stringify(rows), { status });

globalThis.fetch = async (input, options = {}) => {
  const url = new URL(input);
  if (url.origin !== "https://member-fixture.example") return originalFetch(input, options);
  const table = url.pathname.split("/").at(-1);
  const method = options.method || "GET";
  const body = options.body ? JSON.parse(options.body) : null;
  const matches = (rows, field) => {
    const filter = url.searchParams.get(field);
    return filter?.startsWith("eq.") ? rows.filter((row) => row[field] === filter.slice(3)) : rows;
  };
  if (table === "vip_members") {
    const selected = matches(members, "id");
    if (method === "GET") {
      const offset = Number(url.searchParams.get("offset") || 0);
      const limit = Math.min(1000, Number(url.searchParams.get("limit") || 1000));
      return json(selected.slice(offset, offset + limit));
    }
    if (method === "PATCH") {
      selected.forEach((row) => Object.assign(row, body));
      return json(selected);
    }
    return json({ message: "Duplicate fixture email" }, 409);
  }
  if (table === "vip_member_sessions") {
    if (method === "POST") { sessions.push(body); return json([body]); }
    const selected = matches(sessions, "token");
    if (method === "GET") return json(selected);
    if (method === "DELETE") {
      selected.forEach((row) => sessions.splice(sessions.indexOf(row), 1));
      return json(selected);
    }
  }
  return method === "GET" ? json([]) : json({ message: "Unexpected fixture request" }, 500);
};
