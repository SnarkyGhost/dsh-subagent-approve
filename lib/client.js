window.__ModuleLoader__.load({
  id: "dsh-subagent-approve",
  factory: (require) => {
    const module = { exports: {} };
    const exports = module.exports;
    Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });

    function apply(ctx) {
      const sessions = ctx.sessions;
      if (!sessions?.list?.getSnapshot || !sessions.list.subscribe) return;

      const watches = new Map();
      const held = new Map();

      function childrenOf(parentId, binding) {
        const face = binding?.session?.projections?.faceOf?.("subagentCatalog");
        const value = face?.getSnapshot?.();
        if (Array.isArray(value)) return value;
        return sessions.list.getSnapshot().projectionsBySession?.[parentId]?.values?.subagentCatalog ?? [];
      }

      function resyncChildren(parentId, binding) {
        for (const child of childrenOf(parentId, binding)) {
          if (!child?.id || child.mode === "external") continue;
          const childBinding = sessions.binding?.(child.id);
          if (typeof childBinding?.session?.resync === "function") {
            try { void childBinding.session.resync(); } catch { /* session closed */ }
            continue;
          }
          if (typeof sessions.retain === "function" && !held.has(child.id)) {
            try {
              const reference = sessions.retain(child.id, {
                source: "subagentApprove",
                connection: true,
              });
              held.set(child.id, reference);
              void reference.ready?.catch?.(() => {
                held.delete(child.id);
                try { reference.release?.(); } catch { /* already released */ }
              });
            } catch { /* not addressable */ }
          }
        }
      }

      function syncWatches() {
        const state = sessions.list.getSnapshot();
        const ids = new Set(Object.keys(state.byId ?? state.projectionsBySession ?? {}));
        for (const id of ids) {
          if (watches.has(id)) continue;
          const binding = sessions.binding?.(id);
          const face = binding?.session?.projections?.faceOf?.("permissions");
          if (!face?.subscribe) continue;
          watches.set(id, face.subscribe(() => resyncChildren(id, binding)));
        }
        for (const [id, off] of watches) {
          if (ids.has(id)) continue;
          off();
          watches.delete(id);
        }
      }

      syncWatches();
      const unsubscribe = sessions.list.subscribe(syncWatches);
      ctx.effect(() => () => {
        unsubscribe();
        for (const off of watches.values()) off();
        watches.clear();
        for (const reference of held.values()) {
          try { reference.release?.(); } catch { /* already released */ }
        }
        held.clear();
      });
    }

    exports.inject = ["sessions"];
    exports.apply = apply;
    return module.exports;
  },
});
