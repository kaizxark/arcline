/**
 * Service Definitions for ARCline adaptive external memory (`ctx.memory` and `ctx.embeddings`).
 * @module @deepseek-ai/dsh-memory
 */

import { Context, Service } from '@deepseek-ai/cordis'
import type { SessionId } from '@deepseek-ai/dsh-session'
import type { ChunkId, SourceId } from './brand.ts'
import type {
  ColdRecord,
  IngestSourceInput,
  MemoryHit,
  MemoryQuery,
  MemoryRetrievalResult,
  MemoryRetrievalSource,
  MemoryStats,
  WarmEntry,
} from './types.ts'

export { ChunkId, MemoryEntryId, SourceId } from './brand.ts'
export type * from './types.ts'

declare module '@deepseek-ai/dsh-llm' {
  interface MessageSourceMap {
    'memory-retrieval': MemoryRetrievalSource
  }
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    memory: MemoryService
    embeddings: EmbeddingService
  }
}

/**
 * Construct a durable message source tag for retrieved external memory chunks.
 * @param query - retrieval query that produced the injected chunks.
 * @param chunkIds - Cold Memory chunk IDs included in the message.
 * @returns typed `memory-retrieval` source descriptor.
 */
export function memoryRetrievalSource(
  query: string,
  chunkIds: readonly ChunkId[],
): MemoryRetrievalSource {
  return { kind: 'memory-retrieval', query, chunkIds }
}

/**
 * Abstract embedding provider service (`ctx.embeddings`).
 */
export abstract class EmbeddingService extends Service {
  constructor(ctx: Context) {
    super(ctx, 'embeddings')
  }

  /** Embedding vector dimensionality produced by this provider. */
  abstract readonly dimensions: number

  /** Identifier of the active embedding model or algorithm. */
  abstract readonly modelId: string

  /**
   * Compute normalized embedding vectors for a batch of input texts.
   * @param texts - input strings to embed.
   * @returns array of `Float32Array` vectors matching `texts` order.
   */
  abstract embed(texts: readonly string[]): Promise<Float32Array[]>
}

/**
 * Abstract three-tier external memory manager (`ctx.memory`).
 */
export abstract class MemoryService extends Service {
  constructor(ctx: Context) {
    super(ctx, 'memory')
  }

  /**
   * Persist original chunks into Cold Memory and summaries/indexes/embeddings into Warm Memory.
   * @param input - source metadata and pre-chunked records.
   * @returns the persisted `SourceId`.
   */
  abstract ingest(input: IngestSourceInput): Promise<SourceId>

  /**
   * Search Warm Memory (BM25 + vector RRF), hydrate matching Cold Memory records,
   * and pack results within `budgetTokens`.
   * @param query - retrieval parameters.
   * @param budgetTokens - maximum token budget available in Hot Memory.
   * @returns ranked, budget-filtered retrieval result.
   */
  abstract retrieve(query: MemoryQuery, budgetTokens?: number): Promise<MemoryRetrievalResult>

  /**
   * Inspect Warm Memory summaries matching a query without full Cold hydration.
   * @param query - search query string.
   * @param limit - maximum Warm entries to return.
   * @returns matching Warm Memory entries.
   */
  abstract inspectWarm(query: string, limit?: number): Promise<readonly WarmEntry[]>

  /**
   * Fetch a single Cold Memory record by its `ChunkId`.
   * @param chunkId - target chunk identifier.
   * @returns the Cold record if present.
   */
  abstract getColdChunk(chunkId: ChunkId): Promise<ColdRecord | undefined>

  /**
   * Delete all Cold and Warm records belonging to a session.
   * @param sessionId - target session identifier.
   * @returns number of deleted Cold chunks.
   */
  abstract deleteSession(sessionId: SessionId): Promise<number>

  /**
   * Return current storage and index counts across Cold and Warm tiers.
   * @returns memory tier statistics.
   */
  abstract stats(): Promise<MemoryStats>

  /**
   * Format retrieval hits into a compact, model-ready text block.
   * @param hits - ranked hits to format.
   * @returns formatted context string.
   */
  formatHitsForContext(hits: readonly MemoryHit[]): string {
    if (hits.length === 0) return ''
    return hits
      .map(
        (hit, i) =>
          `[Memory #${i + 1} | source=${hit.sourceId} | kind=${hit.sourceKind} | title="${hit.title}" | score=${hit.score.toFixed(4)}]\n${hit.content}`,
      )
      .join('\n\n')
  }
}
