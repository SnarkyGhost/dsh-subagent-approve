// Client-side freshness for child permission chips. The host plugin writes
// permission/preset + knobs into a child Session; the subagent panel only
// re-reads projections when asked, so refresh child projections after parent
// catalog changes and on a short fallback interval.

export function apply(ctx) {
  const sessions = ctx.sessions;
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
  ctx.effect(() => () => {
    clearInterval(timer);
  });
}
