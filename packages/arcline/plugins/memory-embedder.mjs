// packages/memory/memory-embedder/src/index.ts
import z from "@deepseek-ai/schemastery";

// packages/memory/memory/src/index.ts
import { Service } from "@deepseek-ai/cordis";
var EmbeddingService = class extends Service {
  constructor(ctx) {
    super(ctx, "embeddings");
  }
};

// packages/memory/memory-embedder/src/index.ts
var Config = z.object({
  mode: z.union(["local-hash", "openai-compatible", "ollama"]).default("local-hash"),
  dimensions: z.number().step(1).min(32).max(4096).default(384),
  model: z.string().default("all-minilm"),
  endpoint: z.string().default("http://127.0.0.1:11434"),
  apiKey: z.string().default(""),
  timeoutMs: z.number().step(100).min(500).max(12e4).default(1e4),
  fallbackToLocal: z.boolean().default(true)
});
function resolveConfig(config) {
  return {
    mode: config.mode ?? "local-hash",
    dimensions: config.dimensions ?? 384,
    model: config.model ?? "all-minilm",
    endpoint: (config.endpoint ?? "http://127.0.0.1:11434").replace(/\/+$/, ""),
    apiKey: config.apiKey ?? "",
    timeoutMs: config.timeoutMs ?? 1e4,
    fallbackToLocal: config.fallbackToLocal ?? true
  };
}
function fnv1a(input, seed = 2166136261) {
  let hash = seed >>> 0;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 16777619) >>> 0;
  }
  return hash;
}
function normalizeVector(vec) {
  let sumSq = 0;
  for (let i = 0; i < vec.length; i++) {
    const v = vec[i];
    sumSq += v * v;
  }
  if (sumSq > 0) {
    const invNorm = 1 / Math.sqrt(sumSq);
    for (let i = 0; i < vec.length; i++) {
      vec[i] = vec[i] * invNorm;
    }
  }
  return vec;
}
function localHashEmbed(text, dimensions) {
  const vec = new Float32Array(dimensions);
  const normalized = text.toLowerCase().trim();
  if (normalized.length === 0) return vec;
  const tokens = normalized.split(/[^a-z0-9_]+/).filter((t) => t.length > 0);
  for (const token of tokens) {
    const idx = fnv1a(token) % dimensions;
    const sign = (fnv1a(token, 2654435769) & 1) === 0 ? 1 : -1;
    vec[idx] = vec[idx] + sign * 2;
    if (token.length >= 3) {
      for (let i = 0; i <= token.length - 3; i++) {
        const tri = token.slice(i, i + 3);
        const triIdx = fnv1a(tri, 1367130551) % dimensions;
        const triSign = (fnv1a(tri, 668265263) & 1) === 0 ? 1 : -1;
        vec[triIdx] = vec[triIdx] + triSign * 0.5;
      }
    }
  }
  for (let i = 0; i + 1 < tokens.length; i++) {
    const bigram = `${tokens[i]}_${tokens[i + 1]}`;
    const idx = fnv1a(bigram, 2246822507) % dimensions;
    vec[idx] = vec[idx] + 1.25;
  }
  return normalizeVector(vec);
}
var MemoryEmbedderProvider = class extends EmbeddingService {
  dimensions;
  modelId;
  cfg;
  constructor(ctx, cfg) {
    super(ctx);
    this.cfg = cfg;
    this.dimensions = cfg.dimensions;
    this.modelId = cfg.mode === "local-hash" ? `local-hash-${cfg.dimensions}` : cfg.model;
  }
  async embed(texts) {
    if (texts.length === 0) return [];
    if (this.cfg.mode === "local-hash") {
      return texts.map((t) => localHashEmbed(t, this.cfg.dimensions));
    }
    try {
      if (this.cfg.mode === "ollama") {
        return await this.embedOllama(texts);
      }
      return await this.embedOpenAi(texts);
    } catch (error) {
      if (!this.cfg.fallbackToLocal) throw error;
      return texts.map((t) => localHashEmbed(t, this.cfg.dimensions));
    }
  }
  async embedOllama(texts) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.cfg.timeoutMs);
    try {
      const response = await fetch(`${this.cfg.endpoint}/api/embed`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ model: this.cfg.model, input: texts }),
        signal: controller.signal
      });
      if (!response.ok) {
        throw new Error(`Ollama embed failed (${response.status}): ${await response.text()}`);
      }
      const data = await response.json();
      if (!Array.isArray(data.embeddings) || data.embeddings.length !== texts.length) {
        throw new Error("Ollama embed returned malformed embeddings array");
      }
      return data.embeddings.map((arr) => normalizeVector(Float32Array.from(arr)));
    } finally {
      clearTimeout(timer);
    }
  }
  async embedOpenAi(texts) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.cfg.timeoutMs);
    try {
      const headers = { "content-type": "application/json" };
      if (this.cfg.apiKey.length > 0) {
        headers["authorization"] = `Bearer ${this.cfg.apiKey}`;
      }
      const response = await fetch(`${this.cfg.endpoint}/v1/embeddings`, {
        method: "POST",
        headers,
        body: JSON.stringify({ model: this.cfg.model, input: texts }),
        signal: controller.signal
      });
      if (!response.ok) {
        throw new Error(`OpenAI-compatible embed failed (${response.status}): ${await response.text()}`);
      }
      const data = await response.json();
      if (!Array.isArray(data.data) || data.data.length !== texts.length) {
        throw new Error("OpenAI-compatible embed returned malformed data array");
      }
      const sorted = [...data.data].sort((a, b) => a.index - b.index);
      return sorted.map((item) => normalizeVector(Float32Array.from(item.embedding)));
    } finally {
      clearTimeout(timer);
    }
  }
};
var name = "memory-embedder";
function apply(ctx, config = {}) {
  const resolved = resolveConfig(config);
  ctx.plugin(MemoryEmbedderProvider, resolved);
}
export {
  Config,
  apply,
  localHashEmbed,
  name,
  normalizeVector
};
