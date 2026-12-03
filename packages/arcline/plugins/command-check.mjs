// packages/memory/command-check/src/index.ts
import z from "@deepseek-ai/schemastery";
import { CommandDefinitionId } from "@deepseek-ai/dsh-commands/brand";
var Config = z.object({
  defaultBudgetTokens: z.number().step(1).min(64).max(32768).default(1500),
  defaultTopK: z.number().step(1).min(1).max(20).default(5)
});
function resolveConfig(config) {
  return {
    defaultBudgetTokens: config.defaultBudgetTokens ?? 1500,
    defaultTopK: config.defaultTopK ?? 5
  };
}
async function executeCheck(ctx, invocation, cfg) {
  const query = invocation.rawInput.trim();
  if (query.length === 0) {
    const stats = await ctx.memory.stats();
    const recent = await ctx.memory.inspectWarm("", 3);
    const recentLines = recent.length === 0 ? "No Warm Memory entries indexed yet." : recent.map((w, i) => `  ${i + 1}. [${w.sourceId}] ${w.summary}`).join("\n");
    return {
      kind: "success",
      text: [
        `ARCline External Memory Status (${stats.dbPath}):`,
        `  Sources: ${stats.totalSources} | Cold Chunks: ${stats.totalColdChunks} (~${stats.totalColdTokens} tokens) | Warm Entries: ${stats.totalWarmEntries}`,
        "Recent Warm Summaries:",
        recentLines,
        "Usage: /check <query> to retrieve relevant historical records."
      ].join("\n")
    };
  }
  const result = await ctx.memory.retrieve(
    { query, topK: cfg.defaultTopK },
    cfg.defaultBudgetTokens
  );
  if (result.hits.length === 0) {
    return {
      kind: "success",
      text: `No matching Cold/Warm memory records found for "${query}" (${result.durationMs}ms).`
    };
  }
  const formatted = result.hits.map((hit, idx) => {
    const rankMeta = [
      hit.bm25Rank !== void 0 ? `bm25=#${hit.bm25Rank}` : void 0,
      hit.vectorRank !== void 0 ? `vec=#${hit.vectorRank}` : void 0
    ].filter(Boolean).join(", ");
    return [
      `${idx + 1}. [${hit.sourceKind}] ${hit.title} (score=${hit.score.toFixed(4)}${rankMeta ? `, ${rankMeta}` : ""}, ${hit.tokenCount} tok)`,
      `   Warm Summary: ${hit.summary}`,
      `   Cold Content: ${hit.content}`
    ].join("\n");
  }).join("\n\n");
  return {
    kind: "success",
    text: `Found ${result.hits.length} memory record(s) (${result.totalTokensInjected}/${result.budgetTokens} tokens, ${result.durationMs}ms):

${formatted}`
  };
}
var name = "command-check";
var inject = ["commands", "memory"];
function apply(ctx, config = {}) {
  const resolved = resolveConfig(config);
  const active = /* @__PURE__ */ new Set();
  const handler = (invocation) => {
    const operation = executeCheck(ctx, invocation, resolved);
    active.add(operation);
    const retire = () => {
      active.delete(operation);
    };
    void operation.then(retire, retire);
    return operation;
  };
  ctx.effect(function* () {
    yield async () => {
      await Promise.allSettled(active);
    };
    yield ctx.commands.register({
      definitionId: CommandDefinitionId("@deepseek-ai/dsh-command-check"),
      name: "check",
      description: "Search and retrieve historical context from ARCline external memory",
      input: { hint: "<query> (or omit for memory status)" },
      handler
    });
  }, "command-check lifecycle");
}
export {
  Config,
  apply,
  inject,
  name
};
