import assert from "node:assert/strict";
import {
  ALLOW_ONCE,
  ALLOW_SESSION,
  REJECT,
  decisionFromAnswer,
  grantKey,
  isSessionGrant,
  isSubagent,
  nativePresetForState,
  rootAgentOf,
} from "../lib/policy.js";

const child = { id: "child", session: { header: { origin: "subagent", parentSession: "root" } } };
const root = { id: "root", session: { header: {} } };
const agents = { get: (id) => id === "root" ? root : undefined };
assert.equal(isSubagent(child), true);
assert.equal(isSubagent(root), false);
assert.equal(rootAgentOf(child, agents), root);
assert.equal(grantKey(root, child, "bash"), "root\u0000child\u0000bash");
assert.equal(decisionFromAnswer({ answers: [{ id: "subagent-approval", selected: [ALLOW_ONCE] }] }), "allowed-once");
assert.equal(decisionFromAnswer({ answers: [{ id: "subagent-approval", selected: [ALLOW_SESSION] }] }), "allowed-once");
assert.equal(decisionFromAnswer({ answers: [{ id: "subagent-approval", selected: [REJECT] }] }), "rejected");
assert.equal(decisionFromAnswer({ answers: [] }), "rejected");
assert.equal(decisionFromAnswer({ answers: [{ id: "subagent-approval", custom: ALLOW_ONCE }] }), "rejected");
assert.equal(isSessionGrant({ answers: [{ id: "subagent-approval", selected: [ALLOW_SESSION] }] }), true);
assert.equal(isSessionGrant({ answers: [{ id: "subagent-approval", selected: [ALLOW_ONCE] }] }), false);
assert.equal(nativePresetForState({ sandbox: "workspace-write", approval: "ask" }), "workspace-write");
assert.equal(nativePresetForState({ sandbox: "read-only", approval: "ask" }), "read-only");
assert.equal(nativePresetForState({ sandbox: "danger-full-access", approval: "never" }), "danger-full-access");
assert.equal(nativePresetForState({ sandbox: "danger-full-access", approval: "ask" }, ["auto"]), "auto");
console.log("bridge policy tests passed");
