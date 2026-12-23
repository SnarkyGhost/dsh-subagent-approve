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
export const inject = ["approval", "agents", "permissionPresets", "userQuestions"];

const DEFAULT_TIMEOUT_MS = 300_000;

export function apply(ctx, config = {}) {
  const approval = ctx.get("approval");
  const agents = ctx.get("agents");
  const permissionPresets = ctx.get("permissionPresets");
  const userQuestions = ctx.get("userQuestions");
  const timeoutMs = Number(config.timeoutMs) > 0 ? Number(config.timeoutMs) : DEFAULT_TIMEOUT_MS;
  const sessionGrant = config.sessionGrant !== false;
  const children = new Map();
  const grants = new Map();
  const pending = new Map();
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

  function targetPresetFor(parent) {
    if (!parent || !permissionPresets) return null;
    const parentPreset = permissionPresets.current(parent.session);
    if (parentPreset !== "custom") return parentPreset;
    return nativePresetForState(
      permissionPresets.permissionState(parent.session),
      permissionPresets.names || [],
    );
  }

  function applyChildPreset(child, parent) {
    const target = targetPresetFor(parent);
    if (!target) return;
    if (permissionPresets.current(child.session) !== target) {
      permissionPresets.set(child.session, target);
    }
  }

  function syncChildren(parentSession) {
    const parent = agents?.get?.(parentSession?.id);
    if (!parent) return;
    for (const [child] of children) {
      if (child?.session?.header?.parentSession === parentSession.id) {
        try { applyChildPreset(child, parent); } catch { /* child gone */ }
      }
    }
  }

  const queuedParents = new Set();
  function queueSync(parentSession) {
    const id = parentSession?.id;
    if (!id || queuedParents.has(id)) return;
    queuedParents.add(id);
    queueMicrotask(() => {
      queuedParents.delete(id);
      if (!disposed) syncChildren(parentSession);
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

  const offCreated = ctx.on("agent/created", ({ agent }) => {
    if (!isSubagent(agent)) return;
    if (children.has(agent)) return;
    const originalPreset = permissionPresets?.current?.(agent.session);
    children.set(agent, { originalPreset, changed: false });
    queueMicrotask(() => {
      if (disposed) return;
      try {
        const parentId = agent?.session?.header?.parentSession;
        const parent = parentId ? agents?.get?.(parentId) : undefined;
        if (!parent || !permissionPresets) return;
        applyChildPreset(agent, parent);
        const row = children.get(agent);
        if (row) row.changed = true;
      } catch { /* child already gone */ }
    });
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

  ctx.effect(() => () => {
    disposed = true;
    try { offCreated?.(); } catch { /* ignore */ }
    try { offSession?.(); } catch { /* ignore */ }
    try { offApproval?.(); } catch { /* ignore */ }
    try { offDisposed?.(); } catch { /* ignore */ }
    for (const [child, row] of children) {
      if (!row.changed || !row.originalPreset || row.originalPreset === "custom") continue;
      try {
        if (agents?.get?.(child.id)) permissionPresets?.set?.(child.session, row.originalPreset);
      } catch { /* child gone */ }
    }
    grants.clear();
    pending.clear();
  });
}
