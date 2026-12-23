window.__ModuleLoader__.load({
  id: "dsh-subagent-approve",
  factory: (require) => {
    const module = { exports: {} };
    const exports = module.exports;
    Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });

    function apply(ctx) {
      ctx.inject(["sessions"], (scope) => {
        const sessions = scope.sessions;
        if (!sessions?.list?.getSnapshot || !sessions.refreshProjections) return;

        const refreshChildren = () => {
          try {
            const state = sessions.list.getSnapshot();
            const ids = new Set();
            for (const projection of Object.values(state.projectionsBySession ?? {})) {
              if (projection?.state !== "ready") continue;
              for (const child of projection.values?.subagentCatalog ?? []) {
                if (child?.id) ids.add(child.id);
              }
            }
            for (const id of ids) void sessions.refreshProjections(id);
          } catch {
            /* projection not ready yet */
          }
        };

        const timer = setInterval(refreshChildren, 1000);
        refreshChildren();
        scope.effect(() => () => {
          clearInterval(timer);
        });
      });
    }

    exports.apply = apply;
    return module.exports;
  },
});
