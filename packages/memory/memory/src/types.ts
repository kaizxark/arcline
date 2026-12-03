/**
 * Types for ARCline three-tier adaptive external memory (Hot / Warm / Cold).
 * @module @deepseek-ai/dsh-memory/types
 */

import type { SessionId, SessionSeq } from '@deepseek-ai/dsh-session/types'
import type { ChunkId, MemoryEntryId, SourceId } from './brand.ts'

/** Kind of original record stored in Cold Memory. */
export type MemorySourceKind = 'session' | 'document' | 'note'

/** Retrieval strategy mode for Warm Memory search. */
export type MemorySearchMode = 'hybrid' | 'bm25' | 'vector'

/** Original verbatim chunk persisted in Cold Memory. */
export interface ColdRecord {
  readonly chunkId: ChunkId
  readonly sourceId: SourceId
  readonly sourceKind: MemorySourceKind
  readonly sessionId?: SessionId
  readonly title: string
  readonly chunkIndex: number
  readonly content: string
  readonly tokenCount: number
  readonly seqStart?: SessionSeq
  readonly seqEnd?: SessionSeq
  readonly metadata: Readonly<Record<string, unknown>>
  readonly createdAt: number
}

/** Intermediate summary, keywords, and embedding vector stored in Warm Memory. */
export interface WarmEntry {
  readonly entryId: MemoryEntryId
  readonly chunkId: ChunkId
  readonly sourceId: SourceId
  readonly summary: string
  readonly keywords: string
  readonly embedding: Float32Array
  readonly embeddingDim: number
  readonly createdAt: number
}

/** Input payload for persisting one chunk into Cold + Warm memory. */
export interface MemoryChunkInput {
  readonly chunkIndex: number
  readonly content: string
  readonly summary: string
  readonly keywords: string
  readonly tokenCount: number
  readonly seqStart?: SessionSeq
  readonly seqEnd?: SessionSeq
}

/** Input payload for ingesting a source and its chunks into Cold + Warm memory. */
export interface IngestSourceInput {
  readonly sourceId?: SourceId
  readonly sourceKind: MemorySourceKind
  readonly sessionId?: SessionId
  readonly title: string
  readonly metadata?: Readonly<Record<string, unknown>>
  readonly chunks: readonly MemoryChunkInput[]
}

/** Query parameters for searching Warm Memory and hydrating Cold Memory. */
export interface MemoryQuery {
  readonly query: string
  readonly sessionId?: SessionId
  readonly sourceKind?: MemorySourceKind
  readonly topK?: number
  readonly maxTokens?: number
  readonly mode?: MemorySearchMode
  readonly minScore?: number
}

/** Single ranked hit hydrated from Cold Memory via Warm Memory indexes. */
export interface MemoryHit {
  readonly entryId: MemoryEntryId
  readonly chunkId: ChunkId
  readonly sourceId: SourceId
  readonly sourceKind: MemorySourceKind
  readonly title: string
  readonly summary: string
  readonly content: string
  readonly tokenCount: number
  readonly score: number
  readonly bm25Rank?: number
  readonly vectorRank?: number
  readonly seqStart?: SessionSeq
  readonly seqEnd?: SessionSeq
  readonly createdAt: number
}

/** Budgeted retrieval result returned by the Memory Manager. */
export interface MemoryRetrievalResult {
  readonly query: string
  readonly hits: readonly MemoryHit[]
  readonly totalCandidates: number
  readonly totalTokensInjected: number
  readonly budgetTokens: number
  readonly truncatedByBudget: boolean
  readonly durationMs: number
}

/** Summary statistics across Cold and Warm memory tiers. */
export interface MemoryStats {
  readonly totalSources: number
  readonly totalColdChunks: number
  readonly totalWarmEntries: number
  readonly totalColdTokens: number
  readonly dbPath: string
}

/** Message source tag for durable memory-retrieval context nodes. */
export interface MemoryRetrievalSource {
  readonly kind: 'memory-retrieval'
  readonly query: string
  readonly chunkIds: readonly ChunkId[]
}
