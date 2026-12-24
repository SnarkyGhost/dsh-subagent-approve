import assert from "node:assert/strict";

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

let permissions = { preset: "workspace-write", sandbox: "workspace-write", approval: "ask" };
const permissionListeners = new Set();
const listListeners = new Set();
const resynced = [];
const retained = [];
const released = [];

const state = { byId: { root: { sessionId: "root" } }, projectionsBySession: {} };
const sessions = {
  list: {
    getSnapshot: () => state,
    subscribe(listener) {
      listListeners.add(listener);
      return () => listListeners.delete(listener);
    },
  },
  binding(id) {
    if (id === "root") {
      return {
        session: {
          projections: {
            faceOf(key) {
              if (key === "permissions") {
                return {
                  getSnapshot: () => permissions,
                  subscribe(listener) {
                    permissionListeners.add(listener);
                    return () => permissionListeners.delete(listener);
                  },
                };
              }
              if (key === "subagentCatalog") {
                return { getSnapshot: () => [{ id: "child", mode: "continuable" }] };
              }
              return { getSnapshot: () => undefined };
            },
          },
        },
      };
    }
    if (id === "child") return { session: { resync: () => resynced.push(id) } };
    return undefined;
  },
  retain(id, options) {
    retained.push([id, options.source, options.connection]);
    return {
      ready: Promise.resolve(),
      release: () => released.push(id),
    };
  },
};

const disposers = [];
const ctx = {
  sessions,
  effect: (factory) => disposers.push(factory()),
};

const module = registration.factory(() => ({}));
assert.deepEqual(module.inject, ["sessions"]);
module.apply(ctx);

assert.equal(intervals, 0, "client must not poll with setInterval");
assert.equal(resynced.length, 0, "initial snapshot must not trigger a resync");
assert.equal(permissionListeners.size, 1, "the open parent permission face is watched");

permissions = { preset: "danger-full-access", sandbox: "danger-full-access", approval: "ask" };
for (const listener of permissionListeners) listener();
assert.deepEqual(resynced, ["child"], "parent permission change must resync the open child");

permissions = { preset: "read-only", sandbox: "read-only", approval: "ask" };
for (const listener of permissionListeners) listener();
assert.deepEqual(resynced, ["child", "child"], "each parent change resyncs once");

for (const dispose of disposers) dispose();
globalThis.window = originalWindow;
globalThis.setInterval = originalSetInterval;
console.log("client live resync passed");
