/**
 * Hybrid BM25 + Vector Reciprocal Rank Fusion (RRF) search and budget-aware
 * Cold Memory hydration.
 * @module @deepseek-ai/dsh-memory-sqlite/search
 */

import type { DatabaseSync } from 'node:sqlite'
import type { SessionSeq } from '@deepseek-ai/dsh-session'
import {
  ChunkId,
  MemoryEntryId,
  SourceId,
  type MemoryHit,
  type MemoryQuery,
  type MemoryRetrievalResult,
  type MemorySourceKind,
} from '@deepseek-ai/dsh-memory'

export interface HybridSearchOptions {
  readonly rrfK: number
  readonly bm25Weight: number
  readonly vectorWeight: number
  readonly recencyWeight: number
  readonly defaultTopK: number
  readonly defaultMaxTokens: number
  readonly defaultMinScore: number
}

interface CandidateRow {
  readonly entryId: string
  readonly chunkId: string
  readonly sourceId: string
  readonly sourceKind: MemorySourceKind
  readonly title: string
  readonly summary: string
  readonly content: string
  readonly tokenCount: number
  readonly seqStart: number | null
  readonly seqEnd: number | null
  readonly createdAt: number
  readonly embedding: Uint8Array
  readonly embeddingDim: number
}

/** Build a safe FTS5 OR query from raw user text. */
export function buildFtsQuery(raw: string): string {
  const terms = raw
    .toLowerCase()
    .split(/[^a-z0-9_]+/)
    .filter((t) => t.length >= 2)
  if (terms.length === 0) return ''
  // Deduplicate and quote each term for FTS5 safety.
  const unique = [...new Set(terms)].slice(0, 24)
  return unique.map((t) => `"${t}"`).join(' OR ')
}

/** Compute cosine similarity between a normalized Float32Array and raw BLOB bytes. */
function cosineFromBlob(queryVec: Float32Array, blob: Uint8Array, dim: number): number {
  if (dim !== queryVec.length || blob.byteLength !== dim * 4) return 0
  const view = new Float32Array(blob.buffer, blob.byteOffset, dim)
  let dot = 0
  for (let i = 0; i < dim; i++) {
    dot += queryVec[i]! * view[i]!
  }
  return dot
}

/**
 * Execute hybrid Warm-index search (BM25 + dense vector RRF + recency weighting),
 * hydrate Cold Memory records, filter by confidence, and pack within `budgetTokens`.
 */
export function executeHybridSearch(
  db: DatabaseSync,
  query: MemoryQuery,
  queryVec: Float32Array,
  budgetTokens: number | undefined,
  opts: HybridSearchOptions,
): MemoryRetrievalResult {
  const startedAt = performance.now()
  const mode = query.mode ?? 'hybrid'
  const topK = Math.max(1, query.topK ?? opts.defaultTopK)
  const effectiveBudget = Math.max(
    1,
    Math.min(budgetTokens ?? opts.defaultMaxTokens, query.maxTokens ?? opts.defaultMaxTokens),
  )
  const minScore = query.minScore ?? opts.defaultMinScore
  const candidateLimit = Math.max(topK * 4, 24)

  const bm25Ranks = new Map<string, number>()
  const vectorRanks = new Map<string, number>()
  const vectorSims = new Map<string, number>()

  // 1. Keyword BM25 search via FTS5.
  if (mode === 'hybrid' || mode === 'bm25') {
    const ftsQuery = buildFtsQuery(query.query)
    if (ftsQuery.length > 0) {
      const filters: string[] = ['warm_fts MATCH ?']
      const params: Array<string | number> = [ftsQuery]
      if (query.sessionId !== undefined) {
        filters.push('cs.session_id = ?')
        params.push(query.sessionId)
      }
      if (query.sourceKind !== undefined) {
        filters.push('cs.source_kind = ?')
        params.push(query.sourceKind)
      }
      params.push(candidateLimit)

      const sql = `
        SELECT wf.entry_id AS entryId
        FROM warm_fts wf
        JOIN warm_entries we ON we.entry_id = wf.entry_id
        JOIN cold_sources cs ON cs.source_id = we.source_id
        WHERE ${filters.join(' AND ')}
        ORDER BY bm25(warm_fts) ASC
        LIMIT ?
      `
      const rows = db.prepare(sql).all(...params) as Array<{ entryId: string }>
      rows.forEach((row, idx) => {
        bm25Ranks.set(row.entryId, idx + 1)
      })
    }
  }

  // 2. Semantic Vector search over Warm Memory embeddings.
  const allFilters: string[] = []
  const allParams: Array<string | number> = []
  if (query.sessionId !== undefined) {
    allFilters.push('cs.session_id = ?')
    allParams.push(query.sessionId)
  }
  if (query.sourceKind !== undefined) {
    allFilters.push('cs.source_kind = ?')
    allParams.push(query.sourceKind)
  }
  const whereClause = allFilters.length > 0 ? `WHERE ${allFilters.join(' AND ')}` : ''

  const candidateRows = db.prepare(`
    SELECT
      we.entry_id AS entryId,
      we.chunk_id AS chunkId,
      we.source_id AS sourceId,
      cs.source_kind AS sourceKind,
      cs.title AS title,
      we.summary AS summary,
      cc.content AS content,
      cc.token_count AS tokenCount,
      cc.seq_start AS seqStart,
      cc.seq_end AS seqEnd,
      we.created_at AS createdAt,
      we.embedding AS embedding,
      we.embedding_dim AS embeddingDim
    FROM warm_entries we
    JOIN cold_chunks cc ON cc.chunk_id = we.chunk_id
    JOIN cold_sources cs ON cs.source_id = we.source_id
    ${whereClause}
  `).all(...allParams) as unknown as CandidateRow[]

  if ((mode === 'hybrid' || mode === 'vector') && candidateRows.length > 0) {
    const scored = candidateRows
      .map((row) => ({
        entryId: row.entryId,
        sim: cosineFromBlob(queryVec, row.embedding, row.embeddingDim),
      }))
      .sort((a, b) => b.sim - a.sim)
      .slice(0, candidateLimit)

    scored.forEach((item, idx) => {
      vectorRanks.set(item.entryId, idx + 1)
      vectorSims.set(item.entryId, item.sim)
    })
  }

  // 3. Reciprocal Rank Fusion (RRF) + recency weighting.
  let maxCreatedAt = 1
  for (const row of candidateRows) {
    if (row.createdAt > maxCreatedAt) maxCreatedAt = row.createdAt
  }

  const ranked: MemoryHit[] = []
  for (const row of candidateRows) {
    const bm25Rank = bm25Ranks.get(row.entryId)
    const vectorRank = vectorRanks.get(row.entryId)
    if (bm25Rank === undefined && vectorRank === undefined) continue

    let score = 0
    if (bm25Rank !== undefined) {
      score += opts.bm25Weight / (opts.rrfK + bm25Rank)
    }
    if (vectorRank !== undefined) {
      const sim = Math.max(0, vectorSims.get(row.entryId) ?? 0)
      // Blend rank stability with actual cosine similarity so weak matches don't get boosted.
      score += (opts.vectorWeight / (opts.rrfK + vectorRank)) * (0.5 + 0.5 * sim)
    }
    if (opts.recencyWeight > 0 && maxCreatedAt > 0) {
      const ageRatio = Math.max(0, Math.min(1, row.createdAt / maxCreatedAt))
      score += opts.recencyWeight * ageRatio * 0.01
    }

    if (score < minScore) continue

    ranked.push({
      entryId: MemoryEntryId(row.entryId),
      chunkId: ChunkId(row.chunkId),
      sourceId: SourceId(row.sourceId),
      sourceKind: row.sourceKind,
      title: row.title,
      summary: row.summary,
      content: row.content,
      tokenCount: row.tokenCount,
      score,
      ...(bm25Rank !== undefined ? { bm25Rank } : {}),
      ...(vectorRank !== undefined ? { vectorRank } : {}),
      ...(row.seqStart !== null ? { seqStart: row.seqStart as SessionSeq } : {}),
      ...(row.seqEnd !== null ? { seqEnd: row.seqEnd as SessionSeq } : {}),
      createdAt: row.createdAt,
    })
  }

  ranked.sort((a, b) => b.score - a.score)

  // 4. Budget-aware Cold hydration packing.
  const selected: MemoryHit[] = []
  let totalTokensInjected = 0
  let truncatedByBudget = false

  for (const hit of ranked) {
    if (selected.length >= topK) break
    if (totalTokensInjected + hit.tokenCount > effectiveBudget) {
      truncatedByBudget = true
      continue
    }
    selected.push(hit)
    totalTokensInjected += hit.tokenCount
  }

  return {
    query: query.query,
    hits: selected,
    totalCandidates: ranked.length,
    totalTokensInjected,
    budgetTokens: effectiveBudget,
    truncatedByBudget,
    durationMs: Math.round((performance.now() - startedAt) * 100) / 100,
  }
}
