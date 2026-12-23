export const ALLOW_ONCE = "允许一次";
export const ALLOW_SESSION = "本会话持续允许";
export const REJECT = "拒绝";

export function isSubagent(agent) {
  const header = agent?.session?.header;
  return header?.origin === "subagent" && Boolean(header?.parentSession);
}

export function rootAgentOf(agent, agents) {
  let current = agent;
  const seen = new Set();
  while (current?.session?.header?.parentSession) {
    const id = current.session.header.parentSession;
    if (seen.has(id)) return null;
    seen.add(id);
    const parent = agents?.get?.(id);
    if (!parent) return null;
    current = parent;
  }
  return current || null;
}

export function nativePresetForState(state, available = []) {
  const sandbox = state?.sandbox;
  const approval = state?.approval;
  if (sandbox === "danger-full-access") {
    return approval === "ask" && available.includes("auto")
      ? "auto"
      : "danger-full-access";
  }
  if (sandbox === "read-only") return "read-only";
  if (sandbox === "workspace-write") return "workspace-write";
  return available.includes("workspace-write") ? "workspace-write" : "danger-full-access";
}

export function grantKey(root, child, toolName) {
  if (!root?.id || !child?.id) return "";
  return `${root.id}\u0000${child.id}\u0000${String(toolName || "tool")}`;
}

export function decisionFromAnswer(answer, { sessionGrant = true } = {}) {
  const item = Array.isArray(answer?.answers)
    ? answer.answers.find((entry) => entry?.id === "subagent-approval")
    : null;
  if (!item || !Array.isArray(item.selected)) return "rejected";
  const selected = item.selected[0] || "";
  if (selected === ALLOW_ONCE) return "allowed-once";
  if (selected === ALLOW_SESSION && sessionGrant) return "allowed-once";
  return "rejected";
}

export function isSessionGrant(answer) {
  const item = Array.isArray(answer?.answers)
    ? answer.answers.find((entry) => entry?.id === "subagent-approval")
    : null;
  return Boolean(item && Array.isArray(item.selected) && item.selected[0] === ALLOW_SESSION);
}
