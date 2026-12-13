function compareRkasRevision(left, right) {
  const revisionDifference =
    Number(left.revision || 0) - Number(right.revision || 0);
  return (
    revisionDifference ||
    String(left.budget_id || "").localeCompare(String(right.budget_id || ""))
  );
}

export function groupRkasContexts(contexts) {
  const groups = new Map();
  for (const context of contexts) {
    const key = JSON.stringify([
      Number(context.fiscal_year),
      String(context.source_fund_id || ""),
    ]);
    let group = groups.get(key);
    if (!group) {
      group = {
        fiscal_year: context.fiscal_year,
        source_fund_id: context.source_fund_id,
        source_fund_name: context.source_fund_name,
        contexts: [],
      };
      groups.set(key, group);
    }
    group.contexts.push(context);
  }

  return [...groups.values()]
    .map((group) => {
      const revisions = group.contexts.slice().sort(compareRkasRevision);
      const activeRevisions = revisions.filter(
        (context) => context.is_active === true,
      );
      const activeContext = activeRevisions[activeRevisions.length - 1] || null;
      return { ...group, contexts: revisions, activeContext };
    })
    .sort(
      (left, right) =>
        Number(right.fiscal_year) - Number(left.fiscal_year) ||
        String(left.source_fund_name || "").localeCompare(
          String(right.source_fund_name || ""),
        ),
    );
}

export function latestActiveRkasContexts(contexts) {
  return groupRkasContexts(contexts)
    .map((group) => group.activeContext)
    .filter(Boolean);
}
