import assert from "node:assert/strict";

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

let registration;
let intervals = 0;
const originalWindow = globalThis.window;
const originalSetInterval = globalThis.setInterval;
globalThis.window = {
  __ModuleLoader__: {
    load(value) {
      registration = value;
    },
  },
};
globalThis.setInterval = (...args) => {
  intervals += 1;
  return originalSetInterval(...args);
};

await import("../lib/client.js");

let converge = true;
const permissionListeners = new Set();
const listListeners = new Set();
const projectionCalls = [];

// Client-side projection stores per session (what the views read).
const stores = {
  root: { permissions: { currentValue: "workspace-write" } },
  child: { permissions: { currentValue: "workspace-write" } },
};

function makeStoreAccess(id) {
  return {
    faceOf(key) {
      if (id === "root" && key === "permissions") {
        return {
          getSnapshot: () => stores.root.permissions,
          subscribe(listener) {
            permissionListeners.add(listener);
            return () => permissionListeners.delete(listener);
          },
        };
      }
      if (id === "root" && key === "subagentCatalog") {
        return { getSnapshot: () => [{ id: "child", mode: "continuable" }] };
      }
      if (key === "permissions") {
        return { getSnapshot: () => stores[id].permissions, subscribe: () => () => {} };
      }
      return { getSnapshot: () => undefined, subscribe: () => () => {} };
    },
    seed(baseline) {
      if (id === "child" && baseline?.values?.permissions) {
        stores.child.permissions = baseline.values.permissions;
      }
    },
  };
}

const state = { byId: { root: { sessionId: "root" } }, projectionsBySession: {} };
const remote = {
  session: {
    async projections(request) {
      projectionCalls.push(request);
      if (!converge) {
        return { ok: true, value: { kind: "sequenced", asOfSeq: projectionCalls.length, values: { permissions: stores.child.permissions } } };
      }
      return {
        ok: true,
        value: { kind: "sequenced", asOfSeq: 100 + projectionCalls.length, values: { permissions: { ...stores.root.permissions } } },
      };
    },
  },
};
const sessions = {
  list: {
    getSnapshot: () => state,
    subscribe(listener) {
      listListeners.add(listener);
      return () => listListeners.delete(listener);
    },
  },
  binding(id) {
    if (id === "root") return { session: { projections: makeStoreAccess("root") } };
    if (id === "child") return { session: { projections: makeStoreAccess("child") } };
    return undefined;
  },
};

const disposers = [];
const ctx = {
  sessions,
  remote,
  effect: (factory) => disposers.push(factory()),
};

const module = registration.factory(() => ({}));
assert.deepEqual(module.inject, ["sessions", "remote", "remote:session"]);
module.apply(ctx);

assert.equal(intervals, 0, "client must not poll with setInterval");
assert.equal(projectionCalls.length, 0, "initial snapshot must not trigger a projection read");
assert.equal(permissionListeners.size, 1, "the open parent permission face is watched");

stores.root.permissions = { currentValue: "danger-full-access" };
for (const listener of permissionListeners) listener();
await sleep(40);
assert.deepEqual(projectionCalls, [{ sessionId: "child" }], "parent change re-reads the child's projections");
assert.equal(stores.child.permissions.currentValue, "danger-full-access");
await sleep(300);
assert.equal(projectionCalls.length, 1, "a converged child is not read again");

converge = false;
stores.root.permissions = { currentValue: "auto" };
for (const listener of permissionListeners) listener();
await sleep(260);
assert.ok(projectionCalls.length >= 2, "a child that has not caught up yet gets bounded retries");
assert.deepEqual(projectionCalls.at(-1), { sessionId: "child" });

for (const dispose of disposers) dispose();
const afterDispose = projectionCalls.length;
await sleep(600);
assert.equal(projectionCalls.length, afterDispose, "dispose clears pending retries");

globalThis.window = originalWindow;
globalThis.setInterval = originalSetInterval;
console.log("client projection refresh passed");
