/**
 * SQLite-backed `ctx.memory` provider implementing ARCline's Cold + Warm memory tiers.
 * @module @deepseek-ai/dsh-memory-sqlite
 */

import { randomUUID } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import {
  ChunkId,
  MemoryEntryId,
  MemoryService,
  SourceId,
  type ColdRecord,
  type IngestSourceInput,
  type MemoryQuery,
  type MemoryRetrievalResult,
  type MemorySourceKind,
  type MemoryStats,
  type WarmEntry,
} from '@deepseek-ai/dsh-memory'
import type { SessionId, SessionSeq } from '@deepseek-ai/dsh-session'
import { openMemoryDatabase, type JournalMode } from './schema.ts'
import { buildFtsQuery, executeHybridSearch } from './search.ts'

/** Deployment configuration for `memory-sqlite`. */
export interface MemorySqliteConfig {
  /** SQLite file path or `:memory:`. Defaults to `:memory:`. */
  path?: string
  /** SQLite journal mode. Defaults to `'wal'`. */
  journalMode?: JournalMode
  /** RRF smoothing constant k. Defaults to `60`. */
  rrfK?: number
  /** Weight for BM25 keyword rank in RRF. Defaults to `1.0`. */
  bm25Weight?: number
  /** Weight for vector similarity rank in RRF. Defaults to `1.2`. */
  vectorWeight?: number
  /** Weight for recency tie-breaking. Defaults to `0.15`. */
  recencyWeight?: number
  /** Default number of hits returned when `query.topK` is omitted. Defaults to `5`. */
  defaultTopK?: number
  /** Default maximum tokens injected per retrieval. Defaults to `1500`. */
  defaultMaxTokens?: number
  /** Minimum fused RRF score required to admit a hit. Defaults to `0.005`. */
  defaultMinScore?: number
}

/** Schemastery schema for `memory-sqlite` configuration. */
export const Config: z<MemorySqliteConfig> = z.object({
  path: z.string().default(':memory:'),
  journalMode: z.union(['wal', 'delete', 'truncate', 'persist']).default('wal'),
  rrfK: z.number().step(1).min(1).default(60),
  bm25Weight: z.number().min(0).default(1.0),
  vectorWeight: z.number().min(0).default(1.2),
  recencyWeight: z.number().min(0).default(0.15),
  defaultTopK: z.number().step(1).min(1).max(50).default(5),
  defaultMaxTokens: z.number().step(1).min(64).max(32768).default(1500),
  defaultMinScore: z.number().min(0).default(0.005),
})

interface ResolvedSqliteConfig {
  readonly path: string
  readonly journalMode: JournalMode
  readonly rrfK: number
  readonly bm25Weight: number
  readonly vectorWeight: number
  readonly recencyWeight: number
  readonly defaultTopK: number
  readonly defaultMaxTokens: number
  readonly defaultMinScore: number
}

function resolveConfig(config: MemorySqliteConfig): ResolvedSqliteConfig {
  return {
    path: config.path ?? ':memory:',
    journalMode: config.journalMode ?? 'wal',
    rrfK: config.rrfK ?? 60,
    bm25Weight: config.bm25Weight ?? 1.0,
    vectorWeight: config.vectorWeight ?? 1.2,
    recencyWeight: config.recencyWeight ?? 0.15,
    defaultTopK: config.defaultTopK ?? 5,
    defaultMaxTokens: config.defaultMaxTokens ?? 1500,
    defaultMinScore: config.defaultMinScore ?? 0.005,
  }
}

class MemorySqliteService extends MemoryService {
  private readonly cfg: ResolvedSqliteConfig
  private dbPromise: Promise<DatabaseSync> | undefined
  private dbInstance: DatabaseSync | undefined

  constructor(ctx: Context, cfg: ResolvedSqliteConfig) {
    super(ctx)
    this.cfg = cfg
    ctx.effect(function* (this: MemorySqliteService) {
      yield async () => { await this.close() }
    }.bind(this), 'memory-sqlite lifecycle')
  }

  private async db(): Promise<DatabaseSync> {
    if (this.dbInstance !== undefined) return this.dbInstance
    if (this.dbPromise === undefined) {
      this.dbPromise = openMemoryDatabase(this.cfg.path, this.cfg.journalMode).then((db) => {
        this.dbInstance = db
        return db
      })
    }
    return this.dbPromise
  }

  async close(): Promise<void> {
    if (this.dbInstance !== undefined) {
      this.dbInstance.close()
      this.dbInstance = undefined
      this.dbPromise = undefined
    } else if (this.dbPromise !== undefined) {
      const db = await this.dbPromise
      db.close()
      this.dbInstance = undefined
      this.dbPromise = undefined
    }
  }

  async ingest(input: IngestSourceInput): Promise<SourceId> {
    const db = await this.db()
    const sourceId = input.sourceId ?? SourceId(`src_${randomUUID()}`)
    const now = Date.now()

    const textsToEmbed = input.chunks.map((c) => `${input.title}\n${c.summary}\n${c.content}`)
    const embeddings = await this.ctx.embeddings.embed(textsToEmbed)

    db.exec('BEGIN IMMEDIATE')
    try {
      db.prepare(`
        INSERT OR REPLACE INTO cold_sources (source_id, source_kind, session_id, title, metadata_json, created_at)
        VALUES (?, ?, ?, ?, ?, ?)
      `).run(
        sourceId,
        input.sourceKind,
        input.sessionId ?? null,
        input.title,
        JSON.stringify(input.metadata ?? {}),
        now,
      )

      const insertChunk = db.prepare(`
        INSERT INTO cold_chunks (chunk_id, source_id, chunk_index, content, token_count, seq_start, seq_end, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `)
      const insertWarm = db.prepare(`
        INSERT INTO warm_entries (entry_id, chunk_id, source_id, summary, keywords, embedding, embedding_dim, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `)
      const insertFts = db.prepare(`
        INSERT INTO warm_fts (entry_id, chunk_id, summary, keywords, content)
        VALUES (?, ?, ?, ?, ?)
      `)

      for (let i = 0; i < input.chunks.length; i++) {
        const chunk = input.chunks[i]!
        const vec = embeddings[i]!
        const chunkId = ChunkId(`chk_${randomUUID()}`)
        const entryId = MemoryEntryId(`wrm_${randomUUID()}`)
        const bytes = new Uint8Array(vec.buffer, vec.byteOffset, vec.byteLength)

        insertChunk.run(
          chunkId,
          sourceId,
          chunk.chunkIndex,
          chunk.content,
          chunk.tokenCount,
          chunk.seqStart ?? null,
          chunk.seqEnd ?? null,
          now,
        )
        insertWarm.run(
          entryId,
          chunkId,
          sourceId,
          chunk.summary,
          chunk.keywords,
          bytes,
          vec.length,
          now,
        )
        insertFts.run(entryId, chunkId, chunk.summary, chunk.keywords, chunk.content)
      }

      db.exec('COMMIT')
      return sourceId
    } catch (error: unknown) {
      db.exec('ROLLBACK')
      throw error
    }
  }

  async retrieve(query: MemoryQuery, budgetTokens?: number): Promise<MemoryRetrievalResult> {
    const db = await this.db()
    const [queryVec] = await this.ctx.embeddings.embed([query.query])
    return executeHybridSearch(db, query, queryVec!, budgetTokens, {
      rrfK: this.cfg.rrfK,
      bm25Weight: this.cfg.bm25Weight,
      vectorWeight: this.cfg.vectorWeight,
      recencyWeight: this.cfg.recencyWeight,
      defaultTopK: this.cfg.defaultTopK,
      defaultMaxTokens: this.cfg.defaultMaxTokens,
      defaultMinScore: this.cfg.defaultMinScore,
    })
  }

  async inspectWarm(query: string, limit = 10): Promise<readonly WarmEntry[]> {
    const db = await this.db()
    const ftsQuery = buildFtsQuery(query)
    if (ftsQuery.length === 0) {
      const rows = db.prepare(`
        SELECT entry_id AS entryId, chunk_id AS chunkId, source_id AS sourceId,
               summary, keywords, embedding, embedding_dim AS embeddingDim, created_at AS createdAt
        FROM warm_entries
        ORDER BY created_at DESC
        LIMIT ?
      `).all(limit) as Array<{
        entryId: string
        chunkId: string
        sourceId: string
        summary: string
        keywords: string
        embedding: Uint8Array
        embeddingDim: number
        createdAt: number
      }>
      return rows.map((r) => ({
        entryId: MemoryEntryId(r.entryId),
        chunkId: ChunkId(r.chunkId),
        sourceId: SourceId(r.sourceId),
        summary: r.summary,
        keywords: r.keywords,
        embedding: new Float32Array(r.embedding.buffer, r.embedding.byteOffset, r.embeddingDim),
        embeddingDim: r.embeddingDim,
        createdAt: r.createdAt,
      }))
    }

    const rows = db.prepare(`
      SELECT we.entry_id AS entryId, we.chunk_id AS chunkId, we.source_id AS sourceId,
             we.summary AS summary, we.keywords AS keywords, we.embedding AS embedding,
             we.embedding_dim AS embeddingDim, we.created_at AS createdAt
      FROM warm_fts wf
      JOIN warm_entries we ON we.entry_id = wf.entry_id
      WHERE warm_fts MATCH ?
      ORDER BY bm25(warm_fts) ASC
      LIMIT ?
    `).all(ftsQuery, limit) as Array<{
      entryId: string
      chunkId: string
      sourceId: string
      summary: string
      keywords: string
      embedding: Uint8Array
      embeddingDim: number
      createdAt: number
    }>
    return rows.map((r) => ({
      entryId: MemoryEntryId(r.entryId),
      chunkId: ChunkId(r.chunkId),
      sourceId: SourceId(r.sourceId),
      summary: r.summary,
      keywords: r.keywords,
      embedding: new Float32Array(r.embedding.buffer, r.embedding.byteOffset, r.embeddingDim),
      embeddingDim: r.embeddingDim,
      createdAt: r.createdAt,
    }))
  }

  async getColdChunk(chunkId: ChunkId): Promise<ColdRecord | undefined> {
    const db = await this.db()
    const row = db.prepare(`
      SELECT cc.chunk_id AS chunkId, cc.source_id AS sourceId, cs.source_kind AS sourceKind,
             cs.session_id AS sessionId, cs.title AS title, cc.chunk_index AS chunkIndex,
             cc.content AS content, cc.token_count AS tokenCount, cc.seq_start AS seqStart,
             cc.seq_end AS seqEnd, cs.metadata_json AS metadataJson, cc.created_at AS createdAt
      FROM cold_chunks cc
      JOIN cold_sources cs ON cs.source_id = cc.source_id
      WHERE cc.chunk_id = ?
    `).get(chunkId) as {
      chunkId: string
      sourceId: string
      sourceKind: MemorySourceKind
      sessionId: string | null
      title: string
      chunkIndex: number
      content: string
      tokenCount: number
      seqStart: number | null
      seqEnd: number | null
      metadataJson: string
      createdAt: number
    } | undefined

    if (row === undefined) return undefined
    return {
      chunkId: ChunkId(row.chunkId),
      sourceId: SourceId(row.sourceId),
      sourceKind: row.sourceKind,
      ...(row.sessionId !== null ? { sessionId: row.sessionId as SessionId } : {}),
      title: row.title,
      chunkIndex: row.chunkIndex,
      content: row.content,
      tokenCount: row.tokenCount,
      ...(row.seqStart !== null ? { seqStart: row.seqStart as SessionSeq } : {}),
      ...(row.seqEnd !== null ? { seqEnd: row.seqEnd as SessionSeq } : {}),
      metadata: JSON.parse(row.metadataJson) as Record<string, unknown>,
      createdAt: row.createdAt,
    }
  }

  async deleteSession(sessionId: SessionId): Promise<number> {
    const db = await this.db()
    db.exec('BEGIN IMMEDIATE')
    try {
      const entryRows = db.prepare(`
        SELECT we.entry_id AS entryId
        FROM warm_entries we
        JOIN cold_sources cs ON cs.source_id = we.source_id
        WHERE cs.session_id = ?
      `).all(sessionId) as Array<{ entryId: string }>

      const delFts = db.prepare('DELETE FROM warm_fts WHERE entry_id = ?')
      for (const row of entryRows) {
        delFts.run(row.entryId)
      }

      const countRow = db.prepare(`
        SELECT COUNT(*) AS cnt
        FROM cold_chunks cc
        JOIN cold_sources cs ON cs.source_id = cc.source_id
        WHERE cs.session_id = ?
      `).get(sessionId) as { cnt: number }

      db.prepare('DELETE FROM cold_sources WHERE session_id = ?').run(sessionId)
      db.exec('COMMIT')
      return countRow.cnt
    } catch (error: unknown) {
      db.exec('ROLLBACK')
      throw error
    }
  }

  async stats(): Promise<MemoryStats> {
    const db = await this.db()
    const row = db.prepare(`
      SELECT
        (SELECT COUNT(*) FROM cold_sources) AS totalSources,
        (SELECT COUNT(*) FROM cold_chunks) AS totalColdChunks,
        (SELECT COUNT(*) FROM warm_entries) AS totalWarmEntries,
        (SELECT COALESCE(SUM(token_count), 0) FROM cold_chunks) AS totalColdTokens
    `).get() as {
      totalSources: number
      totalColdChunks: number
      totalWarmEntries: number
      totalColdTokens: number
    }
    return {
      ...row,
      dbPath: this.cfg.path,
    }
  }
}

/** Cordis plugin name. */
export const name = 'memory-sqlite'

/** Required sibling services. */
export const inject = ['embeddings']

/**
 * Mount the SQLite Cold+Warm `ctx.memory` service provider.
 * @param ctx - Cordis plugin context.
 * @param config - SQLite memory configuration.
 */
export function apply(ctx: Context, config: MemorySqliteConfig = {}): void {
  const resolved = resolveConfig(config)
  ctx.plugin(MemorySqliteService, resolved)
}
