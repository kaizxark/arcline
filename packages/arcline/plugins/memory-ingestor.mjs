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
function chunkText(text, maxTokens = 400, overlapTokens = 64) {
  const cleaned = text.trim();
  if (cleaned.length === 0) return [];
  if (estimateTokens(cleaned) <= maxTokens) return [cleaned];
  const maxChars = Math.max(128, maxTokens * 4);
  const overlapChars = Math.max(0, Math.min(Math.floor(maxChars / 2), overlapTokens * 4));
  const paragraphs = cleaned.split(/\n{2,}/);
  const chunks = [];
  let current = "";
  const pushChunk = (value) => {
    const t = value.trim();
    if (t.length > 0) chunks.push(t);
  };
  for (const para of paragraphs) {
    if (para.length > maxChars) {
      if (current.length > 0) {
        pushChunk(current);
        current = "";
      }
      let start = 0;
      while (start < para.length) {
        let end = Math.min(para.length, start + maxChars);
        if (end < para.length) {
          const lastSpace = para.lastIndexOf(" ", end);
          if (lastSpace > start + Math.floor(maxChars * 0.5)) {
            end = lastSpace;
          }
        }
        pushChunk(para.slice(start, end));
        if (end >= para.length) break;
        start = Math.max(end - overlapChars, start + 1);
      }
      continue;
    }
    const candidate = current.length === 0 ? para : `${current}

${para}`;
    if (candidate.length <= maxChars) {
      current = candidate;
    } else {
      pushChunk(current);
      const tail = overlapChars > 0 ? current.slice(-overlapChars) : "";
      current = tail.length > 0 ? `${tail}

${para}` : para;
    }
  }
  if (current.length > 0) pushChunk(current);
  return chunks;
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
function resolveConfig(config) {
  return {
    autoIngestTurns: config.autoIngestTurns ?? true,
    chunkSizeTokens: config.chunkSizeTokens ?? 400,
    chunkOverlapTokens: config.chunkOverlapTokens ?? 64,
    minTurnChars: config.minTurnChars ?? 40
  };
}
async function ingestDocumentText(ctx, input, chunkSizeTokens = 400, overlapTokens = 64) {
  const parts = chunkText(input.content, chunkSizeTokens, overlapTokens);
  const chunks = parts.map((content, chunkIndex) => {
    const { summary, keywords } = extractWarmSummary(content);
    return {
      chunkIndex,
      content,
      summary,
      keywords,
      tokenCount: estimateTokens(content)
    };
  });
  return ctx.memory.ingest({
    sourceKind: "document",
    ...input.sessionId !== void 0 ? { sessionId: input.sessionId } : {},
    title: input.title,
    ...input.metadata !== void 0 ? { metadata: input.metadata } : {},
    chunks
  });
}
function extractEventText(event) {
  if (event.type === "user/message") {
    const content = event.data.content;
    if (typeof content === "string") return content;
    if (!Array.isArray(content)) return "";
    return content.map((p) => typeof p === "object" && p !== null && "text" in p && typeof p.text === "string" ? p.text : "").filter((s) => s.length > 0).join("\n");
  }
  if (event.type === "assistant/message") {
    const data = event.data;
    if (typeof data.text === "string") return data.text;
    if (Array.isArray(data.stream?.frames)) {
      return data.stream.frames.map((f) => typeof f.text === "string" ? f.text : "").filter((s) => s.length > 0).join("");
    }
    return "";
  }
  return "";
}
var name = "memory-ingestor";
var inject = ["memory"];
function apply(ctx, config = {}) {
  const resolved = resolveConfig(config);
  if (!resolved.autoIngestTurns) return;
  const turnBuffers = /* @__PURE__ */ new Map();
  const pending = /* @__PURE__ */ new Set();
  const track = (op) => {
    pending.add(op);
    const done = () => {
      pending.delete(op);
    };
    void op.then(done, done);
  };
  ctx.effect(function* () {
    yield async () => {
      await Promise.allSettled(pending);
    };
    yield ctx.on("session/event", (session, event) => {
      const sessionId = session.id;
      if (event.type === "user/message" || event.type === "assistant/message") {
        if (event.type === "user/message" && typeof event.data.source === "object" && event.data.source !== null && "kind" in event.data.source && event.data.source.kind === "memory-retrieval") {
          return;
        }
        const text = extractEventText(event);
        if (text.length === 0) return;
        const role = event.type === "user/message" ? "User" : "Assistant";
        let buf = turnBuffers.get(sessionId);
        if (buf === void 0) {
          buf = { seqStart: event.seq, lines: [] };
          turnBuffers.set(sessionId, buf);
        }
        buf.lines.push(`${role}: ${text}`);
      } else if (event.type === "turn/end") {
        const buf = turnBuffers.get(sessionId);
        turnBuffers.delete(sessionId);
        if (buf === void 0) return;
        const combined = buf.lines.join("\n\n");
        if (combined.length < resolved.minTurnChars) return;
        const parts = chunkText(combined, resolved.chunkSizeTokens, resolved.chunkOverlapTokens);
        const chunks = parts.map((content, chunkIndex) => {
          const { summary, keywords } = extractWarmSummary(content);
          return {
            chunkIndex,
            content,
            summary,
            keywords,
            tokenCount: estimateTokens(content),
            seqStart: buf.seqStart,
            seqEnd: event.seq
          };
        });
        track(
          ctx.memory.ingest({
            sourceKind: "session",
            sessionId,
            title: `Session turn seq ${buf.seqStart}-${event.seq}`,
            chunks
          }).then(() => void 0)
        );
      } else if (event.type === "compaction/summary") {
        const rawEvent = event;
        const data = rawEvent.data ?? {};
        const summaryText = Array.isArray(data.summary) ? data.summary.map((b) => typeof b.text === "string" ? b.text : "").filter(Boolean).join("\n") : "";
        if (summaryText.length >= resolved.minTurnChars) {
          const { summary, keywords } = extractWarmSummary(summaryText);
          track(
            ctx.memory.ingest({
              sourceKind: "session",
              sessionId,
              title: `Compaction summary seq ${data.shadowedRange?.start ?? 0}-${data.shadowedRange?.end ?? rawEvent.seq}`,
              chunks: [{
                chunkIndex: 0,
                content: summaryText,
                summary,
                keywords,
                tokenCount: estimateTokens(summaryText),
                ...data.shadowedRange?.start !== void 0 ? { seqStart: data.shadowedRange.start } : {},
                ...data.shadowedRange?.end !== void 0 ? { seqEnd: data.shadowedRange.end } : {}
              }]
            }).then(() => void 0)
          );
        }
      }
    });
  }, "memory-ingestor lifecycle");
}
export {
  Config,
  apply,
  chunkText,
  estimateTokens,
  extractWarmSummary,
  ingestDocumentText,
  inject,
  name
};
