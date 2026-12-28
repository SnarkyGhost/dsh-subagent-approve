// Inheritance under official permission-preset semantics (0.4.0-rc.1):
// derive() reports (auto, danger-full-access, never) as "auto"; delegation seeds
// children with approval=never. The plugin must pin children to the parent
// state: preset identity, sandbox and approval all aligned; child drift is
// pulled back; an unreachable parent fails closed.
import assert from "node:assert/strict";
import { apply } from "../lib/index.js";

const AUTO = "auto";
const AUTO_SPEC = { sandbox: "danger-full-access", approval: "ask" };
const SPECS = {
  "read-only": { sandbox: "read-only", approval: "ask" },
  "workspace-write": { sandbox: "workspace-write", approval: "ask" },
  "danger-full-access": { sandbox: "danger-full-access", approval: "never" },
};
const DEFAULT = { preset: "workspace-write", sandbox: "workspace-write", approval: "ask" };

const tick = (n = 30) => new Promise((resolve) => setTimeout(resolve, n));

function makeWorld({ names = ["read-only", "workspace-write", "danger-full-access", "auto"] } = {}) {
  const handlers = new Map();
  const agents = new Map();
  const sessions = new Map();
  const setCalls = [];

  class FakeSession {
    constructor(id, header = {}) { this.id = id; this.header = { id, ...header }; this.events = []; }
    get seq() { return this.events.length; }
    append(type, data) {
      const event = { type, seq: this.events.length, time: Date.now(), data };
      this.events.push(event);
      handlers.get("session/event")?.(this, event);
      return event;
    }
    snapshotEvents() { return this.events; }
  }

  const svc = {
    names,
    autoAdmit: () => {},
    permissionState(session) {
      let state = { preset: null, sandbox: null, approval: null };
      for (const e of session.events) {
        if (e.type === "permission/preset") state = { ...state, preset: e.data.preset };
        else if (e.type === "sandbox/mode") state = { ...state, sandbox: e.data.mode };
        else if (e.type === "approval/policy") state = { ...state, approval: e.data.policy };
      }
      return state;
    },
    specOf(name) {
      if (name === AUTO) return names.includes(AUTO) ? AUTO_SPEC : undefined;
      return SPECS[name];
    },
    resolve(name) {
      const spec = this.specOf(name);
      if (!spec) throw new Error(`unknown preset ${name}`);
      return spec;
    },
    derive(state) {
      const sandbox = state.sandbox ?? DEFAULT.sandbox;
      const approval = state.approval ?? DEFAULT.approval;
      const matches = (spec) => spec.sandbox === sandbox && spec.approval === approval;
      if (state.preset !== null) {
        const spec = this.specOf(state.preset);
        if (spec !== undefined && matches(spec)) return state.preset;
        if (state.preset === AUTO && spec?.sandbox === sandbox && approval === "never") return AUTO;
      }
      for (const name of Object.keys(SPECS)) if (names.includes(name) && matches(SPECS[name])) return name;
      return "custom";
    },
    current(session) { return this.derive(this.permissionState(session)); },
    set(session, name) {
      setCalls.push({ sessionId: session.id, name });
      const spec = this.resolve(name);
      if (name === AUTO) this.autoAdmit();
      const current = this.current(session);
      const knobs = this.permissionState(session);
      if (current !== name) session.append("permission/preset", { preset: name });
      if (spec.sandbox !== (knobs.sandbox ?? DEFAULT.sandbox)) session.append("sandbox/mode", { mode: spec.sandbox });
      if (spec.approval !== (knobs.approval ?? DEFAULT.approval)) session.append("approval/policy", { policy: spec.approval });
    },
    pinInitial(session) {
      const state = this.permissionState(session);
      if (state.preset === null && state.sandbox === null && state.approval === null) {
        session.append("permission/preset", { preset: DEFAULT.preset });
        session.append("sandbox/mode", { mode: DEFAULT.sandbox });
        session.append("approval/policy", { policy: DEFAULT.approval });
      }
    },
  };

  const ctx = {
    get(name) {
      if (name === "agents") return { get: (id) => agents.get(id), list: () => [...agents.values()] };
      if (name === "permissionPresets") return svc;
      if (name === "sessions") return { get: (id) => sessions.get(id) };
      if (name === "subagents") {
        return {
          listDescendants: async (rootId) => {
            const out = [];
            const walk = (id) => {
              for (const c of sessions.get(id)?.children ?? []) { out.push({ id: c, kind: "child", depth: 1 }); walk(c); }
            };
            walk(rootId);
            return out;
          },
        };
      }
      if (name === "sessionData") return { open: async () => { throw new Error("cold open not used"); } };
      if (name === "userQuestions") return { ask: async () => ({ answers: [] }) };
      if (name === "approval") return { config: { policy: DEFAULT.approval } };
      return undefined;
    },
    on(name, handler) { handlers.set(name, handler); return () => handlers.delete(name); },
    effect(fn) { return fn(); },
  };

  function makeSession(id, header) {
    const s = new FakeSession(id, header);
    sessions.set(id, s);
    return s;
  }
  function root() {
    const s = makeSession("root", {});
    svc.pinInitial(s);
    const agent = { id: "root", session: s };
    agents.set("root", agent);
    return agent;
  }
  function setRootPreset(agent, name) { svc.set(agent.session, name); }
  function seedDelegation(parent, childSession, presetIfAny) {
    const sandbox = [...parent.session.events].reverse().find((e) => e.type === "sandbox/mode")?.data.mode;
    if (sandbox) childSession.append("sandbox/mode", { mode: sandbox, source: "delegation" });
    childSession.append("approval/policy", { policy: "never", source: "delegation" });
    if (presetIfAny) childSession.append("permission/preset", { preset: presetIfAny });
  }
  function child(parent, id, { source = "startup", presetIfAny = svc.current(parent.session) === AUTO || svc.current(parent.session) === "danger-full-access" ? svc.current(parent.session) : undefined, seed = true } = {}) {
    parent.session.children ??= [];
    parent.session.children.push(id);
    parent.session.append("subagent/catalog", { version: 3, childId: id, childCreatedAt: Date.now(), mode: "continuable", label: id, name: id });
    const cs = makeSession(id, { origin: "subagent", parentSession: parent.id });
    if (seed) seedDelegation(parent, cs, presetIfAny);
    const ca = { id, session: cs };
    agents.set(id, ca);
    handlers.get("agent/created")?.({ agent: ca, source });
    svc.pinInitial(cs);
    return ca;
  }
  return { ctx, svc, agents, sessions, handlers, makeSession, root, child, setRootPreset };
}

// --- 1. Parent in auto: the child seeded with auto + never must gain approval=ask (option A).
{
  const w = makeWorld();
  apply(w.ctx, { timeoutMs: 1000, sessionGrant: true });
  const root = w.root();
  w.setRootPreset(root, "auto");
  const c = w.child(root, "c1");
  await tick();
  assert.deepEqual(w.svc.permissionState(c.session), {
    preset: "auto", sandbox: "danger-full-access", approval: "ask",
  }, "auto child must be recorded as auto with ask so the approval bridge can fire");
  console.log("auto child gets ask approval passed");
}

// --- 2. Parent switches away: child follows; child drift is pulled back to parent.
{
  const w = makeWorld();
  apply(w.ctx, { timeoutMs: 1000, sessionGrant: true });
  const root = w.root();
  const c = w.child(root, "c1");
  await tick();
  assert.deepEqual(w.svc.permissionState(c.session), {
    preset: "workspace-write", sandbox: "workspace-write", approval: "ask",
  });
  w.setRootPreset(root, "auto");
  await tick();
  assert.deepEqual(w.svc.permissionState(c.session), {
    preset: "auto", sandbox: "danger-full-access", approval: "ask",
  });
  w.setRootPreset(root, "workspace-write");
  await tick();
  assert.deepEqual(w.svc.permissionState(c.session), {
    preset: "workspace-write", sandbox: "workspace-write", approval: "ask",
  });
  w.setRootPreset(root, "danger-full-access");
  await tick();
  assert.deepEqual(w.svc.permissionState(c.session), {
    preset: "danger-full-access", sandbox: "danger-full-access", approval: "never",
  });
  // child tries to change itself (drift, e.g. an older UI or the child agent itself)
  w.svc.set(c.session, "read-only");
  await tick();
  assert.deepEqual(w.svc.permissionState(c.session), {
    preset: "danger-full-access", sandbox: "danger-full-access", approval: "never",
  }, "child must be pulled back to the parent state");
  // child tries to become auto (wider than parent's full access): pulled back too
  w.svc.set(c.session, "auto");
  await tick();
  assert.deepEqual(w.svc.permissionState(c.session), {
    preset: "danger-full-access", sandbox: "danger-full-access", approval: "never",
  }, "child must not exceed the parent");
  console.log("parent follow and child drift pull-back passed");
}

// --- 3. A resumed child re-aligns to its parent instead of keeping independent permissions.
{
  const w = makeWorld();
  apply(w.ctx, { timeoutMs: 1000, sessionGrant: true });
  const root = w.root();
  w.setRootPreset(root, "auto");
  const cs = w.makeSession("c-resumed", { origin: "subagent", parentSession: "root" });
  cs.append("permission/preset", { preset: "read-only" });
  cs.append("sandbox/mode", { mode: "read-only" });
  cs.append("approval/policy", { policy: "ask" });
  const ca = { id: "c-resumed", session: cs };
  w.agents.set("c-resumed", ca);
  w.handlers.get("agent/created")?.({ agent: ca, source: "resume" });
  await tick();
  assert.deepEqual(w.svc.permissionState(cs), {
    preset: "auto", sandbox: "danger-full-access", approval: "ask",
  }, "resumed child must inherit the live parent state");
  console.log("resume re-align passed");
}

// --- 4. Unreachable parent: child permission writes fail closed to the tightest preset.
{
  const w = makeWorld();
  apply(w.ctx, { timeoutMs: 1000, sessionGrant: true });
  const cs = w.makeSession("orphan", { origin: "subagent", parentSession: "gone" });
  cs.append("permission/preset", { preset: "danger-full-access" });
  cs.append("sandbox/mode", { mode: "danger-full-access" });
  cs.append("approval/policy", { policy: "never" });
  const ca = { id: "orphan", session: cs };
  w.agents.set("orphan", ca);
  cs.append("permission/preset", { preset: "danger-full-access" });
  await tick();
  assert.equal(w.svc.permissionState(cs).sandbox, "read-only", "orphan child fails closed to read-only");
  assert.equal(w.svc.permissionState(cs).approval, "ask");
  console.log("orphan child fail-closed passed");
}

console.log("inherit tests passed");
