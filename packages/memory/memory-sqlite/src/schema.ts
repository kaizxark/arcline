/**
 * SQLite schema for ARCline Cold Memory (original chunks) and Warm Memory
 * (summaries, FTS5 BM25 index, and float32 embedding vectors).
 * @module @deepseek-ai/dsh-memory-sqlite/schema
 */

import { DatabaseSync } from 'node:sqlite'
import { mkdir, open } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'

/** On-disk physical layout version stamped in `PRAGMA user_version`. */
export const MEMORY_SQLITE_SCHEMA_VERSION = 1

/** Supported SQLite journal modes. */
export type JournalMode = 'wal' | 'delete' | 'truncate' | 'persist'

async function createDatabaseFile(path: string): Promise<void> {
  try {
    const handle = await open(path, 'wx', 0o600)
    await handle.close()
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
  }
}

/**
 * Open or initialize the Cold/Warm memory SQLite database.
 * @param path - database file path or `:memory:`.
 * @param journalMode - SQLite journal pragma.
 * @returns open `DatabaseSync` handle with schema initialized.
 */
export async function openMemoryDatabase(path: string, journalMode: JournalMode): Promise<DatabaseSync> {
  const actual = path === ':memory:' ? path : resolve(path)
  if (actual !== ':memory:') {
    await mkdir(dirname(actual), { recursive: true, mode: 0o700 })
    await createDatabaseFile(actual)
  }
  const db = new DatabaseSync(actual)
  try {
    db.exec('PRAGMA foreign_keys = ON')
    db.exec(`PRAGMA journal_mode = ${journalMode.toUpperCase()}`)
    const { user_version: onDisk } = db.prepare('PRAGMA user_version').get() as { user_version: number }
    if (onDisk !== 0 && onDisk !== MEMORY_SQLITE_SCHEMA_VERSION) {
      throw new Error(
        `memory database at "${actual}" has schema version ${onDisk}, expected ${MEMORY_SQLITE_SCHEMA_VERSION}`,
      )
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
    `)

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
    `)

    db.exec(`
      CREATE INDEX IF NOT EXISTS idx_cold_chunks_source
      ON cold_chunks(source_id, chunk_index)
    `)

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
    `)

    db.exec(`
      CREATE INDEX IF NOT EXISTS idx_warm_entries_chunk
      ON warm_entries(chunk_id)
    `)

    db.exec(`
      CREATE VIRTUAL TABLE IF NOT EXISTS warm_fts USING fts5(
        entry_id UNINDEXED,
        chunk_id UNINDEXED,
        summary,
        keywords,
        content,
        tokenize = 'porter unicode61'
      )
    `)

    if (onDisk === 0) {
      db.exec(`PRAGMA user_version = ${MEMORY_SQLITE_SCHEMA_VERSION}`)
    }
    return db
  } catch (error: unknown) {
    db.close()
    throw error
  }
}
