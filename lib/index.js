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
} from "./policy.js";

export const name = "dsh-subagent-approve";
export const inject = ["approval", "agents", "permissionPresets", "sessionData", "sessions", "subagents", "userQuestions"];

const DEFAULT_TIMEOUT_MS = 300_000;
// Most restrictive presets first: the fallback when a child has no reachable parent.
const TIGHTEST_PRESETS = ["read-only", "workspace-write"];

export function apply(ctx, config = {}) {
  const approval = ctx.get("approval");
  const agents = ctx.get("agents");
  const permissionPresets = ctx.get("permissionPresets");
  const sessionData = ctx.get("sessionData");
  const sessions = ctx.get("sessions");
  const subagent = ctx.get("subagents");
  const userQuestions = ctx.get("userQuestions");
  const timeoutMs = Number(config.timeoutMs) > 0 ? Number(config.timeoutMs) : DEFAULT_TIMEOUT_MS;
  const sessionGrant = config.sessionGrant !== false;
  const children = new Map();
  const grants = new Map();
  const pending = new Map();
  const syncChains = new Map();
  const queuedParents = new Set();
  let disposed = false;

  function rememberGrant(key, root, child) {
    if (!sessionGrant || !key) return;
    grants.set(key, { rootId: root?.id || "", childId: child?.id || "" });
    if (grants.size > 1024) grants.delete(grants.keys().next().value);
  }

  function grantFor(key) {
    if (!sessionGrant || !key) return false;
    const row = grants.get(key);
    if (!row) return false;
    // A session grant is valid only while the root session that granted it is
    // still live. This is session-scoped, not a wall-clock TTL.
    if (row.rootId && !agents?.get?.(row.rootId)) {
      grants.delete(key);
      return false;
    }
    return true;
  }

  function isSubagentSession(session) {
    const header = session?.header;
    return header?.origin === "subagent" && Boolean(header?.parentSession);
  }

  function targetPresetFor(parent) {
    if (!parent?.session || !permissionPresets) return null;
    const parentPreset = permissionPresets.current(parent.session);
    if (parentPreset !== "custom") return parentPreset;
    return nativePresetForState(
      permissionPresets.permissionState(parent.session),
      permissionPresets.names || [],
    );
  }

  function tightestPreset() {
    const names = Array.isArray(permissionPresets?.names) ? permissionPresets.names : [];
    for (const name of TIGHTEST_PRESETS) if (names.includes(name)) return name;
    return null;
  }

  function presetSpec(target) {
    if (!target || typeof permissionPresets?.resolve !== "function") return null;
    try { return permissionPresets.resolve(target) ?? null; } catch { return null; }
  }

  function permissionStateOf(session) {
    if (!session || typeof permissionPresets?.permissionState !== "function") return null;
    try { return permissionPresets.permissionState(session) ?? null; } catch { return null; }
  }

  function stateMatches(state, target, spec) {
    return state.preset === target && state.sandbox === spec.sandbox && state.approval === spec.approval;
  }

  // Official derive() reports (auto, danger-full-access, never) as "auto", so the
  // derived name alone cannot tell whether a child really carries the preset's
  // knobs. Compare the recorded identity and both knobs against the preset spec.
  function alignSession(session, target) {
    const spec = presetSpec(target);
    const before = permissionStateOf(session);
    if (!spec || !before) return false;
    if (stateMatches(before, target, spec)) return false;

    try { permissionPresets.set(session, target); } catch { /* fall through to direct writes */ }

    const append = typeof session.append === "function"
      ? (type, data) => { try { session.append(type, data); } catch { /* child gone */ } }
      : () => {};
    let state = permissionStateOf(session);
    if (state && state.preset !== target) append("permission/preset", { preset: target });
    state = permissionStateOf(session);
    if (state && state.sandbox !== spec.sandbox) append("sandbox/mode", { mode: spec.sandbox });
    state = permissionStateOf(session);
    if (state && state.approval !== spec.approval) append("approval/policy", { policy: spec.approval });

    const after = permissionStateOf(session);
    if (!after) return false;
    return before.preset !== after.preset
      || before.sandbox !== after.sandbox
      || before.approval !== after.approval;
  }

  function childIdsOf(parentSession) {
    const ids = new Set();
    for (const event of parentSession?.snapshotEvents?.() || []) {
      if (event?.type === "subagent/catalog" && event.data?.childId) ids.add(event.data.childId);
    }
    return ids;
  }

  function frozen(value) {
    if (value && typeof value === "object") {
      for (const item of Object.values(value)) frozen(item);
      Object.freeze(value);
    }
    return value;
  }

  async function writeColdPreset(sessionId, target) {
    if (!sessionData?.open) return;
    let spec;
    try {
      spec = permissionPresets.resolve(target);
    } catch {
      return;
    }
    let data;
    try {
      data = await sessionData.open(sessionId, { mode: "write" });
    } catch {
      return;
    }
    try {
      if (agents?.get?.(sessionId)) {
        alignSession(agents.get(sessionId).session, target);
        return;
      }
      let preset = null;
      let sandbox = null;
      let approval = null;
      for (const event of data.snapshotEvents()) {
        if (event.type === "permission/preset") preset = event.data.preset;
        else if (event.type === "sandbox/mode") sandbox = event.data.mode;
        else if (event.type === "approval/policy") approval = event.data.policy;
      }
      const seq = Number(data.seq ?? 0);
      const time = Date.now();
      const next = [];
      if (preset !== target) {
        next.push(frozen({ type: "permission/preset", seq: seq + next.length, time, data: { preset: target } }));
      }
      if (sandbox !== spec.sandbox) {
        next.push(frozen({ type: "sandbox/mode", seq: seq + next.length, time, data: { mode: spec.sandbox } }));
      }
      if (approval !== spec.approval) {
        next.push(frozen({ type: "approval/policy", seq: seq + next.length, time, data: { policy: spec.approval } }));
      }
      if (next.length === 0) return;
      data.append(next);
      await data.flush();
    } catch {
      /* the child session is gone or locked */
    } finally {
      try { await data.close(); } catch { /* already closed */ }
    }
  }

  async function syncChildren(parentSession) {
    const parent = agents?.get?.(parentSession?.id);
    if (!parent) return;
    const target = targetPresetFor(parent);
    if (!target) return;
    const ids = childIdsOf(parentSession);
    for (const [child] of children) {
      if (child?.session?.header?.parentSession === parentSession.id) ids.add(child.id);
    }
    if (subagent?.listDescendants) {
      try {
        for (const entry of await subagent.listDescendants(parentSession.id)) {
          if (entry?.id) ids.add(entry.id);
        }
      } catch { /* catalog unavailable */ }
    }
    for (const id of ids) {
      if (id === parentSession.id) continue;
      const liveSession = sessions?.get?.(id);
      if (liveSession) {
        try {
          alignSession(liveSession, target);
          continue;
        } catch { /* fall through to the persisted write */ }
      }
      const child = agents?.get?.(id);
      if (child) {
        try { alignSession(child.session, target); } catch { /* child gone */ }
      } else {
        await writeColdPreset(id, target);
      }
    }
  }

  // One pass for a session whose permission state moved: a subagent re-aligns
  // itself to its parent (or fails closed when the parent is unreachable), then
  // acts as a parent for its own descendants.
  async function reconcileSession(session) {
    if (!session?.id) return;
    if (isSubagentSession(session)) {
      const parent = agents?.get?.(session.header.parentSession);
      const target = parent ? targetPresetFor(parent) : tightestPreset();
      if (target) {
        try {
          const changed = alignSession(session, target);
          const agent = agents?.get?.(session.id);
          const row = agent ? children.get(agent) : undefined;
          if (row && changed) {
            row.changed = true;
            row.appliedPreset = permissionPresets.current(session);
          }
        } catch { /* child gone */ }
      }
    }
    await syncChildren(session);
  }

  function queueSync(session) {
    const id = session?.id;
    if (!id || queuedParents.has(id)) return;
    queuedParents.add(id);
    queueMicrotask(() => {
      queuedParents.delete(id);
      if (disposed) return;
      const previous = syncChains.get(id) || Promise.resolve();
      const next = previous
        .then(() => reconcileSession(session))
        .catch(() => { /* child gone */ })
        .finally(() => {
          if (syncChains.get(id) === next) syncChains.delete(id);
        });
      syncChains.set(id, next);
    });
  }

  async function askParent(request) {
    const child = request?.agent;
    const parent = rootAgentOf(child, agents);
    if (!child || !parent) return "rejected";
    const key = grantKey(parent, child, request.toolName);
    if (grantFor(key)) return "allowed-once";
    if (!userQuestions || typeof userQuestions.ask !== "function") return "rejected";

    const toolName = String(request.toolName || "工具");
    const question = {
      id: "subagent-approval",
      header: "子代理审批",
      question: `子代理 ${child.id.slice(0, 8)} 请求执行 ${toolName}`,
      detail: String(request.reason || request.displayReason || "该操作需要你的批准。"),
      options: [
        { label: ALLOW_ONCE, description: "只允许当前这一次调用" },
        { label: ALLOW_SESSION, description: "本会话内允许同一子代理的同一工具" },
        { label: REJECT, description: "拒绝当前调用" },
      ],
      multiSelect: false,
    };
    const answer = await userQuestions.ask({
      agent: parent,
      questions: [question],
      timeoutMs,
      signal: request.signal,
    });
    if (isSessionGrant(answer)) rememberGrant(key, parent, child);
    return decisionFromAnswer(answer, { sessionGrant });
  }

  // Every subagent stays pinned to its parent's current permission state.
  // This covers fresh creation and resume alike; drift is pulled back on the
  // next pass, and an unreachable parent fails closed to the tightest preset.
  const offCreated = ctx.on("agent/created", ({ agent }) => {
    if (!isSubagent(agent)) return;
    if (children.has(agent)) return;
    const originalPreset = permissionPresets?.current?.(agent.session);
    children.set(agent, { originalPreset, appliedPreset: null, changed: false });
    queueSync(agent.session);
  }, { global: true, prepend: true });

  const offSession = ctx.on("session/event", (session, event) => {
    if (event?.type !== "permission/preset"
      && event?.type !== "sandbox/mode"
      && event?.type !== "approval/policy") return;
    queueSync(session);
  }, { global: true, prepend: true });

  const offApproval = ctx.on("approval/request", async (request, next) => {
    if (!isSubagent(request?.agent)) return next();
    const root = rootAgentOf(request.agent, agents);
    const key = grantKey(root, request.agent, request.toolName);
    if (!key) return "rejected";
    if (grantFor(key)) return "allowed-once";
    // Serialize same child/tool requests: each request gets its own answer;
    // an earlier "allow once" must not silently authorize a later call.
    const previous = pending.get(key);
    const current = (async () => {
      if (previous) {
        try { await previous; } catch { /* the previous request settled; this one still asks */ }
      }
      return askParent(request);
    })();
    pending.set(key, current);
    try {
      return await current;
    } catch {
      return "rejected";
    } finally {
      if (pending.get(key) === current) pending.delete(key);
    }
  }, { global: true, prepend: true });

  const offDisposed = ctx.on("agent/disposed", ({ agent }) => {
    children.delete(agent);
    for (const [key, row] of grants) {
      if (row.rootId === agent?.id || row.childId === agent?.id) grants.delete(key);
    }
  }, { global: true });

  // Sessions that already exist when the plugin loads are aligned too.
  if (typeof agents?.list === "function") {
    for (const agent of agents.list()) {
      if (isSubagent(agent)) queueSync(agent.session);
    }
  }

  ctx.effect(() => () => {
    disposed = true;
    try { offCreated?.(); } catch { /* ignore */ }
    try { offSession?.(); } catch { /* ignore */ }
    try { offApproval?.(); } catch { /* ignore */ }
    try { offDisposed?.(); } catch { /* ignore */ }
    for (const [child, row] of children) {
      if (!row.changed || !row.originalPreset || row.originalPreset === "custom") continue;
      try {
        if (agents?.get?.(child.id)
          && row.appliedPreset
          && permissionPresets?.current?.(child.session) === row.appliedPreset) {
          permissionPresets?.set?.(child.session, row.originalPreset);
        }
      } catch { /* child gone */ }
    }
    grants.clear();
    pending.clear();
    syncChains.clear();
    queuedParents.clear();
  });
}
