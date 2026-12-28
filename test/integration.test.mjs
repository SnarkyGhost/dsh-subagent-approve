import assert from "node:assert/strict";
import { apply } from "../lib/index.js";
import { ALLOW_ONCE, ALLOW_SESSION } from "../lib/policy.js";

const SPECS = {
  "read-only": { sandbox: "read-only", approval: "ask" },
  "workspace-write": { sandbox: "workspace-write", approval: "ask" },
  "danger-full-access": { sandbox: "danger-full-access", approval: "never" },
};

const handlers = new Map();
const effects = [];
let asked = 0;
const rootState = { preset: "workspace-write", sandbox: "workspace-write", approval: "ask" };
const childState = { preset: "custom", sandbox: "workspace-write", approval: "ask" };
const child = {
  id: "child-12345678",
  session: { id: "child-12345678", header: { origin: "subagent", parentSession: "root" } },
};
const root = { id: "root", session: { id: "root", header: {} } };
const ctx = {
  get(name) {
    if (name === "agents") return { get: (id) => id === "root" ? root : id === "child-12345678" ? child : undefined };
    if (name === "approval") {
      return {
        overrideOf: (agent) => agent === root ? rootState.approval : childState.approval,
        setPolicy: (_agent, next) => { childState.approval = next; },
      };
    }
    if (name === "permissionPresets") {
      return {
        names: ["read-only", "workspace-write", "danger-full-access", "auto"],
        current: (session) => session === root.session ? rootState.preset : childState.preset,
        permissionState: (session) => session === root.session ? { ...rootState } : { ...childState },
        resolve: (name) => SPECS[name],
        set: (session, next) => {
          const state = session === root.session ? rootState : childState;
          state.preset = next;
          Object.assign(state, SPECS[next]);
        },
      };
    }
    if (name === "userQuestions") {
      return {
        async ask() {
          asked += 1;
          return { answers: [{ id: "subagent-approval", selected: [ALLOW_SESSION] }] };
        },
      };
    }
    return undefined;
  },
  on(name, handler) {
    handlers.set(name, handler);
    return () => handlers.delete(name);
  },
  effect(fn) { effects.push(fn()); },
};
apply(ctx, { timeoutMs: 1000, sessionGrant: true });
const created = handlers.get("agent/created");
created({ agent: child, source: "startup" });
await new Promise((resolve) => setTimeout(resolve, 20));
assert.deepEqual(childState, { preset: "workspace-write", sandbox: "workspace-write", approval: "ask" });

rootState.preset = "read-only";
rootState.sandbox = "read-only";
const sessionEvent = handlers.get("session/event");
sessionEvent(root.session, { type: "permission/preset", data: { preset: "read-only" } });
await new Promise((resolve) => setTimeout(resolve, 20));
assert.deepEqual(childState, { preset: "read-only", sandbox: "read-only", approval: "ask" });

const approval = handlers.get("approval/request");
const first = await approval({ agent: child, toolName: "bash", reason: "write outside workspace" }, () => Promise.resolve("rejected"));
assert.equal(first, "allowed-once");
assert.equal(asked, 1);
const second = await approval({ agent: child, toolName: "bash", reason: "another write" }, () => Promise.resolve("rejected"));
assert.equal(second, "allowed-once");
assert.equal(asked, 1);
effects.forEach((dispose) => dispose());
assert.equal(childState.approval, "ask", "dispose leaves a child whose recorded original was custom untouched");
console.log("bridge integration tests passed");
