/**
 * Embedding provider (`ctx.embeddings`) supporting OpenAI-compatible endpoints,
 * Ollama `/api/embed`, and a deterministic local CPU feature-hash fallback.
 * @module @deepseek-ai/dsh-memory-embedder
 */

import { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import { EmbeddingService } from '@deepseek-ai/dsh-memory'

/** Supported embedding backend modes. */
export type EmbeddingProviderMode = 'local-hash' | 'openai-compatible' | 'ollama'

/** Deployment-configurable options for `ctx.embeddings`. */
export interface MemoryEmbedderConfig {
  /** Embedding backend mode. Defaults to `'local-hash'`. */
  mode?: EmbeddingProviderMode
  /** Vector dimensionality (used by `local-hash` and for validation). Defaults to `384`. */
  dimensions?: number
  /** Model identifier sent to HTTP embedding endpoints. Defaults to `'all-minilm'`. */
  model?: string
  /** Base URL for `openai-compatible` or `ollama` mode (e.g. `http://127.0.0.1:11434`). */
  endpoint?: string
  /** Optional bearer token for `openai-compatible` endpoints. */
  apiKey?: string
  /** Request timeout in milliseconds for HTTP embedding calls. Defaults to `10000`. */
  timeoutMs?: number
  /** Whether to fall back to `local-hash` if an HTTP endpoint is unreachable. Defaults to `true`. */
  fallbackToLocal?: boolean
}

/** Schemastery schema for `memory-embedder` configuration. */
export const Config: z<MemoryEmbedderConfig> = z.object({
  mode: z.union(['local-hash', 'openai-compatible', 'ollama']).default('local-hash'),
  dimensions: z.number().step(1).min(32).max(4096).default(384),
  model: z.string().default('all-minilm'),
  endpoint: z.string().default('http://127.0.0.1:11434'),
  apiKey: z.string().default(''),
  timeoutMs: z.number().step(100).min(500).max(120_000).default(10_000),
  fallbackToLocal: z.boolean().default(true),
})

interface ResolvedEmbedderConfig {
  readonly mode: EmbeddingProviderMode
  readonly dimensions: number
  readonly model: string
  readonly endpoint: string
  readonly apiKey: string
  readonly timeoutMs: number
  readonly fallbackToLocal: boolean
}

function resolveConfig(config: MemoryEmbedderConfig): ResolvedEmbedderConfig {
  return {
    mode: config.mode ?? 'local-hash',
    dimensions: config.dimensions ?? 384,
    model: config.model ?? 'all-minilm',
    endpoint: (config.endpoint ?? 'http://127.0.0.1:11434').replace(/\/+$/, ''),
    apiKey: config.apiKey ?? '',
    timeoutMs: config.timeoutMs ?? 10_000,
    fallbackToLocal: config.fallbackToLocal ?? true,
  }
}

/** FNV-1a 32-bit hash for deterministic feature projection. */
function fnv1a(input: string, seed = 0x811c9dc5): number {
  let hash = seed >>> 0
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193) >>> 0
  }
  return hash
}

/** L2-normalize a vector in place so cosine similarity equals dot product. */
export function normalizeVector(vec: Float32Array): Float32Array {
  let sumSq = 0
  for (let i = 0; i < vec.length; i++) {
    const v = vec[i]!
    sumSq += v * v
  }
  if (sumSq > 0) {
    const invNorm = 1 / Math.sqrt(sumSq)
    for (let i = 0; i < vec.length; i++) {
      vec[i] = vec[i]! * invNorm
    }
  }
  return vec
}

/**
 * Deterministic CPU-only token + character trigram feature-hash embedding.
 * Zero external dependencies and preserves lexical/morphological similarity.
 * @param text - input text to project.
 * @param dimensions - target vector length.
 * @returns L2-normalized `Float32Array`.
 */
export function localHashEmbed(text: string, dimensions: number): Float32Array {
  const vec = new Float32Array(dimensions)
  const normalized = text.toLowerCase().trim()
  if (normalized.length === 0) return vec

  const tokens = normalized.split(/[^a-z0-9_]+/).filter((t) => t.length > 0)
  for (const token of tokens) {
    const idx = fnv1a(token) % dimensions
    const sign = (fnv1a(token, 0x9e3779b9) & 1) === 0 ? 1 : -1
    vec[idx] = vec[idx]! + sign * 2.0

    // Character trigrams capture morphological variants (e.g., auth / authentication).
    if (token.length >= 3) {
      for (let i = 0; i <= token.length - 3; i++) {
        const tri = token.slice(i, i + 3)
        const triIdx = fnv1a(tri, 0x517cc1b7) % dimensions
        const triSign = (fnv1a(tri, 0x27d4eb2f) & 1) === 0 ? 1 : -1
        vec[triIdx] = vec[triIdx]! + triSign * 0.5
      }
    }
  }

  // Word bigrams for short phrase matching.
  for (let i = 0; i + 1 < tokens.length; i++) {
    const bigram = `${tokens[i]}_${tokens[i + 1]}`
    const idx = fnv1a(bigram, 0x85ebca6b) % dimensions
    vec[idx] = vec[idx]! + 1.25
  }

  return normalizeVector(vec)
}

class MemoryEmbedderProvider extends EmbeddingService {
  readonly dimensions: number
  readonly modelId: string
  private readonly cfg: ResolvedEmbedderConfig

  constructor(ctx: Context, cfg: ResolvedEmbedderConfig) {
    super(ctx)
    this.cfg = cfg
    this.dimensions = cfg.dimensions
    this.modelId = cfg.mode === 'local-hash' ? `local-hash-${cfg.dimensions}` : cfg.model
  }

  async embed(texts: readonly string[]): Promise<Float32Array[]> {
    if (texts.length === 0) return []
    if (this.cfg.mode === 'local-hash') {
      return texts.map((t) => localHashEmbed(t, this.cfg.dimensions))
    }

    try {
      if (this.cfg.mode === 'ollama') {
        return await this.embedOllama(texts)
      }
      return await this.embedOpenAi(texts)
    } catch (error: unknown) {
      if (!this.cfg.fallbackToLocal) throw error
      return texts.map((t) => localHashEmbed(t, this.cfg.dimensions))
    }
  }

  private async embedOllama(texts: readonly string[]): Promise<Float32Array[]> {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), this.cfg.timeoutMs)
    try {
      const response = await fetch(`${this.cfg.endpoint}/api/embed`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ model: this.cfg.model, input: texts }),
        signal: controller.signal,
      })
      if (!response.ok) {
        throw new Error(`Ollama embed failed (${response.status}): ${await response.text()}`)
      }
      const data = (await response.json()) as { embeddings?: number[][] }
      if (!Array.isArray(data.embeddings) || data.embeddings.length !== texts.length) {
        throw new Error('Ollama embed returned malformed embeddings array')
      }
      return data.embeddings.map((arr) => normalizeVector(Float32Array.from(arr)))
    } finally {
      clearTimeout(timer)
    }
  }

  private async embedOpenAi(texts: readonly string[]): Promise<Float32Array[]> {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), this.cfg.timeoutMs)
    try {
      const headers: Record<string, string> = { 'content-type': 'application/json' }
      if (this.cfg.apiKey.length > 0) {
        headers['authorization'] = `Bearer ${this.cfg.apiKey}`
      }
      const response = await fetch(`${this.cfg.endpoint}/v1/embeddings`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ model: this.cfg.model, input: texts }),
        signal: controller.signal,
      })
      if (!response.ok) {
        throw new Error(`OpenAI-compatible embed failed (${response.status}): ${await response.text()}`)
      }
      const data = (await response.json()) as { data?: Array<{ index: number; embedding: number[] }> }
      if (!Array.isArray(data.data) || data.data.length !== texts.length) {
        throw new Error('OpenAI-compatible embed returned malformed data array')
      }
      const sorted = [...data.data].sort((a, b) => a.index - b.index)
      return sorted.map((item) => normalizeVector(Float32Array.from(item.embedding)))
    } finally {
      clearTimeout(timer)
    }
  }
}

/** Cordis plugin name. */
export const name = 'memory-embedder'

/**
 * Mount the `ctx.embeddings` service provider.
 * @param ctx - Cordis plugin context.
 * @param config - embedder configuration.
 */
export function apply(ctx: Context, config: MemoryEmbedderConfig = {}): void {
  const resolved = resolveConfig(config)
  ctx.plugin(MemoryEmbedderProvider, resolved)
}
