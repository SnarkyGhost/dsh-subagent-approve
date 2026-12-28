import assert from "node:assert/strict";
import { apply } from "../lib/index.js";

const SPECS = {
  "read-only": { sandbox: "read-only", approval: "ask" },
  "workspace-write": { sandbox: "workspace-write", approval: "ask" },
  "danger-full-access": { sandbox: "danger-full-access", approval: "never" },
  auto: { sandbox: "danger-full-access", approval: "ask" },
};

function tick(ms = 10) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function makeContext({ live = new Map(), children = [], current = new Map(), coldData, liveSessions = new Map() } = {}) {
  const handlers = new Map();
  const setCalls = [];
  const opened = [];
  let presetState = new Map(current);
  const ctx = {
    get(name) {
      if (name === "agents") return { get: (id) => live.get(id) };
      if (name === "permissionPresets") {
        return {
          names: Object.keys(SPECS),
          current: (session) => presetState.get(session) || "workspace-write",
          permissionState: (session) => SPECS[presetState.get(session) || "workspace-write"],
          resolve: (name) => SPECS[name],
          set: (session, name) => {
            setCalls.push({ session, name });
            presetState.set(session, name);
          },
        };
      }
      if (name === "subagents") {
        return { listDescendants: async () => children };
      }
      if (name === "sessions") {
        return { get: (id) => liveSessions.get(id) };
      }
      if (name === "sessionData") {
        return {
          open: async (id) => {
            opened.push(id);
            return coldData;
          },
        };
      }
      if (name === "userQuestions") return { ask: async () => ({ answers: [] }) };
      return undefined;
    },
    on(name, handler) {
      handlers.set(name, handler);
      return () => handlers.delete(name);
    },
    effect(fn) {
      return fn();
    },
  };
  return { ctx, handlers, setCalls, opened, presetState };
}

function parentAgent() {
  return { id: "root", session: { id: "root", header: {} } };
}

function childAgent() {
  return {
    id: "child",
    session: {
      id: "child",
      header: { origin: "subagent", parentSession: "root" },
      snapshotEvents: () => [],
    },
  };
}

function coldData() {
  const events = [];
  return {
    data: {
      seq: 1,
      snapshotEvents: () => events,
      append: (next) => events.push(...next),
      flush: async () => {},
      close: async () => {},
    },
    events,
  };
}

{
  const parent = parentAgent();
  const { data, events } = coldData();
  const { ctx, handlers } = makeContext({
    live: new Map([["root", parent]]),
    children: [{ id: "child", parentId: "root", depth: 1, mode: "continuable" }],
    current: new Map([[parent.session, "danger-full-access"]]),
    coldData: data,
  });
  apply(ctx, { timeoutMs: 1000, sessionGrant: true });
  const sessionEvent = handlers.get("session/event");
  await sessionEvent(parent.session, { type: "permission/preset", data: { preset: "danger-full-access" } });
  await tick(30);
  assert.deepEqual(events.map((event) => [event.type, event.data]), [
    ["permission/preset", { preset: "danger-full-access" }],
    ["sandbox/mode", { mode: "danger-full-access" }],
    ["approval/policy", { policy: "never" }],
  ]);
  console.log("cold child preset sync passed");
}

{
  const parent = parentAgent();
  const { data, events } = coldData();
  const { ctx, handlers } = makeContext({
    live: new Map([["root", parent]]),
    children: [{ id: "child", parentId: "root", depth: 1, mode: "continuable" }],
    current: new Map([[parent.session, "auto"]]),
    coldData: data,
  });
  apply(ctx, { timeoutMs: 1000, sessionGrant: true });
  await handlers.get("session/event")(parent.session, { type: "permission/preset", data: { preset: "auto" } });
  await tick(30);
  assert.deepEqual(events.map((event) => [event.type, event.data]), [
    ["permission/preset", { preset: "auto" }],
    ["sandbox/mode", { mode: "danger-full-access" }],
    ["approval/policy", { policy: "ask" }],
  ]);
  console.log("cold child auto preset sync passed");
}

{
  const parent = parentAgent();
  const child = childAgent();
  const { ctx, handlers, setCalls } = makeContext({
    live: new Map([
      ["root", parent],
      ["child", child],
    ]),
    current: new Map([
      [parent.session, "workspace-write"],
      [child.session, "read-only"],
    ]),
  });
  apply(ctx, { timeoutMs: 1000, sessionGrant: true });
  const created = handlers.get("agent/created");
  await created({ agent: child, source: "resume" });
  await tick();
  assert.equal(setCalls.length, 1, "a resumed child re-aligns to the parent preset");
  assert.equal(setCalls[0].session, child.session);
  assert.equal(setCalls[0].name, "workspace-write");
  await created({ agent: child, source: "startup" });
  await tick();
  assert.equal(setCalls.length, 1, "one agent is aligned once per registered row");
  console.log("resume inheritance passed");
}

{
  const parent = parentAgent();
  const liveSession = { id: "child", header: { origin: "subagent", parentSession: "root" }, snapshotEvents: () => [] };
  const { data, events } = coldData();
  const { ctx, handlers, setCalls } = makeContext({
    live: new Map([["root", parent]]),
    children: [{ id: "child", parentId: "root", depth: 1, mode: "continuable" }],
    current: new Map([[parent.session, "danger-full-access"]]),
    liveSessions: new Map([["child", liveSession]]),
    coldData: data,
  });
  apply(ctx, { timeoutMs: 1000, sessionGrant: true });
  await handlers.get("session/event")(parent.session, { type: "permission/preset", data: { preset: "danger-full-access" } });
  await tick(30);
  assert.equal(setCalls.length, 1, "a live session is updated through the permission-preset service");
  assert.equal(setCalls[0].session, liveSession);
  assert.deepEqual(events, [], "a live session must not be written as a cold session");
  console.log("live session preset sync passed");
}
