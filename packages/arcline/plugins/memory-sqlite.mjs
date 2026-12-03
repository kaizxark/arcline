// packages/memory/memory-sqlite/src/index.ts
import { randomUUID } from "node:crypto";
import z from "@deepseek-ai/schemastery";

// packages/memory/memory/src/index.ts
import { Service } from "@deepseek-ai/cordis";

// packages/memory/memory/src/brand.ts
function SourceId(id) {
  return id;
}
function ChunkId(id) {
  return id;
}
function MemoryEntryId(id) {
  return id;
}

// packages/memory/memory/src/index.ts
var MemoryService = class extends Service {
  constructor(ctx) {
    super(ctx, "memory");
  }
  /**
   * Format retrieval hits into a compact, model-ready text block.
   * @param hits - ranked hits to format.
   * @returns formatted context string.
   */
  formatHitsForContext(hits) {
    if (hits.length === 0) return "";
    return hits.map(
      (hit, i) => `[Memory #${i + 1} | source=${hit.sourceId} | kind=${hit.sourceKind} | title="${hit.title}" | score=${hit.score.toFixed(4)}]
${hit.content}`
    ).join("\n\n");
  }
};

// packages/memory/memory-sqlite/src/schema.ts
import { DatabaseSync } from "node:sqlite";
import { mkdir, open } from "node:fs/promises";
import { dirname, resolve } from "node:path";
var MEMORY_SQLITE_SCHEMA_VERSION = 1;
async function createDatabaseFile(path) {
  try {
    const handle = await open(path, "wx", 384);
    await handle.close();
  } catch (error) {
    if (error.code !== "EEXIST") throw error;
  }
}
async function openMemoryDatabase(path, journalMode) {
  const actual = path === ":memory:" ? path : resolve(path);
  if (actual !== ":memory:") {
    await mkdir(dirname(actual), { recursive: true, mode: 448 });
    await createDatabaseFile(actual);
  }
  const db = new DatabaseSync(actual);
  try {
    db.exec("PRAGMA foreign_keys = ON");
    db.exec(`PRAGMA journal_mode = ${journalMode.toUpperCase()}`);
    const { user_version: onDisk } = db.prepare("PRAGMA user_version").get();
    if (onDisk !== 0 && onDisk !== MEMORY_SQLITE_SCHEMA_VERSION) {
      throw new Error(
        `memory database at "${actual}" has schema version ${onDisk}, expected ${MEMORY_SQLITE_SCHEMA_VERSION}`
      );
    }
    db.exec(`
      CREATE TABLE IF NOT EXISTS cold_sources (
        source_id     TEXT PRIMARY KEY,
        source_kind   TEXT NOT NULL,
        session_id    TEXT,
        title         TEXT NOT NULL,
        metadata_json TEXT NOT NULL,
        created_at    INTEGER NOT NULL
      ) STRICT
    `);
    db.exec(`
      CREATE TABLE IF NOT EXISTS cold_chunks (
        chunk_id     TEXT PRIMARY KEY,
        source_id    TEXT NOT NULL REFERENCES cold_sources(source_id) ON DELETE CASCADE,
        chunk_index  INTEGER NOT NULL,
        content      TEXT NOT NULL,
        token_count  INTEGER NOT NULL,
        seq_start    INTEGER,
        seq_end      INTEGER,
        created_at   INTEGER NOT NULL
      ) STRICT
    `);
    db.exec(`
      CREATE INDEX IF NOT EXISTS idx_cold_chunks_source
      ON cold_chunks(source_id, chunk_index)
    `);
    db.exec(`
      CREATE TABLE IF NOT EXISTS warm_entries (
        entry_id      TEXT PRIMARY KEY,
        chunk_id      TEXT NOT NULL REFERENCES cold_chunks(chunk_id) ON DELETE CASCADE,
        source_id     TEXT NOT NULL REFERENCES cold_sources(source_id) ON DELETE CASCADE,
        summary       TEXT NOT NULL,
        keywords      TEXT NOT NULL,
        embedding     BLOB NOT NULL,
        embedding_dim INTEGER NOT NULL,
        created_at    INTEGER NOT NULL
      ) STRICT
    `);
    db.exec(`
      CREATE INDEX IF NOT EXISTS idx_warm_entries_chunk
      ON warm_entries(chunk_id)
    `);
    db.exec(`
      CREATE VIRTUAL TABLE IF NOT EXISTS warm_fts USING fts5(
        entry_id UNINDEXED,
        chunk_id UNINDEXED,
        summary,
        keywords,
        content,
        tokenize = 'porter unicode61'
      )
    `);
    if (onDisk === 0) {
      db.exec(`PRAGMA user_version = ${MEMORY_SQLITE_SCHEMA_VERSION}`);
    }
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

// packages/memory/memory-sqlite/src/search.ts
function buildFtsQuery(raw) {
  const terms = raw.toLowerCase().split(/[^a-z0-9_]+/).filter((t) => t.length >= 2);
  if (terms.length === 0) return "";
  const unique = [...new Set(terms)].slice(0, 24);
  return unique.map((t) => `"${t}"`).join(" OR ");
}
function cosineFromBlob(queryVec, blob, dim) {
  if (dim !== queryVec.length || blob.byteLength !== dim * 4) return 0;
  const view = new Float32Array(blob.buffer, blob.byteOffset, dim);
  let dot = 0;
  for (let i = 0; i < dim; i++) {
    dot += queryVec[i] * view[i];
  }
  return dot;
}
function executeHybridSearch(db, query, queryVec, budgetTokens, opts) {
  const startedAt = performance.now();
  const mode = query.mode ?? "hybrid";
  const topK = Math.max(1, query.topK ?? opts.defaultTopK);
  const effectiveBudget = Math.max(
    1,
    Math.min(budgetTokens ?? opts.defaultMaxTokens, query.maxTokens ?? opts.defaultMaxTokens)
  );
  const minScore = query.minScore ?? opts.defaultMinScore;
  const candidateLimit = Math.max(topK * 4, 24);
  const bm25Ranks = /* @__PURE__ */ new Map();
  const vectorRanks = /* @__PURE__ */ new Map();
  const vectorSims = /* @__PURE__ */ new Map();
  if (mode === "hybrid" || mode === "bm25") {
    const ftsQuery = buildFtsQuery(query.query);
    if (ftsQuery.length > 0) {
      const filters = ["warm_fts MATCH ?"];
      const params = [ftsQuery];
      if (query.sessionId !== void 0) {
        filters.push("cs.session_id = ?");
        params.push(query.sessionId);
      }
      if (query.sourceKind !== void 0) {
        filters.push("cs.source_kind = ?");
        params.push(query.sourceKind);
      }
      params.push(candidateLimit);
      const sql = `
        SELECT wf.entry_id AS entryId
        FROM warm_fts wf
        JOIN warm_entries we ON we.entry_id = wf.entry_id
        JOIN cold_sources cs ON cs.source_id = we.source_id
        WHERE ${filters.join(" AND ")}
        ORDER BY bm25(warm_fts) ASC
        LIMIT ?
      `;
      const rows = db.prepare(sql).all(...params);
      rows.forEach((row, idx) => {
        bm25Ranks.set(row.entryId, idx + 1);
      });
    }
  }
  const allFilters = [];
  const allParams = [];
  if (query.sessionId !== void 0) {
    allFilters.push("cs.session_id = ?");
    allParams.push(query.sessionId);
  }
  if (query.sourceKind !== void 0) {
    allFilters.push("cs.source_kind = ?");
    allParams.push(query.sourceKind);
  }
  const whereClause = allFilters.length > 0 ? `WHERE ${allFilters.join(" AND ")}` : "";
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
  `).all(...allParams);
  if ((mode === "hybrid" || mode === "vector") && candidateRows.length > 0) {
    const scored = candidateRows.map((row) => ({
      entryId: row.entryId,
      sim: cosineFromBlob(queryVec, row.embedding, row.embeddingDim)
    })).sort((a, b) => b.sim - a.sim).slice(0, candidateLimit);
    scored.forEach((item, idx) => {
      vectorRanks.set(item.entryId, idx + 1);
      vectorSims.set(item.entryId, item.sim);
    });
  }
  let maxCreatedAt = 1;
  for (const row of candidateRows) {
    if (row.createdAt > maxCreatedAt) maxCreatedAt = row.createdAt;
  }
  const ranked = [];
  for (const row of candidateRows) {
    const bm25Rank = bm25Ranks.get(row.entryId);
    const vectorRank = vectorRanks.get(row.entryId);
    if (bm25Rank === void 0 && vectorRank === void 0) continue;
    let score = 0;
    if (bm25Rank !== void 0) {
      score += opts.bm25Weight / (opts.rrfK + bm25Rank);
    }
    if (vectorRank !== void 0) {
      const sim = Math.max(0, vectorSims.get(row.entryId) ?? 0);
      score += opts.vectorWeight / (opts.rrfK + vectorRank) * (0.5 + 0.5 * sim);
    }
    if (opts.recencyWeight > 0 && maxCreatedAt > 0) {
      const ageRatio = Math.max(0, Math.min(1, row.createdAt / maxCreatedAt));
      score += opts.recencyWeight * ageRatio * 0.01;
    }
    if (score < minScore) continue;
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
      ...bm25Rank !== void 0 ? { bm25Rank } : {},
      ...vectorRank !== void 0 ? { vectorRank } : {},
      ...row.seqStart !== null ? { seqStart: row.seqStart } : {},
      ...row.seqEnd !== null ? { seqEnd: row.seqEnd } : {},
      createdAt: row.createdAt
    });
  }
  ranked.sort((a, b) => b.score - a.score);
  const selected = [];
  let totalTokensInjected = 0;
  let truncatedByBudget = false;
  for (const hit of ranked) {
    if (selected.length >= topK) break;
    if (totalTokensInjected + hit.tokenCount > effectiveBudget) {
      truncatedByBudget = true;
      continue;
    }
    selected.push(hit);
    totalTokensInjected += hit.tokenCount;
  }
  return {
    query: query.query,
    hits: selected,
    totalCandidates: ranked.length,
    totalTokensInjected,
    budgetTokens: effectiveBudget,
    truncatedByBudget,
    durationMs: Math.round((performance.now() - startedAt) * 100) / 100
  };
}

// packages/memory/memory-sqlite/src/index.ts
var Config = z.object({
  path: z.string().default(":memory:"),
  journalMode: z.union(["wal", "delete", "truncate", "persist"]).default("wal"),
  rrfK: z.number().step(1).min(1).default(60),
  bm25Weight: z.number().min(0).default(1),
  vectorWeight: z.number().min(0).default(1.2),
  recencyWeight: z.number().min(0).default(0.15),
  defaultTopK: z.number().step(1).min(1).max(50).default(5),
  defaultMaxTokens: z.number().step(1).min(64).max(32768).default(1500),
  defaultMinScore: z.number().min(0).default(5e-3)
});
function resolveConfig(config) {
  return {
    path: config.path ?? ":memory:",
    journalMode: config.journalMode ?? "wal",
    rrfK: config.rrfK ?? 60,
    bm25Weight: config.bm25Weight ?? 1,
    vectorWeight: config.vectorWeight ?? 1.2,
    recencyWeight: config.recencyWeight ?? 0.15,
    defaultTopK: config.defaultTopK ?? 5,
    defaultMaxTokens: config.defaultMaxTokens ?? 1500,
    defaultMinScore: config.defaultMinScore ?? 5e-3
  };
}
var MemorySqliteService = class extends MemoryService {
  cfg;
  dbPromise;
  dbInstance;
  constructor(ctx, cfg) {
    super(ctx);
    this.cfg = cfg;
    ctx.effect(function* () {
      yield async () => {
        await this.close();
      };
    }.bind(this), "memory-sqlite lifecycle");
  }
  async db() {
    if (this.dbInstance !== void 0) return this.dbInstance;
    if (this.dbPromise === void 0) {
      this.dbPromise = openMemoryDatabase(this.cfg.path, this.cfg.journalMode).then((db) => {
        this.dbInstance = db;
        return db;
      });
    }
    return this.dbPromise;
  }
  async close() {
    if (this.dbInstance !== void 0) {
      this.dbInstance.close();
      this.dbInstance = void 0;
      this.dbPromise = void 0;
    } else if (this.dbPromise !== void 0) {
      const db = await this.dbPromise;
      db.close();
      this.dbInstance = void 0;
      this.dbPromise = void 0;
    }
  }
  async ingest(input) {
    const db = await this.db();
    const sourceId = input.sourceId ?? SourceId(`src_${randomUUID()}`);
    const now = Date.now();
    const textsToEmbed = input.chunks.map((c) => `${input.title}
${c.summary}
${c.content}`);
    const embeddings = await this.ctx.embeddings.embed(textsToEmbed);
    db.exec("BEGIN IMMEDIATE");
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
        now
      );
      const insertChunk = db.prepare(`
        INSERT INTO cold_chunks (chunk_id, source_id, chunk_index, content, token_count, seq_start, seq_end, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `);
      const insertWarm = db.prepare(`
        INSERT INTO warm_entries (entry_id, chunk_id, source_id, summary, keywords, embedding, embedding_dim, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `);
      const insertFts = db.prepare(`
        INSERT INTO warm_fts (entry_id, chunk_id, summary, keywords, content)
        VALUES (?, ?, ?, ?, ?)
      `);
      for (let i = 0; i < input.chunks.length; i++) {
        const chunk = input.chunks[i];
        const vec = embeddings[i];
        const chunkId = ChunkId(`chk_${randomUUID()}`);
        const entryId = MemoryEntryId(`wrm_${randomUUID()}`);
        const bytes = new Uint8Array(vec.buffer, vec.byteOffset, vec.byteLength);
        insertChunk.run(
          chunkId,
          sourceId,
          chunk.chunkIndex,
          chunk.content,
          chunk.tokenCount,
          chunk.seqStart ?? null,
          chunk.seqEnd ?? null,
          now
        );
        insertWarm.run(
          entryId,
          chunkId,
          sourceId,
          chunk.summary,
          chunk.keywords,
          bytes,
          vec.length,
          now
        );
        insertFts.run(entryId, chunkId, chunk.summary, chunk.keywords, chunk.content);
      }
      db.exec("COMMIT");
      return sourceId;
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }
  async retrieve(query, budgetTokens) {
    const db = await this.db();
    const [queryVec] = await this.ctx.embeddings.embed([query.query]);
    return executeHybridSearch(db, query, queryVec, budgetTokens, {
      rrfK: this.cfg.rrfK,
      bm25Weight: this.cfg.bm25Weight,
      vectorWeight: this.cfg.vectorWeight,
      recencyWeight: this.cfg.recencyWeight,
      defaultTopK: this.cfg.defaultTopK,
      defaultMaxTokens: this.cfg.defaultMaxTokens,
      defaultMinScore: this.cfg.defaultMinScore
    });
  }
  async inspectWarm(query, limit = 10) {
    const db = await this.db();
    const ftsQuery = buildFtsQuery(query);
    if (ftsQuery.length === 0) {
      const rows2 = db.prepare(`
        SELECT entry_id AS entryId, chunk_id AS chunkId, source_id AS sourceId,
               summary, keywords, embedding, embedding_dim AS embeddingDim, created_at AS createdAt
        FROM warm_entries
        ORDER BY created_at DESC
        LIMIT ?
      `).all(limit);
      return rows2.map((r) => ({
        entryId: MemoryEntryId(r.entryId),
        chunkId: ChunkId(r.chunkId),
        sourceId: SourceId(r.sourceId),
        summary: r.summary,
        keywords: r.keywords,
        embedding: new Float32Array(r.embedding.buffer, r.embedding.byteOffset, r.embeddingDim),
        embeddingDim: r.embeddingDim,
        createdAt: r.createdAt
      }));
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
    `).all(ftsQuery, limit);
    return rows.map((r) => ({
      entryId: MemoryEntryId(r.entryId),
      chunkId: ChunkId(r.chunkId),
      sourceId: SourceId(r.sourceId),
      summary: r.summary,
      keywords: r.keywords,
      embedding: new Float32Array(r.embedding.buffer, r.embedding.byteOffset, r.embeddingDim),
      embeddingDim: r.embeddingDim,
      createdAt: r.createdAt
    }));
  }
  async getColdChunk(chunkId) {
    const db = await this.db();
    const row = db.prepare(`
      SELECT cc.chunk_id AS chunkId, cc.source_id AS sourceId, cs.source_kind AS sourceKind,
             cs.session_id AS sessionId, cs.title AS title, cc.chunk_index AS chunkIndex,
             cc.content AS content, cc.token_count AS tokenCount, cc.seq_start AS seqStart,
             cc.seq_end AS seqEnd, cs.metadata_json AS metadataJson, cc.created_at AS createdAt
      FROM cold_chunks cc
      JOIN cold_sources cs ON cs.source_id = cc.source_id
      WHERE cc.chunk_id = ?
    `).get(chunkId);
    if (row === void 0) return void 0;
    return {
      chunkId: ChunkId(row.chunkId),
      sourceId: SourceId(row.sourceId),
      sourceKind: row.sourceKind,
      ...row.sessionId !== null ? { sessionId: row.sessionId } : {},
      title: row.title,
      chunkIndex: row.chunkIndex,
      content: row.content,
      tokenCount: row.tokenCount,
      ...row.seqStart !== null ? { seqStart: row.seqStart } : {},
      ...row.seqEnd !== null ? { seqEnd: row.seqEnd } : {},
      metadata: JSON.parse(row.metadataJson),
      createdAt: row.createdAt
    };
  }
  async deleteSession(sessionId) {
    const db = await this.db();
    db.exec("BEGIN IMMEDIATE");
    try {
      const entryRows = db.prepare(`
        SELECT we.entry_id AS entryId
        FROM warm_entries we
        JOIN cold_sources cs ON cs.source_id = we.source_id
        WHERE cs.session_id = ?
      `).all(sessionId);
      const delFts = db.prepare("DELETE FROM warm_fts WHERE entry_id = ?");
      for (const row of entryRows) {
        delFts.run(row.entryId);
      }
      const countRow = db.prepare(`
        SELECT COUNT(*) AS cnt
        FROM cold_chunks cc
        JOIN cold_sources cs ON cs.source_id = cc.source_id
        WHERE cs.session_id = ?
      `).get(sessionId);
      db.prepare("DELETE FROM cold_sources WHERE session_id = ?").run(sessionId);
      db.exec("COMMIT");
      return countRow.cnt;
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }
  async stats() {
    const db = await this.db();
    const row = db.prepare(`
      SELECT
        (SELECT COUNT(*) FROM cold_sources) AS totalSources,
        (SELECT COUNT(*) FROM cold_chunks) AS totalColdChunks,
        (SELECT COUNT(*) FROM warm_entries) AS totalWarmEntries,
        (SELECT COALESCE(SUM(token_count), 0) FROM cold_chunks) AS totalColdTokens
    `).get();
    return {
      ...row,
      dbPath: this.cfg.path
    };
  }
};
var name = "memory-sqlite";
var inject = ["embeddings"];
function apply(ctx, config = {}) {
  const resolved = resolveConfig(config);
  ctx.plugin(MemorySqliteService, resolved);
}
export {
  Config,
  apply,
  inject,
  name
};
