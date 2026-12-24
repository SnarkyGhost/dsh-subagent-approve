import assert from "node:assert/strict";
import { apply } from "../lib/index.js";
import { ALLOW_ONCE, ALLOW_SESSION } from "../lib/policy.js";

const handlers = new Map();
const effects = [];
let asked = 0;
let policy = "never";
let preset = "custom";
let appliedPreset = null;
let rootPreset = "workspace-write";
let rootSandbox = "workspace-write";
const child = {
  id: "child-12345678",
  session: { header: { origin: "subagent", parentSession: "root" } },
};
const root = { id: "root", session: { id: "root", header: {} } };
const ctx = {
  get(name) {
    if (name === "agents") return { get: (id) => id === "root" ? root : id === "child-12345678" ? child : undefined };
    if (name === "approval") {
      return {
        overrideOf: () => policy,
        setPolicy: (_agent, next) => { policy = next; },
      };
    }
    if (name === "permissionPresets") {
      return {
        names: ["read-only", "workspace-write", "danger-full-access", "auto"],
        current: (session) => session === root.session ? rootPreset : preset,
        permissionState: (session) => session === root.session
          ? { sandbox: rootSandbox, approval: "ask" }
          : { sandbox: "workspace-write", approval: "ask" },
        set: (_session, next) => { appliedPreset = next; preset = next; policy = next === "danger-full-access" ? "never" : "ask"; },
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
await new Promise((resolve) => setTimeout(resolve, 10));
assert.equal(policy, "ask");
assert.equal(appliedPreset, "workspace-write");

rootPreset = "read-only";
rootSandbox = "read-only";
const sessionEvent = handlers.get("session/event");
sessionEvent(root.session, { type: "permission/preset", data: { preset: "read-only" } });
await new Promise((resolve) => setTimeout(resolve, 10));
assert.equal(appliedPreset, "read-only");

const approval = handlers.get("approval/request");
const first = await approval({ agent: child, toolName: "bash", reason: "write outside workspace" }, () => Promise.resolve("rejected"));
assert.equal(first, "allowed-once");
assert.equal(asked, 1);
const second = await approval({ agent: child, toolName: "bash", reason: "another write" }, () => Promise.resolve("rejected"));
assert.equal(second, "allowed-once");
assert.equal(asked, 1);
effects.forEach((dispose) => dispose());
assert.equal(policy, "ask");
console.log("bridge integration tests passed");
