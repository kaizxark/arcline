// packages/memory/tool-memory/src/index.ts
import { randomUUID } from "node:crypto";
import z2 from "@deepseek-ai/schemastery";
import { defineTool } from "@deepseek-ai/dsh-tools";
import { MessageId } from "@deepseek-ai/dsh-llm";

// packages/memory/memory/src/index.ts
import { Service } from "@deepseek-ai/cordis";
function memoryRetrievalSource(query, chunkIds) {
  return { kind: "memory-retrieval", query, chunkIds };
}

// packages/memory/memory-ingestor/src/index.ts
import z from "@deepseek-ai/schemastery";

// packages/memory/memory-ingestor/src/chunker.ts
var STOPWORDS = /* @__PURE__ */ new Set([
  "the",
  "a",
  "an",
  "and",
  "or",
  "but",
  "in",
  "on",
  "at",
  "to",
  "for",
  "of",
  "with",
  "by",
  "from",
  "is",
  "are",
  "was",
  "were",
  "be",
  "been",
  "being",
  "have",
  "has",
  "had",
  "do",
  "does",
  "did",
  "will",
  "would",
  "could",
  "should",
  "may",
  "might",
  "can",
  "this",
  "that",
  "these",
  "those",
  "it",
  "its",
  "as",
  "if",
  "then",
  "else",
  "when",
  "where",
  "which",
  "who",
  "what",
  "how",
  "not"
]);
function estimateTokens(text) {
  const trimmed = text.trim();
  if (trimmed.length === 0) return 0;
  return Math.max(1, Math.ceil(trimmed.length / 4));
}
function extractWarmSummary(text, maxSummaryChars = 240) {
  const cleaned = text.replace(/\s+/g, " ").trim();
  const freq = /* @__PURE__ */ new Map();
  for (const raw of cleaned.toLowerCase().split(/[^a-z0-9_.-]+/)) {
    if (raw.length < 3 || STOPWORDS.has(raw)) continue;
    freq.set(raw, (freq.get(raw) ?? 0) + 1);
  }
  const topKeywords = [...freq.entries()].sort((a, b) => b[1] - a[1]).slice(0, 12).map(([word]) => word).join(" ");
  const sentences = cleaned.split(/(?<=[.!?])\s+/).filter((s) => s.length > 0);
  if (sentences.length <= 1) {
    const summary2 = cleaned.length <= maxSummaryChars ? cleaned : `${cleaned.slice(0, maxSummaryChars - 3)}...`;
    return { summary: summary2, keywords: topKeywords };
  }
  const scored = sentences.map((sentence, idx) => {
    const words = sentence.toLowerCase().split(/[^a-z0-9_.-]+/);
    let score = idx === 0 ? 2 : 0;
    for (const w of words) {
      score += freq.get(w) ?? 0;
    }
    return { sentence, idx, score: score / Math.max(1, Math.sqrt(words.length)) };
  });
  scored.sort((a, b) => b.score - a.score);
  const chosen = [];
  let len = 0;
  for (const item of scored) {
    if (len + item.sentence.length + 1 > maxSummaryChars && chosen.length > 0) continue;
    chosen.push({ sentence: item.sentence, idx: item.idx });
    len += item.sentence.length + 1;
    if (len >= maxSummaryChars) break;
  }
  chosen.sort((a, b) => a.idx - b.idx);
  const summary = chosen.map((c) => c.sentence).join(" ");
  return {
    summary: summary.length <= maxSummaryChars ? summary : `${summary.slice(0, maxSummaryChars - 3)}...`,
    keywords: topKeywords
  };
}

// packages/memory/memory-ingestor/src/index.ts
var Config = z.object({
  autoIngestTurns: z.boolean().default(true),
  chunkSizeTokens: z.number().step(1).min(64).max(4096).default(400),
  chunkOverlapTokens: z.number().step(1).min(0).max(1024).default(64),
  minTurnChars: z.number().step(1).min(1).default(40)
});

// packages/memory/tool-memory/src/index.ts
var Config2 = z2.object({
  autoRetrievePreStep: z2.boolean().default(true),
  autoRetrieveMinScore: z2.number().min(0).default(0.015),
  autoRetrieveBudgetTokens: z2.number().step(1).min(64).max(16384).default(800),
  toolMaxTokens: z2.number().step(1).min(64).max(32768).default(1500),
  defaultTopK: z2.number().step(1).min(1).max(20).default(4)
});
function resolveConfig(config) {
  return {
    autoRetrievePreStep: config.autoRetrievePreStep ?? true,
    autoRetrieveMinScore: config.autoRetrieveMinScore ?? 0.015,
    autoRetrieveBudgetTokens: config.autoRetrieveBudgetTokens ?? 800,
    toolMaxTokens: config.toolMaxTokens ?? 1500,
    defaultTopK: config.defaultTopK ?? 4
  };
}
var TEXT_OUTPUT = {
  schema: { type: "string" },
  render: (_args, value) => [{ type: "text", text: value }]
};
var PROMPT_TEXT = "You have access to ARCline External Memory (Warm + Cold tiers). When prior conversation details, earlier decisions, or ingested document facts are missing from your active context, call `memory_retrieve` with a concise search query instead of guessing. Use `memory_store` to persist important facts or decisions.";
function extractUserText(messages) {
  const parts = [];
  for (const msg of messages) {
    if (typeof msg.content === "string") {
      parts.push(msg.content);
      continue;
    }
    if (Array.isArray(msg.content)) {
      for (const block of msg.content) {
        if (typeof block === "object" && block !== null && block.type === "text" && typeof block.text === "string") {
          parts.push(block.text);
        }
      }
    }
  }
  return parts.join("\n").trim();
}
var name = "tool-memory";
var inject = ["tools", "systemPrompt", "memory"];
function apply(ctx, config = {}) {
  const resolved = resolveConfig(config);
  ctx.systemPrompt.section({
    name: "tool:memory",
    order: ctx.systemPrompt.getSectionOrder("TOOL_SESSION_QUERY") + 10,
    text: PROMPT_TEXT
  });
  ctx.tools.register(defineTool({
    name: "memory_retrieve",
    description: "Search Warm Memory (hybrid BM25 + semantic) and retrieve original Cold Memory records within context budget.",
    parameters: {
      query: { type: "string", required: true, description: "Focused search query for historical context or documents." },
      mode: {
        type: "string",
        enum: ["hybrid", "bm25", "vector"],
        description: "Retrieval mode (default: hybrid)."
      },
      maxTokens: {
        type: "integer",
        description: "Maximum tokens of Cold Memory to return."
      }
    },
    output: TEXT_OUTPUT,
    isConcurrencySafe: () => true,
    presentCall: (args) => ({
      card: "generic",
      kind: "search",
      title: "Retrieve external memory",
      rawInput: String(args.query ?? "")
    }),
    execute: async (args) => {
      const query = String(args.query ?? "").trim();
      if (query.length === 0) return "Empty query.";
      const budget = typeof args.maxTokens === "number" && args.maxTokens > 0 ? Math.min(args.maxTokens, resolved.toolMaxTokens) : resolved.toolMaxTokens;
      const mode = args.mode ?? "hybrid";
      const result = await ctx.memory.retrieve(
        { query, mode, topK: resolved.defaultTopK },
        budget
      );
      if (result.hits.length === 0) {
        return `No relevant external memory found for "${query}".`;
      }
      const header = `Retrieved ${result.hits.length} Cold Memory chunk(s) (${result.totalTokensInjected}/${result.budgetTokens} tokens, ${result.durationMs}ms):`;
      return `${header}

${ctx.memory.formatHitsForContext(result.hits)}`;
    }
  }));
  ctx.tools.register(defineTool({
    name: "memory_store",
    description: "Persist an important fact, decision, or note directly into ARCline Cold + Warm external memory.",
    parameters: {
      title: { type: "string", required: true, description: "Short descriptive title for the memory note." },
      content: { type: "string", required: true, description: "Exact details to preserve in Cold Memory." }
    },
    output: TEXT_OUTPUT,
    presentCall: (args) => ({
      card: "generic",
      kind: "other",
      title: `Store memory: ${String(args.title ?? "")}`,
      rawInput: String(args.content ?? "")
    }),
    execute: async (args) => {
      const title = String(args.title ?? "").trim();
      const content = String(args.content ?? "").trim();
      if (title.length === 0 || content.length === 0) {
        return "Both title and content are required.";
      }
      const { summary, keywords } = extractWarmSummary(content);
      const sourceId = await ctx.memory.ingest({
        sourceKind: "note",
        title,
        chunks: [{
          chunkIndex: 0,
          content,
          summary,
          keywords,
          tokenCount: estimateTokens(content)
        }]
      });
      return `Stored in Cold + Warm memory (sourceId=${sourceId}).`;
    }
  }));
  if (resolved.autoRetrievePreStep) {
    ctx.on("agent/pre-step", async (payload, next) => {
      if (payload.step !== 0 || payload.messages.length === 0) {
        return next();
      }
      const alreadyInjected = payload.messages.some(
        (m) => typeof m.source === "object" && m.source !== null && "kind" in m.source && m.source.kind === "memory-retrieval"
      );
      if (alreadyInjected) return next();
      const query = extractUserText(payload.messages);
      if (query.length < 8) return next();
      const result = await ctx.memory.retrieve(
        {
          query,
          topK: resolved.defaultTopK,
          minScore: resolved.autoRetrieveMinScore
        },
        resolved.autoRetrieveBudgetTokens
      );
      if (result.hits.length === 0) return next();
      const formatted = ctx.memory.formatHitsForContext(result.hits);
      const injectedMsg = {
        id: MessageId(`mem_${randomUUID()}`),
        role: "user",
        content: [
          {
            type: "text",
            text: `[ARCline Retrieved External Memory \u2014 ${result.hits.length} hit(s), ${result.totalTokensInjected} tokens]
${formatted}`
          }
        ],
        source: memoryRetrievalSource(query, result.hits.map((h) => h.chunkId))
      };
      payload.messages.unshift(injectedMsg);
      return next();
    });
  }
}
export {
  Config2 as Config,
  apply,
  inject,
  name
};
