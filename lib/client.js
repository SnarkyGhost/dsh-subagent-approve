window.__ModuleLoader__.load({
  id: "dsh-subagent-approve",
  factory: (require) => {
    const module = { exports: {} };
    const exports = module.exports;
    Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });

    // The host sync writes children a few microtasks after the parent's
    // permission event; re-read each open child's projections, retrying a
    // bounded number of times until the child's displayed permission catches up.
    const RETRY_DELAYS_MS = [0, 150, 400, 1000, 2500];

    function apply(ctx) {
      const sessions = ctx.sessions;
      const remote = ctx.remote;
      if (!sessions?.list?.getSnapshot || !sessions.list.subscribe) return;
      if (!remote?.session?.projections) return;

      const watches = new Map();
      const timers = new Set();
      let disposed = false;

      function childrenOf(parentId, binding) {
        const face = binding?.session?.projections?.faceOf?.("subagentCatalog");
        const value = face?.getSnapshot?.();
        if (Array.isArray(value)) return value;
        return sessions.list.getSnapshot().projectionsBySession?.[parentId]?.values?.subagentCatalog ?? [];
      }

      function currentValue(binding) {
        try {
          return binding?.session?.projections?.faceOf?.("permissions")?.getSnapshot?.()?.currentValue;
        } catch { return undefined; }
      }

      function childMatches(childId, target) {
        if (target === undefined) return true;
        const childBinding = sessions.binding?.(childId);
        if (!childBinding) return true;
        const value = currentValue(childBinding);
        if (value === undefined) return true;
        return value === target;
      }

      // sessions.refreshProjections() is a one-shot loader: once the child's
      // projections reached 'ready' it returns without reading again. A host
      // side sync on a finished child does not pass through a live Session, so
      // no control frame arrives either. Read the child's projections straight
      // from the Remote and seed them into the store the child view reads.
      async function refreshChild(childId) {
        if (disposed || !sessions.binding?.(childId)) return;
        try {
          const result = await remote.session.projections({ sessionId: childId });
          if (disposed || !result?.ok) return;
          const value = result.value;
          if (!value || value.kind !== "sequenced") return;
          const binding = sessions.binding?.(childId);
          const store = binding?.session?.projections;
          if (typeof store?.seed === "function") {
            store.seed({ values: value.values, asOfSeq: value.asOfSeq });
          }
        } catch { /* view closed or offline */ }
      }

      function refreshChildren(parentId, binding) {
        if (disposed) return;
        const children = childrenOf(parentId, binding)
          .filter((child) => child?.id && child.mode !== "external");
        if (children.length === 0) return;
        const target = currentValue(binding);
        let attempt = 0;

        function round() {
          if (disposed || attempt >= RETRY_DELAYS_MS.length) return;
          const delay = RETRY_DELAYS_MS[attempt++];
          const timer = setTimeout(() => {
            timers.delete(timer);
            if (disposed) return;
            let remaining = children.length;
            let settled = true;
            for (const child of children) {
              Promise.resolve()
                .then(() => refreshChild(child.id))
                .catch(() => {})
                .finally(() => {
                  if (!childMatches(child.id, target)) settled = false;
                  remaining -= 1;
                  if (remaining === 0 && !settled) round();
                });
            }
          }, delay);
          timers.add(timer);
        }
        round();
      }

      function syncWatches() {
        const state = sessions.list.getSnapshot();
        const ids = new Set(Object.keys(state.byId ?? state.projectionsBySession ?? {}));
        for (const id of ids) {
          const binding = sessions.binding?.(id);
          const existing = watches.get(id);
          if (existing && existing.binding === binding) continue;
          if (existing) {
            existing.off();
            watches.delete(id);
          }
          const face = binding?.session?.projections?.faceOf?.("permissions");
          if (!face?.subscribe) continue;
          watches.set(id, { binding, off: face.subscribe(() => refreshChildren(id, binding)) });
        }
        for (const [id, watch] of watches) {
          if (ids.has(id)) continue;
          watch.off();
          watches.delete(id);
        }
      }

      syncWatches();
      const unsubscribe = sessions.list.subscribe(syncWatches);
      ctx.effect(() => () => {
        disposed = true;
        unsubscribe();
        for (const watch of watches.values()) watch.off();
        watches.clear();
        for (const timer of timers) clearTimeout(timer);
        timers.clear();
      });
    }

    exports.inject = ["sessions", "remote", "remote:session"];
    exports.apply = apply;
    return module.exports;
  },
});
