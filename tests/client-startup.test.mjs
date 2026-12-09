import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import vm from "node:vm";
import { load } from "cheerio";

const source = await readFile(new URL("../app.js", import.meta.url), "utf8");
const member = { id: "member-a", name: "Avery Mitchell", email: "avery@example.com", joined: "2024" };
const feedbackType = "App feedback / bug report";

function element() {
  const classes = new Set();
  return {
    dataset: {}, attributes: {}, listeners: {}, children: [], hidden: false, textContent: "", value: "", style: { fontSize: "" },
    classList: { add: (...names) => names.forEach((name) => classes.add(name)), remove: (...names) => names.forEach((name) => classes.delete(name)), contains: (name) => classes.has(name),
      toggle: (name, selected) => selected ? classes.add(name) : classes.delete(name) },
    setAttribute(name, value) { this.attributes[name] = value; if (name === "hidden") this.hidden = true; },
    removeAttribute(name) { delete this.attributes[name]; if (name === "hidden") this.hidden = false; },
    addEventListener(name, listener) { this.listeners[name] = listener; },
    append(...children) { this.children.push(...children); },
    focus() { this.focused = true; },
  };
}

function formElement(names) {
  const form = element();
  form.values = Object.fromEntries(names.map((name) => [name, ""]));
  const inputs = Object.fromEntries(names.map((name) => {
    const input = element();
    Object.defineProperty(input, "value", { get: () => form.values[name] || "", set: (value) => { form.values[name] = value; } });
    return [name, input];
  }));
  form.elements = { namedItem: (name) => inputs[name] || null };
  form.controls = Object.values(inputs).concat(element());
  form.querySelectorAll = () => form.controls;
  form.querySelector = () => form.controls[0];
  form.reset = () => { for (const name of names) form.values[name] = ""; };
  return form;
}

function client(t, fetch, { native = false, cardNameWidth = null, cardNameHeight = 70, auth = false, profile = false, events = false, perks = false } = {}) {
  const elements = Object.fromEntries([".app-screen", "[data-app-loader]", "[data-launch-loading]", "[data-launch-error]",
    "[data-retry-launch]", "[data-launch-error-title]", "[data-launch-error-message]", "[data-auth-screen]", "[data-app-version]",
    "[data-unread-count]", "[data-inbox-summary]", "[data-mark-all-read]", "#view-title", "[data-refresh-inbox]",
    "[data-notification-delete-dialog]", "[data-confirm-notification-delete]", "[data-cancel-notification-delete]",
    "[data-notification-delete-title]", "[data-notification-delete-error]", "[data-review-account]"].map((key) => [key, element()]));
  if (events) {
    for (const key of ["[data-events-list]", "[data-next-event-title]", "[data-next-event-meta]",
      "[data-directions-dialog]", "[data-directions-destination]", "[data-directions-options]", "[data-cancel-directions]"]) elements[key] = element();
    Object.defineProperty(elements["[data-events-list]"], "innerHTML", { set() { this.children = []; } });
    Object.defineProperty(elements["[data-directions-options]"], "innerHTML", { set() { this.children = []; } });
    const dialog = elements["[data-directions-dialog]"];
    dialog.showModal = () => { dialog.open = true; };
    dialog.close = () => { dialog.open = false; };
    dialog.getBoundingClientRect = () => ({ left: 20, right: 340, top: 100, bottom: 450 });
  }
  if (perks) {
    elements["[data-perks-list]"] = element();
    elements[".toast"] = element();
    Object.defineProperty(elements["[data-perks-list]"], "innerHTML", {
      get() { return this.markup || ""; },
      set(value) { this.markup = value; this.children = []; },
    });
  }
  if (auth) {
    for (const key of ["[data-auth-title]", "[data-auth-description]", "[data-auth-toggle]", "[data-auth-switch]",
      "[data-auth-switch-prompt]", "[data-verify-label]", "[data-change-identity-label]", "[data-change-identity]",
      "[data-claim-message]", "[data-signup-message]", "[data-code-message]"]) elements[key] = element();
    for (const [key, names] of [["[data-claim-form]", ["identity", "lastName"]],
      ["[data-signup-form]", ["firstName", "lastName", "email", "phone", "addressLine1", "addressLine2", "city", "state", "postalCode", "country"]], ["[data-code-form]", ["code"]]]) {
      const form = formElement(names);
      form.hidden = key !== "[data-claim-form]";
      elements[key] = form;
    }
  }
  if (profile) {
    for (const key of ["[data-profile-details]", "[data-profile-status]", "[data-email-details]", "[data-email-change-status]",
      "[data-current-email]", "[data-cancel-profile]", "[data-cancel-email-change]", "[data-resend-email-change]", ".member-summary h2",
      "[data-delete-account]", "[data-account-delete-dialog]", "[data-account-delete-status]", "[data-start-account-delete]",
      "[data-resend-account-delete]", "[data-cancel-account-delete]"]) elements[key] = element();
    elements["[data-profile-form]"] = formElement(["firstName", "lastName", "phone", "cardName", "addressLine1", "addressLine2", "city", "state", "postalCode", "country"]);
    elements["[data-profile-form]"].controls.push(elements["[data-cancel-profile]"]);
    elements["[data-name-input]"] = elements["[data-profile-form]"].elements.namedItem("cardName");
    elements["[data-email-change-form]"] = formElement(["email"]);
    elements["[data-email-verify-form]"] = formElement(["currentCode", "code"]);
    elements["[data-email-verify-form]"].controls.push(elements["[data-resend-email-change]"]);
    elements["[data-email-verify-form]"].hidden = true;
    elements["[data-account-delete-form]"] = formElement(["code"]);
    elements["[data-account-delete-form]"].hidden = true;
    elements["[data-account-delete-form]"].controls.push(elements["[data-resend-account-delete]"]);
    const accountDialog = elements["[data-account-delete-dialog]"];
    accountDialog.showModal = () => { accountDialog.open = true; };
    accountDialog.close = () => { accountDialog.open = false; accountDialog.listeners.close?.(); };
  }
  if (cardNameWidth !== null) {
    const name = element();
    const area = element();
    area.clientWidth = cardNameWidth;
    area.clientHeight = cardNameHeight;
    name.parentElement = area;
    Object.defineProperty(name, "clientWidth", { get: () => Math.floor(area.clientWidth *
      (name.classList.contains("is-stacked") ? 25 / 32 : 1)) });
    Object.defineProperty(name, "scrollWidth", { get: () => {
      const font = Number.parseFloat(name.style.fontSize || "14");
      const parts = name.classList.contains("is-stacked") ? name.textContent.split(/\s+|(?<=-)/) : [name.textContent];
      const longest = Math.max(...parts.map((word) => word.length));
      return Math.max(name.clientWidth, Math.ceil(longest * font * 0.6));
    } });
    Object.defineProperty(name, "scrollHeight", { get: () => {
      const font = Number.parseFloat(name.style.fontSize || "14");
      const lines = name.classList.contains("is-stacked") ? name.textContent.split("\n").reduce((count, line) => count +
        Math.max(1, Math.ceil(line.length * font * 0.6 / Math.max(1, name.clientWidth))), 0) : 1;
      return Math.ceil(lines * font * 1.18);
    } });
    elements[".etched-name"] = name;
    elements[".card-name-area"] = area;
  }
  const deleteDialog = elements["[data-notification-delete-dialog]"];
  deleteDialog.showModal = () => { deleteDialog.open = true; };
  deleteDialog.close = () => { deleteDialog.open = false; deleteDialog.listeners.close?.(); };
  deleteDialog.querySelector = (selector) => elements[selector] || null;
  deleteDialog.querySelectorAll = () => [elements["[data-confirm-notification-delete]"], elements["[data-cancel-notification-delete]"]];
  const targets = ["card", "perks", "events", "notifications", "concierge", "profile"];
  const nav = targets.map((target) => {
    const item = element();
    item.dataset.viewTarget = target;
    item.dataset.title = target === "notifications" ? "Inbox" : target;
    elements[`[data-view-target="${target}"]`] = item;
    return item;
  });
  const views = targets.map((target) => {
    const view = element();
    view.id = `view-${target}`;
    elements[`#view-${target}`] = view;
    return view;
  });
  const form = element();
  const fields = Object.fromEntries(["select", "textarea", "[data-request-phone]", "[data-request-status]", "button[type='submit']", "[data-feedback-details]"].map((key) => [key, element()]));
  form.querySelector = (selector) => fields[selector] || null;
  form.reset = () => { fields.select.value = ""; fields.textarea.value = ""; };
  elements[".app-screen"].children = [elements["[data-app-loader]"], elements["[data-auth-screen]"]];
  const storage = new Map([["jcm-vip-session", "saved-session"]]);
  const timers = new Set();
  const listeners = {};
  const documentListeners = {};
  const context = vm.createContext({
    AbortController, TypeError, URL, console,
    FormData: class { constructor(form) { this.values = form.values; } get(key) { return this.values[key]; } },
    localStorage: { getItem: (key) => storage.get(key), setItem: (key, value) => storage.set(key, value), removeItem: (key) => storage.delete(key) },
    navigator: { onLine: true },
    document: {
      documentElement: { dataset: {}, classList: element().classList },
      querySelector: (selector) => elements[selector] || null,
      querySelectorAll: (selector) => ({ "[data-concierge-form]": [form], "[data-view-target]": nav, ".view": views,
        ".member-summary h2": profile ? [elements[".member-summary h2"]] : [],
        "[data-request-phone]": profile ? [fields["[data-request-phone]"]] : [],
        "[data-unread-count]": [elements["[data-unread-count]"]] })[selector] || [],
      createElement: element,
      createTextNode: (textContent) => ({ textContent }),
      addEventListener: (name, listener) => { documentListeners[name] = listener; },
    },
    window: {
      location: { protocol: native ? "capacitor:" : "http:" },
      matchMedia: () => ({ matches: false, addEventListener() {} }),
      getComputedStyle: () => ({ fontSize: "14px" }),
      addEventListener: (name, listener) => { listeners[name] = listener; },
      setTimeout: (fn, delay) => { const timer = setTimeout(fn, delay); timers.add(timer); return timer; },
      clearTimeout,
    },
    fetch,
  });
  t.after(() => timers.forEach(clearTimeout));
  vm.runInContext(source, context);
  return { context, elements, storage, listeners, documentListeners, fields, form, run: (code) => vm.runInContext(code, context) };
}

function success(path) {
  return new Response(JSON.stringify(path.endsWith("/me") ? { member } : { events: [], perks: [], notifications: [] }));
}

test("clean headers cover every tab while preserving the card greeting and Help destination", (t) => {
  const c = client(t, success);
  c.run('activateView("perks", "VIP Perks")');
  assert.equal(c.elements[".app-screen"].dataset.activeView, "perks");
  assert.equal(c.elements["#view-title"].textContent, "Perks");
  assert.equal(c.elements[".app-screen"].classList.contains("is-refined"), true);
  assert.equal(c.elements["#view-perks"].classList.contains("is-active"), true);
  assert.equal(c.elements['[data-view-target="perks"]'].attributes["aria-current"], "page");
  for (const [target, title] of [["events", "Events"], ["notifications", "Inbox"], ["profile", "Profile"]]) {
    c.context.target = target;
    c.context.title = title;
    c.run('activateView(target, title)');
    assert.equal(c.elements[".app-screen"].dataset.activeView, target);
    assert.equal(c.elements["#view-title"].textContent, title);
    assert.equal(c.elements[".app-screen"].classList.contains("is-refined"), true);
  }
  assert.equal(c.elements["#view-perks"].classList.contains("is-active"), false);
  assert.equal(c.elements['[data-view-target="perks"]'].attributes["aria-current"], undefined);
  c.run('activateView("card", "Card")');
  assert.equal(c.elements[".app-screen"].classList.contains("is-refined"), true);
  assert.equal(c.elements["#view-title"].textContent, "Hi, VIP!");
  c.run('activateView("concierge", "Concierge")');
  assert.equal(c.elements[".app-screen"].classList.contains("is-refined"), true);
  assert.equal(c.elements["#view-title"].textContent, "Help");
  assert.equal(c.elements["#view-concierge"].classList.contains("is-active"), true);
  assert.equal(c.elements['[data-view-target="concierge"]'].attributes["aria-current"], "page");
});

test("member pages omit the header logo while keeping the splash and VIP card artwork", async () => {
  const page = load(await readFile(new URL("../index.html", import.meta.url), "utf8"));
  assert.equal(page(".app-header, .brand-logo").length, 0);
  assert.equal(page("[data-launch-loading] .loader-logo").length, 1);
  assert.equal(page(".card-art").length || page('img[alt="Just Call Moe VIP Card"]').length, 1);
  assert.equal(page("[data-directions-dialog]").attr("aria-labelledby"), "directions-heading");
});

test("signup and profile label mailing addresses as optional and never require mailing fields", async () => {
  const page = load(await readFile(new URL("../index.html", import.meta.url), "utf8"));
  const signup = page("[data-signup-form]");
  assert.deepEqual(signup.find("[required]").map((_, input) => page(input).attr("name")).get(), ["firstName", "lastName", "email"]);
  const optionalAddress = signup.find(".signup-mailing-address");
  assert.match(optionalAddress.find("summary").text(), /Mailing address \(optional\)/);
  assert.equal(optionalAddress.is("[open]"), false);
  assert.equal(optionalAddress.find("input").length, 6);
  assert.equal(optionalAddress.find("input[required]").length, 0);
  assert.equal(signup.find('[name="country"]').attr("value") ?? "", "");
  const profile = page("[data-profile-form] .signup-address");
  assert.equal(profile.find("legend").text(), "Mailing address (optional)");
  assert.equal(profile.find("input[required]").length, 0);
});

test("perks keep long titles separate from actions and omit unconfigured filler", (t) => {
  const c = client(t, success, { perks: true });
  c.context.perks = [{ title: "Get a FREE Vehicle Registration Holder", description: "  ", note: "", icon: "gift",
    actionUrl: "https://example.com/registration-holder", buttonLabel: "Get Yours Here" }];
  c.run("renderPerks(perks)");
  const [card] = c.elements["[data-perks-list]"].children;
  const [, copy, action] = card.children;
  assert.equal(copy.className, "perk-copy");
  assert.equal(copy.children.length, 1);
  assert.equal(copy.children[0].textContent, "Get a FREE Vehicle Registration Holder");
  assert.equal(action.className, "perk-action");
  assert.equal(action.children[0].textContent, "Get Yours Here");
  assert.equal(action.children[1].attributes["data-lucide"], "arrow-up-right");
  assert.equal(action.children[1].attributes["aria-hidden"], "true");
  assert.equal(action.href, "https://example.com/registration-holder");
  assert.equal(action.target, "_blank");
  assert.equal(action.rel, "noopener");
});

test("perks retain configured copy, notes, message actions and empty/error states", (t) => {
  const c = client(t, success, { perks: true });
  c.context.perks = [{ title: "Community access", description: "Your members-only community.", note: "Members-only access",
    buttonLabel: "Details", actionMessage: "Contact the VIP desk to join." }];
  c.run("renderPerks(perks)");
  const list = c.elements["[data-perks-list]"];
  const [, copy, button] = list.children[0].children;
  assert.deepEqual(copy.children.map((item) => item.textContent), ["Community access", "Your members-only community.", "Members-only access"]);
  assert.equal(button.className, "perk-action");
  assert.equal(button.type, "button");
  assert.equal(button.children[0].textContent, "Details");
  button.listeners.click();
  assert.equal(c.elements[".toast"].textContent, "Contact the VIP desk to join.");
  c.run("renderPerks([])");
  assert.equal(list.children.length, 1);
  assert.match(list.children[0].innerHTML, /No perks published/);
  c.run("renderPerksUnavailable()");
  assert.match(list.innerHTML, /Perks temporarily unavailable/);
});

test("email perks keep their draft URL and use the native email handoff without a new browser tab", (t) => {
  const c = client(t, success, { perks: true, native: true });
  const href = "mailto:vip@example.com?subject=VIP%20request&body=Hello%0D%0AVIP%20team";
  c.context.perks = [{ title: "Contact us", actionUrl: href, buttonLabel: "Email the team" }];
  c.context.posted = [];
  c.run('window.webkit = { messageHandlers: { externalLink: { postMessage: (url) => posted.push(url) } } }; renderPerks(perks)');
  const action = c.elements["[data-perks-list]"].children[0].children[2];
  assert.equal(action.href, href);
  assert.equal(action.target, undefined);
  assert.equal(action.children[1].attributes["data-lucide"], "mail");
  let prevented = false;
  action.listeners.click({ preventDefault() { prevented = true; } });
  assert.equal(prevented, true);
  assert.deepEqual([...c.context.posted], [href]);
});

test("lighter event actions preserve external links and unavailable-link states", (t) => {
  const c = client(t, success, { events: true });
  c.context.events = [
    { id: "linked", title: "VIP night", eventUrl: "https://example.com/event" },
    { id: "pending", title: "More details soon" },
  ];
  c.run("renderEvents(events)");
  const cards = c.elements["[data-events-list]"].children;
  const actions = cards.map((card) => card.children[0].children.at(-1).children[0]);
  const link = actions.find((action) => action.href);
  assert.equal(link.href, "https://example.com/event");
  assert.equal(link.target, "_blank");
  assert.equal(link.rel, "noopener");
  assert.equal(link.children[0].textContent, "View event");
  assert.equal(link.children[1].attributes["data-lucide"], "arrow-up-right");
  assert.equal(link.children[1].attributes["aria-hidden"], "true");
  const pending = actions.find((action) => action.disabled);
  assert.equal(pending.textContent, "Event link coming soon");
});

test("event directions offer all map providers with correctly encoded destinations on web and iPhone", (t) => {
  for (const native of [false, true]) {
    const c = client(t, success, { events: true, native });
    const destination = "101 Main St #2 & A+B, Orlando, FL";
    c.context.events = [{ id: "maps", title: "VIP night", address: destination, location: "Moe's venue", city: "Orlando" }];
    c.context.posted = [];
    c.run('window.webkit = { messageHandlers: { externalLink: { postMessage: (url) => posted.push(url) } } }; renderEvents(events)');
    const details = c.elements["[data-events-list]"].children[0].children[0].children.at(-2);
    const button = details.children[0];
    assert.equal(button.type, "button");
    assert.equal(button.attributes["aria-haspopup"], "dialog");
    assert.equal(button.children[0].textContent, "Directions");
    for (const [index, host, parameter, label] of [[0, "maps.apple.com", "daddr", "Apple Maps"],
      [1, "www.google.com", "destination", "Google Maps"], [2, "waze.com", "q", "Waze"]]) {
      button.listeners.click();
      assert.equal(c.elements["[data-directions-dialog]"].open, true);
      assert.equal(c.elements["[data-directions-destination]"].textContent, destination);
      const options = c.elements["[data-directions-options]"].children;
      assert.equal(options.length, 3);
      const link = options[index];
      const url = new URL(link.href);
      assert.equal(url.hostname, host);
      assert.equal(url.protocol, "https:");
      assert.equal(url.searchParams.get(parameter), destination);
      assert.equal(link.children[1].textContent, label);
      assert.equal(link.target, "_blank");
      assert.equal(link.rel, "noopener");
      if (index === 1) assert.equal(url.searchParams.get("api"), "1");
      if (index === 2) assert.equal(url.searchParams.get("navigate"), "yes");
      let prevented = false;
      link.listeners.click({ preventDefault() { prevented = true; } });
      assert.equal(prevented, native);
      assert.equal(c.elements["[data-directions-dialog]"].open, false);
      if (native) assert.equal(c.context.posted.at(-1), url.href);
    }
    assert.equal(c.context.posted.length, native ? 3 : 0);
  }
});

test("directions fall back to venue and city, refresh destinations, and support cancellation", (t) => {
  const c = client(t, success, { events: true });
  c.run('renderEvents([{location: "Moe Hall", city: "Orlando", address: "  "}, {title: "TBD"}])');
  const cards = c.elements["[data-events-list]"].children;
  cards[0].children[0].children.at(-2).children[0].listeners.click();
  const dialog = c.elements["[data-directions-dialog]"];
  assert.equal(dialog.open, true);
  assert.equal(c.elements["[data-directions-destination]"].textContent, "Moe Hall, Orlando");
  assert.equal(cards[1].children[0].children.at(-2).children.length, 0);
  c.elements["[data-cancel-directions]"].listeners.click();
  assert.equal(dialog.open, false);
  c.run('showDirections("New venue, Tampa")');
  assert.equal(c.elements["[data-directions-options]"].children.length, 3);
  assert.equal(new URL(c.elements["[data-directions-options]"].children[0].href).searchParams.get("daddr"), "New venue, Tampa");
  dialog.listeners.click({ target: dialog, clientX: 25, clientY: 120 });
  assert.equal(dialog.open, true);
  dialog.listeners.click({ target: dialog, clientX: 5, clientY: 120 });
  assert.equal(dialog.open, false);
  c.run('showDirections("New venue"); activateView("profile", "Profile")');
  assert.equal(dialog.open, false);
  c.run('showDirections("New venue"); resetMemberAuth()');
  assert.equal(dialog.open, false);
  c.run('showDirections("  ")');
  assert.equal(dialog.open, false);
});

test("events expire from both the list and home card while the app stays open", (t) => {
  const c = client(t, success, { events: true });
  c.context.now = Date.parse("2026-11-01T22:00:00Z");
  c.context.scheduled = [];
  c.run("Date.now = () => now; window.setTimeout = (callback, delay) => scheduled.push({ callback, delay })");
  c.context.events = [
    { id: "later", title: "Later Event", sortAt: "2026-11-03T22:00:00Z", expiresAt: "2026-11-04T01:00:00Z" },
    { id: "past", title: "Past Event", expiresAt: "2026-11-01T22:00:00Z" },
    { id: "today", title: "Tonight", sortAt: "2026-11-01T23:00:00Z", expiresAt: "2026-11-02T01:00:00Z" },
  ];
  c.run("renderEvents(events)");
  const list = c.elements["[data-events-list]"];
  const next = c.elements["[data-next-event-title]"];
  assert.equal(list.children.length, 2);
  assert.equal(next.textContent, "Tonight");
  assert.equal(list.children[0].children[0].children[1].textContent, "Tonight");
  assert.equal(c.context.scheduled.at(-1).delay, 3 * 60 * 60 * 1000 + 10);
  c.context.now = Date.parse("2026-11-02T01:00:01Z");
  c.context.scheduled.at(-1).callback();
  assert.equal(list.children.length, 1);
  assert.equal(next.textContent, "Later Event");
  c.context.now = Date.parse("2026-11-04T01:00:01Z");
  c.context.scheduled.at(-1).callback();
  assert.equal(list.children.length, 1);
  assert.match(list.children[0].innerHTML, /No upcoming invites/);
  assert.equal(next.textContent, "No upcoming invites");
  assert.equal(c.run("parseEventDate({dateLabel: 'Oct 30, 2025'})"), null);
});

test("event expiration timers are bounded and TBD events do not schedule a timer", (t) => {
  const c = client(t, success, { events: true });
  c.context.scheduled = [];
  c.run("window.setTimeout = (callback, delay) => scheduled.push({ callback, delay }); renderEvents([{title: 'TBD'}])");
  assert.equal(c.context.scheduled.length, 0);
  assert.equal(c.elements["[data-next-event-title]"].textContent, "TBD");
  c.run("renderEvents([{title: 'Far future', expiresAt: '2099-01-01T00:00:00Z'}])");
  assert.equal(c.context.scheduled[0].delay, 2147483647);
});

test("returning to the app removes expired cached events offline and refreshes after reconnecting", async (t) => {
  let offline = true;
  let requests = 0;
  const c = client(t, async (path) => {
    if (path !== "/api/events") return success(path);
    requests++;
    if (offline) throw new TypeError("Offline");
    return new Response(JSON.stringify({ events: [{ title: "New Event", expiresAt: "2026-11-05T01:00:00Z" }] }));
  }, { events: true });
  c.context.now = Date.parse("2026-11-01T22:00:00Z");
  c.run("Date.now = () => now; betaApiReady = true; renderEvents([{title: 'Ends soon', expiresAt: '2026-11-02T01:00:00Z'}, {title: 'Still upcoming', expiresAt: '2026-11-04T01:00:00Z'}])");
  c.context.document.hidden = true;
  c.documentListeners.visibilitychange();
  assert.equal(requests, 0);
  c.context.now = Date.parse("2026-11-02T05:00:00Z");
  c.context.document.hidden = false;
  c.documentListeners.visibilitychange();
  c.listeners.focus();
  await c.run("eventsRequest");
  assert.equal(requests, 1);
  assert.equal(c.elements["[data-next-event-title]"].textContent, "Still upcoming");
  assert.equal(c.elements["[data-events-list]"].children.length, 1);
  offline = false;
  c.listeners.focus();
  await c.run("eventsRequest");
  assert.equal(requests, 2);
  assert.equal(c.elements["[data-next-event-title]"].textContent, "New Event");
});

const submitAuth = (form) => form.listeners.submit({ currentTarget: form, preventDefault() {} });
const profileMember = { ...member, firstName: "Avery", lastName: "Mitchell", cardName: member.name, phone: "4075550188",
  addressLine1: "123 Example Street", addressLine2: "Apt 4B", city: "Orlando", state: "FL", postalCode: "32801", country: "United States" };

test("review sign-in uses the existing code form with clear sample-account labeling, without claiming an email was sent", async (t) => {
  const review = { ...profileMember, id: "review_sample", name: "Apple Review", isReviewAccount: true };
  const c = client(t, async (path) => {
    if (path === "/api/claim/start") return new Response(JSON.stringify({ claimToken: "review-claim", reviewAccount: true, email: { status: "review" } }));
    if (path === "/api/claim/verify") return new Response(JSON.stringify({ member: review, sessionToken: "review-session" }));
    return success(path);
  }, { auth: true });
  c.run("betaApiReady = true");
  const form = c.elements["[data-claim-form]"];
  form.values = { identity: "reviewer@moevip.example", lastName: "Review" };
  await submitAuth(form);
  assert.equal(c.elements["[data-code-form]"].hidden, false);
  assert.match(c.elements["[data-code-message]"].textContent, /review notes/);
  assert.match(c.elements["[data-code-message]"].textContent, /No email is sent/);
  c.elements["[data-code-form]"].values.code = "836291";
  await submitAuth(c.elements["[data-code-form]"]);
  assert.equal(c.elements["[data-review-account]"].hidden, false);
  assert.equal(c.storage.get("jcm-vip-session"), "review-session");
  c.run("resetMemberAuth()");
  assert.equal(c.elements["[data-review-account]"].hidden, true);
});

test("review help requests are saved without a false email-delivery confirmation", async (t) => {
  const c = client(t, async (path) => path === "/api/requests"
    ? new Response(JSON.stringify({ email: { status: "review" } })) : success(path));
  c.context.member = { ...member, isReviewAccount: true };
  c.run("betaApiReady = true; applyMember(member, { announce: false })");
  c.fields.select.value = "Other";
  c.fields.textarea.value = "Sample request";
  c.fields["[data-request-phone]"].value = "4075550100";
  await c.form.listeners.submit({ preventDefault() {} });
  assert.match(c.fields["[data-request-status]"].textContent, /No email was sent/);
  assert.equal(c.fields.textarea.value, "");
});

test("review email changes and deletion prompts refer to the review code, never an outgoing email", async (t) => {
  const c = client(t, async (path) => {
    if (path === "/api/profile/email/start") return new Response(JSON.stringify({ changeToken: "review-change", reviewAccount: true }));
    if (path === "/api/profile/delete/start") return new Response(JSON.stringify({ deleteToken: "review-delete", reviewAccount: true }));
    return success(path);
  }, { profile: true });
  c.context.member = { ...profileMember, isReviewAccount: true };
  c.run("betaApiReady = true; applyMember(member, { announce: false })");
  c.elements["[data-email-change-form]"].values.email = "changed@moevip.example";
  await submitAuth(c.elements["[data-email-change-form]"]);
  assert.match(c.elements["[data-email-change-status]"].textContent, /review notes in both fields/);
  await c.elements["[data-start-account-delete]"].listeners.click();
  assert.match(c.elements["[data-account-delete-status]"].textContent, /code from the review notes/);
  assert.match(c.elements["[data-account-delete-status]"].textContent, /No email was sent/);
});

test("account deletion opens a confirmation, supports resends, and clears sign-in and push data only after confirmed success", async (t) => {
  const calls = [];
  let sends = 0;
  let wrong = true;
  const c = client(t, async (path, options) => {
    if (path === "/api/profile/delete/start") {
      calls.push({ path, method: options.method });
      return new Response(JSON.stringify({ deleteToken: `deletion-${++sends}`, destination: "av***@example.com" }));
    }
    if (path === "/api/profile" && options.method === "DELETE") {
      calls.push({ path, method: options.method, body: JSON.parse(options.body) });
      return new Response(JSON.stringify(wrong ? { message: "That deletion code did not match." } : { ok: true }), { status: wrong ? 400 : 200 });
    }
    return success(path);
  }, { profile: true, auth: true });
  c.context.member = profileMember;
  c.run("betaApiReady = true; applyMember(member, { announce: false })");
  c.storage.set("jcm-vip-push-token", "saved-push");
  const click = (selector) => c.elements[selector].listeners.click();
  click("[data-delete-account]");
  assert.equal(c.elements["[data-account-delete-dialog]"].open, true);
  assert.equal(c.elements["[data-cancel-account-delete]"].focused, true);
  assert.equal(calls.length, 0);
  click("[data-cancel-account-delete]");
  assert.equal(c.elements["[data-account-delete-dialog]"].open, false);
  assert.equal(c.run("activeMember.id"), member.id);
  click("[data-delete-account]");
  await click("[data-start-account-delete]");
  const form = c.elements["[data-account-delete-form]"];
  assert.equal(form.hidden, false);
  assert.equal(c.storage.get("jcm-vip-session"), "saved-session");
  form.values.code = "wrong";
  await submitAuth(form);
  assert.match(c.elements["[data-account-delete-status]"].textContent, /did not match/);
  assert.equal(c.run("activeMember.id"), member.id);
  assert.equal(c.storage.get("jcm-vip-push-token"), "saved-push");
  await click("[data-resend-account-delete]");
  assert.equal(sends, 2);
  assert.equal(form.values.code, "");
  wrong = false;
  form.values.code = "246810";
  await submitAuth(form);
  assert.deepEqual(calls.at(-1).body, { deleteToken: "deletion-2", code: "246810" });
  assert.equal(c.run("activeMember"), null);
  assert.equal(c.storage.get("jcm-vip-session"), undefined);
  assert.equal(c.storage.get("jcm-vip-push-token"), undefined);
  assert.equal(c.run("pendingAccountDeletion"), null);
  assert.equal(c.elements["[data-account-delete-dialog]"].open, false);
  assert.equal(c.elements["[data-claim-form]"].hidden, false);
  assert.match(c.elements["[data-claim-message]"].textContent, /have been deleted/);
});

test("failed deletion emails and unconfirmed deletion responses preserve the account", async (t) => {
  let failEmail = true;
  const c = client(t, async (path) => {
    if (path === "/api/profile/delete/start") return new Response(JSON.stringify(failEmail ? { message: "Email failed. Your account has not been deleted." } :
      { deleteToken: "pending", destination: "av***@example.com" }), { status: failEmail ? 502 : 200 });
    if (path === "/api/profile") return new Response(JSON.stringify({}));
    return success(path);
  }, { profile: true });
  c.context.member = profileMember;
  c.run("betaApiReady = true; applyMember(member, { announce: false })");
  c.elements["[data-delete-account]"].listeners.click();
  await c.elements["[data-start-account-delete]"].listeners.click();
  assert.equal(c.run("pendingAccountDeletion"), null);
  assert.equal(c.elements["[data-account-delete-form]"].hidden, true);
  assert.match(c.elements["[data-account-delete-status]"].textContent, /not been deleted/);
  failEmail = false;
  await c.elements["[data-start-account-delete]"].listeners.click();
  await submitAuth(c.elements["[data-account-delete-form]"]);
  assert.equal(c.run("activeMember.id"), member.id);
  assert.equal(c.storage.get("jcm-vip-session"), "saved-session");
  assert.match(c.elements["[data-account-delete-status]"].textContent, /could not be confirmed/);
});

test("account deletion blocks duplicate requests and ignores late responses after a different login", async (t) => {
  let release;
  let count = 0;
  const c = client(t, async (path) => {
    if (path === "/api/profile") {
      count += 1;
      await new Promise((resolve) => { release = resolve; });
      return new Response(JSON.stringify({ ok: true }));
    }
    return success(path);
  }, { profile: true });
  c.context.member = profileMember;
  c.run('betaApiReady = true; applyMember(member, { announce: false }); pendingAccountDeletion = "pending"');
  const form = c.elements["[data-account-delete-form]"];
  const pending = submitAuth(form);
  await submitAuth(form);
  assert.equal(count, 1);
  let canceled = false;
  c.elements["[data-account-delete-dialog]"].listeners.cancel({ preventDefault() { canceled = true; } });
  assert.equal(canceled, true);
  c.run('resetMemberAuth(); applyMember({ ...member, id: "other-member" }, { announce: false }); storeMemberSession("other-session")');
  release();
  await pending;
  assert.equal(c.run("activeMember.id"), "other-member");
  assert.equal(c.storage.get("jcm-vip-session"), "other-session");
});

test("personal details populate, save only editable fields, and refresh the card, name, and help phone", async (t) => {
  const calls = [];
  const updated = { ...profileMember, firstName: "Taylor", name: "Taylor Mitchell", cardName: "Taylor Mitchell", phone: "4075550123" };
  const c = client(t, async (path, options) => {
    if (path === "/api/profile") {
      calls.push(JSON.parse(options.body));
      return new Response(JSON.stringify({ member: updated }));
    }
    return success(path);
  }, { profile: true });
  c.context.member = profileMember;
  c.run("betaApiReady = true; applyMember(member, { announce: false })");
  const form = c.elements["[data-profile-form]"];
  assert.equal(form.values.firstName, "Avery");
  assert.equal(form.values.addressLine2, "Apt 4B");
  assert.equal(c.elements["[data-current-email]"].textContent, member.email);
  assert.equal(c.fields["[data-request-phone]"].value, profileMember.phone);
  form.values.firstName = "Taylor";
  form.values.phone = updated.phone;
  form.listeners.input();
  await submitAuth(form);
  assert.equal(calls[0].firstName, "Taylor");
  assert.equal(calls[0].addressLine1, profileMember.addressLine1);
  assert.equal(calls[0].email, undefined);
  assert.equal(calls[0].id, undefined);
  assert.equal(c.run("activeMember.name"), updated.name);
  assert.equal(form.values.cardName, updated.cardName);
  assert.equal(c.run("profileDirty"), false);
  assert.equal(c.elements["[data-profile-details]"].open, false);
  assert.equal(c.fields["[data-request-phone]"].value, updated.phone);
  assert.match(c.elements["[data-profile-status]"].textContent, /saved/);
});

test("failed profile saves preserve drafts, while Cancel restores the persisted details", async (t) => {
  const c = client(t, async (path) => path === "/api/profile" ? new Response(JSON.stringify({ message: "Phone already in use." }), { status: 409 }) : success(path), { profile: true });
  c.context.member = { ...profileMember, cardName: "Captain Moe" };
  c.run("betaApiReady = true; applyMember(member, { announce: false })");
  const form = c.elements["[data-profile-form]"];
  form.values.firstName = "Unsaved";
  form.values.cardName = "Draft Card Name";
  form.listeners.input();
  await submitAuth(form);
  assert.equal(c.run("activeMember.firstName"), "Avery");
  assert.equal(form.values.firstName, "Unsaved");
  assert.match(c.elements["[data-profile-status]"].textContent, /already in use/);
  assert.equal(c.run("accountBusy"), false);
  c.elements["[data-cancel-profile]"].listeners.click();
  assert.equal(form.values.firstName, "Avery");
  assert.equal(form.values.cardName, "Captain Moe");
  assert.equal(c.elements[".member-summary h2"].textContent, profileMember.name);
  assert.equal(c.run("profileDirty"), false);
});

test("email changes wait for verification, support resends, rotate the token, and preserve unsaved personal edits", async (t) => {
  const calls = [];
  let sends = 0;
  let wrongCode = true;
  const c = client(t, async (path, options) => {
    if (path.startsWith("/api/profile/email")) calls.push({ path, body: JSON.parse(options.body) });
    if (path.endsWith("/email/start")) return new Response(JSON.stringify({ changeToken: `change-${++sends}`, destination: "ne***@example.com" }));
    if (path.endsWith("/email/verify")) return new Response(JSON.stringify(wrongCode ? { message: "That code did not match." } :
      { member: { ...profileMember, email: "new@example.com" }, sessionToken: "rotated-session" }), { status: wrongCode ? 400 : 200 });
    return success(path);
  }, { profile: true });
  c.context.member = profileMember;
  c.run("betaApiReady = true; applyMember(member, { announce: false })");
  const email = c.elements["[data-email-change-form]"];
  const verify = c.elements["[data-email-verify-form]"];
  email.values.email = "new@example.com";
  await submitAuth(email);
  assert.equal(c.run("activeMember.email"), profileMember.email);
  assert.equal(email.hidden, true);
  assert.equal(verify.hidden, false);
  verify.values.code = "000000";
  await submitAuth(verify);
  assert.match(c.elements["[data-email-change-status]"].textContent, /did not match/);
  await c.elements["[data-resend-email-change]"].listeners.click({ preventDefault() {} });
  assert.equal(sends, 2);
  const form = c.elements["[data-profile-form]"];
  form.values.firstName = "Unsaved";
  form.values.cardName = "Unsaved Card";
  form.listeners.input();
  wrongCode = false;
  verify.values.currentCode = "246810";
  verify.values.code = "246810";
  await submitAuth(verify);
  assert.equal(calls.at(-1).body.changeToken, "change-2");
  assert.equal(calls.at(-1).body.currentCode, "246810");
  assert.equal(c.run("activeMember.email"), "new@example.com");
  assert.equal(c.storage.get("jcm-vip-session"), "rotated-session");
  assert.equal(form.values.firstName, "Unsaved");
  assert.equal(form.values.cardName, "Unsaved Card");
  assert.equal(c.elements["[data-current-email]"].textContent, "new@example.com");
  assert.equal(verify.hidden, true);
  assert.equal(email.hidden, false);
  assert.equal(c.run("pendingEmailChange"), null);
});

test("canceling an email change keeps the old email, and failed code sends cannot change it", async (t) => {
  let fail = false;
  const calls = [];
  const c = client(t, async (path, options) => {
    if (path.startsWith("/api/profile/email")) {
      calls.push({ path, method: options.method, body: JSON.parse(options.body) });
      if (fail) return new Response(JSON.stringify({ message: "Email could not be sent." }), { status: 502 });
      return new Response(JSON.stringify({ changeToken: "pending", destination: "ne***@example.com", ok: true }));
    }
    return success(path);
  }, { profile: true });
  c.context.member = profileMember;
  c.run("betaApiReady = true; applyMember(member, { announce: false })");
  const email = c.elements["[data-email-change-form]"];
  email.values.email = "new@example.com";
  await submitAuth(email);
  await c.elements["[data-cancel-email-change]"].listeners.click();
  assert.equal(calls.at(-1).method, "DELETE");
  assert.equal(calls.at(-1).body.changeToken, "pending");
  assert.equal(c.run("activeMember.email"), profileMember.email);
  assert.equal(c.run("pendingEmailChange"), null);
  fail = true;
  email.values.email = "new@example.com";
  await submitAuth(email);
  assert.equal(c.run("pendingEmailChange"), null);
  assert.equal(c.elements["[data-email-verify-form]"].hidden, true);
  assert.equal(c.run("activeMember.email"), profileMember.email);
});

test("late profile or email responses cannot resurrect a logged-out account and duplicate submits are ignored", async (t) => {
  for (const emailChange of [false, true]) {
    let release;
    let calls = 0;
    const c = client(t, async (path) => {
      if (path === "/api/profile" || path.endsWith("/email/verify")) {
        calls += 1;
        await new Promise((resolve) => { release = resolve; });
        return new Response(JSON.stringify({ member: { ...profileMember, email: "new@example.com" }, sessionToken: "must-not-save" }));
      }
      return success(path);
    }, { profile: true });
    c.context.member = profileMember;
    c.run("betaApiReady = true; applyMember(member, { announce: false })");
    if (emailChange) c.run('pendingEmailChange = "pending"');
    const form = c.elements[emailChange ? "[data-email-verify-form]" : "[data-profile-form]"];
    const pending = submitAuth(form);
    await submitAuth(form);
    assert.equal(calls, 1);
    c.run("resetMemberAuth()");
    release();
    await pending;
    assert.equal(c.run("activeMember"), null);
    assert.equal(c.storage.get("jcm-vip-session"), undefined);
    assert.equal(c.run("pendingEmailChange"), null);
    assert.equal(c.run("accountBusy"), false);
  }
});

test("existing members keep email and last-name sign-in; offline signup cannot proceed", async (t) => {
  const calls = [];
  const c = client(t, async (path, options) => {
    calls.push({ path, body: JSON.parse(options.body) });
    if (path === "/api/claim/start") return new Response(JSON.stringify({ claimToken: "existing-claim", destination: "av***@example.com", email: { status: "sent" } }));
    return success(path);
  }, { auth: true });
  c.run('setAuthMode("signup")');
  await submitAuth(c.elements["[data-signup-form]"]);
  assert.equal(calls.length, 0);
  assert.match(c.elements["[data-signup-message]"].textContent, /temporarily unavailable/);
  c.run('betaApiReady = true; setAuthMode("signin")');
  const claim = c.elements["[data-claim-form]"];
  claim.values = { identity: "AVERY@example.com", lastName: "MITCHELL" };
  await submitAuth(claim);
  assert.deepEqual(calls[0], { path: "/api/claim/start", body: claim.values });
  assert.equal(c.elements["[data-code-form]"].hidden, false);
  assert.equal(c.elements["[data-verify-label]"].textContent, "Open VIP Portal");
  c.elements["[data-change-identity]"].listeners.click();
  assert.equal(claim.hidden, false);
  assert.equal(claim.values.identity, "AVERY@example.com");
});

test("sign-up without optional contact details verifies email, saves the session, and resets to sign-in on logout", async (t) => {
  const calls = [];
  let wrongCode = true;
  const c = client(t, async (path, options) => {
    calls.push({ path, body: options.body ? JSON.parse(options.body) : null });
    if (path === "/api/signup/start") return new Response(JSON.stringify({ claimToken: "new-claim", destination: "ne***@example.com", email: { status: "sent" } }));
    if (path === "/api/claim/verify") return new Response(JSON.stringify(wrongCode ? { message: "That code did not match." } :
      { member, sessionToken: "new-session", createdAccount: true }), { status: wrongCode ? 400 : 200 });
    return success(path);
  }, { auth: true });
  c.run('betaApiReady = true; setAuthMode("signup")');
  const signup = c.elements["[data-signup-form]"];
  const code = c.elements["[data-code-form]"];
  assert.equal(signup.hidden, false);
  assert.equal(c.elements["[data-claim-form]"].hidden, true);
  assert.equal(c.elements["[data-auth-title]"].textContent, "Join Moe VIP");
  signup.values = { firstName: "New", lastName: "Member", email: "new@example.com", phone: "",
    addressLine1: "", addressLine2: "", city: "", state: "", postalCode: "", country: "" };
  await submitAuth(signup);
  assert.equal(calls[0].path, "/api/signup/start");
  assert.deepEqual(calls[0].body, signup.values);
  assert.equal(signup.hidden, true);
  assert.equal(code.hidden, false);
  assert.equal(c.elements["[data-auth-switch]"].hidden, true);
  assert.equal(c.elements["[data-verify-label]"].textContent, "Create My VIP Account");
  code.values.code = "000000";
  await submitAuth(code);
  assert.match(c.elements["[data-code-message]"].textContent, /did not match/);
  assert.equal(code.hidden, false);
  assert.equal(c.run("activeMember"), null);
  wrongCode = false;
  code.values.code = "246810";
  await submitAuth(code);
  assert.equal(c.run("activeMember.id"), member.id);
  assert.equal(c.storage.get("jcm-vip-session"), "new-session");
  assert.equal(c.elements["[data-auth-screen]"].hidden, true);
  c.run("resetMemberAuth()");
  assert.equal(signup.hidden, true);
  assert.equal(c.elements["[data-claim-form]"].hidden, false);
  assert.equal(c.elements["[data-auth-toggle]"].textContent, "Sign up");
});

test("sign-up failures preserve entered details and never offer verification without a sent email", async (t) => {
  for (const response of [new Response(JSON.stringify({ message: "Sign in instead." }), { status: 409 }),
    new Response(JSON.stringify({ message: "Wait 15 minutes." }), { status: 429 }),
    new Response(JSON.stringify({ claimToken: "invalid", email: { status: "not_configured" } }))]) {
    const c = client(t, async () => response, { auth: true });
    c.run('betaApiReady = true; setAuthMode("signup")');
    const signup = c.elements["[data-signup-form]"];
    signup.values = { firstName: "New", lastName: "Member", email: "new@example.com", phone: "",
      addressLine1: "123 Example Street", addressLine2: "Apt 4B", city: "Orlando", state: "FL", postalCode: "32801", country: "United States" };
    await submitAuth(signup);
    assert.equal(signup.hidden, false);
    assert.equal(signup.values.email, "new@example.com");
    assert.equal(c.elements["[data-code-form]"].hidden, true);
    assert.equal(c.run("pendingClaim"), null);
    assert.equal(c.elements["[data-auth-toggle]"].disabled, false);
  }
});

test("auth requests block double submits and mode changes; editing sign-up details preserves fields", async (t) => {
  let release;
  let sends = 0;
  const c = client(t, async () => {
    sends += 1;
    await new Promise((resolve) => { release = resolve; });
    return new Response(JSON.stringify({ claimToken: "claim", devCode: "246810", destination: "ne***@example.com" }));
  }, { auth: true });
  c.run('betaApiReady = true; setAuthMode("signup")');
  const signup = c.elements["[data-signup-form]"];
  signup.values.email = "new@example.com";
  const pending = submitAuth(signup);
  await submitAuth(signup);
  c.run('setAuthMode("signin")');
  assert.equal(c.run("authMode"), "signup");
  assert.equal(c.elements["[data-auth-toggle]"].disabled, true);
  assert.equal(sends, 1);
  release();
  await pending;
  c.elements["[data-change-identity]"].listeners.click();
  assert.equal(signup.hidden, false);
  assert.equal(signup.values.email, "new@example.com");
  assert.equal(c.run("pendingClaim"), null);
  assert.equal(c.elements["[data-code-form]"].hidden, true);
  c.elements["[data-auth-toggle]"].listeners.click();
  assert.equal(c.elements["[data-claim-form]"].hidden, false);
  assert.equal(c.elements["[data-auth-title]"].textContent, "Claim Your VIP Card");
});

test("card names stack only when too wide and retain every character within the available space", (t) => {
  const c = client(t, success, { cardNameWidth: 120 });
  const name = c.elements[".etched-name"];
  const area = c.elements[".card-name-area"];
  for (const fullName of ["Josh Fowler", "Alexandria Catherine Montgomery-Sutherland", "W".repeat(200), ""]) {
    c.context.fullName = fullName;
    c.run("updateMemberName(fullName)");
    assert.equal(name.textContent.replace(/\s+/g, " "), fullName || "VIP Member");
    assert.ok(name.scrollWidth <= name.clientWidth);
    assert.ok(name.scrollHeight <= area.clientHeight);
  }
  for (const fullName of ["Josh Fowler", "Avery Mitchell", "VIP Member"]) {
    c.context.fullName = fullName;
    c.run("updateMemberName(fullName)");
    assert.equal(name.textContent, fullName);
    assert.equal(name.classList.contains("is-stacked"), false);
    assert.equal(name.style.fontSize, "");
  }
  c.run('updateMemberName("Alexandria Catherine Montgomery-Sutherland")');
  assert.equal(name.classList.contains("is-stacked"), true);
  assert.equal(name.textContent, "Alexandria Catherine\nMontgomery-Sutherland");
});

test("stacked names preserve known compound surnames, custom names, and single-word names", (t) => {
  const c = client(t, success, { cardNameWidth: 120 });
  c.run('activeMember = { firstName: "Juan Carlos", lastName: "de la Cruz" }');
  c.run('updateMemberName("Juan Carlos de la Cruz")');
  assert.equal(c.elements[".etched-name"].textContent, "Juan Carlos\nde la Cruz");
  c.run('updateMemberName("Captain Moe")');
  assert.equal(c.elements[".etched-name"].textContent, "Captain Moe");
  c.run('updateMemberName("Prince")');
  assert.equal(c.elements[".etched-name"].textContent, "Prince");
});

test("stacked names shrink for height even when both lines fit horizontally", (t) => {
  const c = client(t, success, { cardNameWidth: 90, cardNameHeight: 25 });
  c.run('updateMemberName("Josh Fowler")');
  const name = c.elements[".etched-name"];
  assert.equal(name.textContent, "Josh\nFowler");
  assert.ok(Number.parseFloat(name.style.fontSize) < 14);
  assert.ok(name.scrollHeight <= 25);
  assert.ok(name.scrollWidth <= name.clientWidth);
});

test("card names refit after hidden profile edits, returning to Card, and container resizing", (t) => {
  const c = client(t, success, { cardNameWidth: 0 });
  const name = c.elements[".etched-name"];
  const area = c.elements[".card-name-area"];
  c.run('updateMemberName("Alexandria Catherine Montgomery-Sutherland")');
  assert.equal(name.style.fontSize, "");
  assert.equal(name.classList.contains("is-stacked"), false);
  area.clientWidth = 200;
  c.run('activateView("card", "Card")');
  assert.equal(name.classList.contains("is-stacked"), true);
  assert.ok(name.scrollWidth <= name.clientWidth);
  assert.ok(name.scrollHeight <= area.clientHeight);
  let onResize;
  c.context.window.ResizeObserver = class {
    constructor(callback) { onResize = callback; }
    observe(target) { assert.equal(target, name.parentElement); }
  };
  c.run("setupCardNameFitting()");
  const oldSize = Number.parseFloat(name.style.fontSize || "14");
  area.clientWidth = 50;
  onResize();
  assert.ok(Number.parseFloat(name.style.fontSize) < oldSize);
  assert.ok(name.scrollWidth <= name.clientWidth);
  assert.ok(name.scrollHeight <= area.clientHeight);
  area.clientWidth = 500;
  c.listeners.resize();
  assert.equal(name.style.fontSize, "");
  assert.equal(name.textContent, "Alexandria Catherine Montgomery-Sutherland");
  assert.equal(name.classList.contains("is-stacked"), false);
  area.clientWidth = 120;
  onResize();
  assert.equal(name.classList.contains("is-stacked"), true);
  assert.equal(name.textContent, "Alexandria Catherine\nMontgomery-Sutherland");
  assert.ok(name.scrollWidth <= name.clientWidth);
  assert.ok(name.scrollHeight <= area.clientHeight);
});

test("startup preserves saved login through server/session failures and retry restores the member", async (t) => {
  for (const failAt of ["/api/health", "/api/me"]) {
    let failed = true;
    const c = client(t, async (path) => failed && path === failAt ? new Response("{}", { status: 503 }) : success(path));
    await c.run("bootBetaApi()");
    assert.equal(c.storage.get("jcm-vip-session"), "saved-session");
    assert.equal(c.elements["[data-app-loader]"].dataset.state, "error");
    assert.equal(c.elements["[data-launch-error]"].hidden, false);
    assert.equal(c.elements["[data-auth-screen]"].inert, true);
    failed = false;
    await c.elements["[data-retry-launch]"].listeners.click();
    assert.equal(c.elements["[data-app-loader]"].dataset.state, "ready");
    assert.equal(c.elements["[data-auth-screen]"].hidden, true);
    assert.equal(c.elements["[data-auth-screen]"].inert, false);
    assert.equal(c.storage.get("jcm-vip-session"), "saved-session");
  }
});

test("confirmed expired sessions clear login while offline sessions remain behind retry screen", async (t) => {
  const expired = client(t, async (path) => path === "/api/me" ? new Response("{}", { status: 401 }) : success(path));
  await expired.run("bootBetaApi()");
  assert.equal(expired.storage.has("jcm-vip-session"), false);
  assert.equal(expired.elements["[data-app-loader]"].dataset.state, "ready");
  assert.equal(expired.elements["[data-auth-screen]"].hidden, false);
  const offline = client(t, async () => { throw new TypeError("Failed to fetch"); });
  offline.context.navigator.onLine = false;
  await offline.run("bootBetaApi()");
  assert.equal(offline.elements["[data-launch-error-title]"].textContent, "You're offline");
  assert.equal(offline.storage.get("jcm-vip-session"), "saved-session");
});

test("request timeout covers both connection and response body, without resending mutations", async (t) => {
  for (const phase of ["connection", "body"]) {
    let calls = 0;
    const c = client(t, async (_path, { signal }) => {
      calls++;
      const pending = () => new Promise((_resolve, reject) => signal.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")), { once: true }));
      return phase === "connection" ? pending() : { ok: true, json: pending };
    });
    await assert.rejects(c.run('apiRequest("/api/requests", { method: "POST", timeoutMs: 5 })'), (error) => error.code === "TIMEOUT" && error.message.includes("may have gone through"));
    assert.equal(calls, 1);
  }
});

test("repeated launch retries share a single in-flight session check", async (t) => {
  let resolveHealth;
  let checks = 0;
  const c = client(t, (path) => {
    if (path === "/api/health") {
      checks++;
      return new Promise((resolve) => { resolveHealth = resolve; });
    }
    return Promise.resolve(success(path));
  });
  const first = c.run("bootBetaApi()");
  await c.run("bootBetaApi()");
  assert.equal(checks, 1);
  resolveHealth(success("/api/health"));
  await first;
});

test("native build details update Profile and are attached only to feedback submissions", async (t) => {
  const submissions = [];
  const c = client(t, async (path, options) => {
    if (path.endsWith("/requests")) {
      submissions.push(JSON.parse(options.body));
      return new Response(JSON.stringify({ email: { status: "sent" } }));
    }
    return success(path);
  }, { native: true });
  await c.run("bootBetaApi()");
  c.context.window.__VIP_APP_INFO__ = { version: "1.0", build: "7", osVersion: "26.6" };
  c.listeners["vip:app-info"]();
  assert.equal(c.elements["[data-app-version]"].textContent, "Version 1.0 (Build 7)");
  for (const type of [feedbackType, "Other"]) {
    c.fields.select.value = type;
    c.fields.select.listeners.change();
    assert.equal(c.fields["[data-feedback-details]"].hidden, type !== feedbackType);
    c.fields.textarea.value = "The event link won't open.";
    c.fields["[data-request-phone]"].value = "4075550188";
    await c.form.listeners.submit({ preventDefault() {} });
  }
  assert.deepEqual(submissions[0].appInfo, { version: "1.0", build: "7", platform: "ios", osVersion: "26.6" });
  assert.equal(submissions[1].appInfo, undefined);
  assert.equal(c.fields["[data-feedback-details]"].hidden, true);
  const web = client(t, async (path) => success(path));
  web.run("updateAppVersion()");
  assert.equal(web.elements["[data-app-version]"].textContent, "Web portal");
});

test("Inbox tab selects its view and unread badge follows reads, mark-all, large counts, and logout", async (t) => {
  let failRead = false;
  const notices = [{ id: "first", readAt: null }, { id: "second", readAt: null }, { id: "old", readAt: "2026-10-21T12:00:00Z" }];
  const c = client(t, async (path) => {
    if (path === "/api/notifications") return new Response(JSON.stringify({ notifications: notices }));
    if (path.endsWith("/read") && failRead) return new Response("{}", { status: 503 });
    return success(path);
  });
  await c.run("bootBetaApi()");
  await c.run("loadInbox()");
  const tab = c.elements['[data-view-target="notifications"]'];
  const badge = c.elements["[data-unread-count]"];
  assert.equal(badge.textContent, "2");
  assert.equal(badge.hidden, false);
  assert.equal(tab.attributes["aria-label"], "Inbox, 2 unread messages");
  tab.listeners.click();
  await c.run("loadInbox()");
  assert.equal(c.elements["#view-notifications"].classList.contains("is-active"), true);
  assert.equal(tab.attributes["aria-current"], "page");
  assert.equal(c.elements["#view-title"].textContent, "Inbox");
  const readState = element();
  c.context.testMessage = { ...element(), querySelector: () => readState };
  failRead = true;
  await c.run("markNotificationRead(inboxNotifications[0], testMessage)");
  assert.equal(badge.textContent, "2");
  failRead = false;
  await c.run("markNotificationRead(inboxNotifications[0], testMessage)");
  assert.equal(badge.textContent, "1");
  assert.equal(tab.attributes["aria-label"], "Inbox, 1 unread message");
  await c.elements["[data-mark-all-read]"].listeners.click();
  assert.equal(badge.hidden, true);
  assert.equal(tab.attributes["aria-label"], "Inbox");
  assert.equal(c.elements["[data-inbox-summary]"].textContent, "You're all caught up");
  c.run("inboxNotifications = Array.from({ length: 125 }, () => ({ readAt: null })); updateInboxBadges()");
  assert.equal(badge.textContent, "99+");
  assert.equal(tab.attributes["aria-label"], "Inbox, 125 unread messages");
  c.run("resetMemberAuth()");
  assert.equal(badge.hidden, true);
  assert.equal(tab.attributes["aria-current"], undefined);
  assert.equal(c.elements['[data-view-target="card"]'].attributes["aria-current"], "page");
});

test("deletion requires confirmation, preserves messages on failure, and updates unread count on success", async (t) => {
  let fail = true;
  let deleted = false;
  let calls = 0;
  const notices = [{ id: "old", title: "Old message", readAt: null }, { id: "keep", title: "Keep me", readAt: "2026-10-21T12:00:00Z" }];
  const c = client(t, async (path, options) => {
    if (options.method === "DELETE") {
      calls++;
      if (fail) return new Response(JSON.stringify({ message: "Please try again." }), { status: 503 });
      deleted = true;
    }
    if (path === "/api/notifications") return new Response(JSON.stringify({ notifications: notices.filter((item) => !deleted || item.id !== "old") }));
    return success(path);
  });
  await c.run("bootBetaApi()");
  await c.run("loadInbox()");
  const dialog = c.elements["[data-notification-delete-dialog]"];
  const badge = c.elements["[data-unread-count]"];
  c.run("requestNotificationDeletion(inboxNotifications[0])");
  assert.equal(dialog.open, true);
  assert.equal(c.elements["[data-notification-delete-title]"].textContent, "Old message");
  c.elements["[data-cancel-notification-delete]"].listeners.click();
  await c.run("deleteSelectedNotification()");
  assert.equal(calls, 0);
  c.run("requestNotificationDeletion(inboxNotifications[0])");
  await c.elements["[data-confirm-notification-delete]"].listeners.click();
  assert.equal(dialog.open, true);
  assert.equal(badge.textContent, "1");
  assert.equal(c.elements["[data-notification-delete-error]"].textContent, "Please try again.");
  assert.equal(c.elements["[data-confirm-notification-delete]"].disabled, false);
  fail = false;
  await c.elements["[data-confirm-notification-delete]"].listeners.click();
  assert.equal(dialog.open, false);
  assert.equal(badge.hidden, true);
  assert.equal(c.elements["[data-refresh-inbox]"].focused, true);
  await c.run("loadInbox()");
  assert.equal(c.run("inboxNotifications.length"), 1);
  assert.equal(c.run("inboxNotifications[0].id"), "keep");
});

test("a stale inbox refresh cannot reinsert a message after deletion", async (t) => {
  let waitForRefresh = false;
  let resolveRefresh;
  const payload = { notifications: [{ id: "old", title: "Old message", readAt: null }] };
  const c = client(t, async (path) => {
    if (path === "/api/notifications") {
      if (waitForRefresh) return new Promise((resolve) => { resolveRefresh = resolve; });
      return new Response(JSON.stringify(payload));
    }
    return success(path);
  });
  await c.run("bootBetaApi()");
  await c.run("loadInbox()");
  waitForRefresh = true;
  const refresh = c.run("loadInbox()");
  c.run("requestNotificationDeletion(inboxNotifications[0])");
  await c.run("deleteSelectedNotification()");
  resolveRefresh(new Response(JSON.stringify(payload)));
  await refresh;
  assert.equal(c.run("inboxNotifications.length"), 0);
  assert.equal(c.elements["[data-unread-count]"].hidden, true);
});
