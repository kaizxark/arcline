import type { Branded } from '@deepseek-ai/dsh-brand'

/** Stable identity for an ingested Cold Memory source (conversation span or document). */
export type SourceId = Branded<'MemorySourceId'>

/**
 * Brand a Cold Memory source identifier.
 * @param id - opaque source identifier.
 * @returns the same string, branded.
 */
export function SourceId(id: string): SourceId {
  return id as SourceId
}

/** Stable identity for a single chunk stored in Cold Memory. */
export type ChunkId = Branded<'MemoryChunkId'>

/**
 * Brand a Cold Memory chunk identifier.
 * @param id - opaque chunk identifier.
 * @returns the same string, branded.
 */
export function ChunkId(id: string): ChunkId {
  return id as ChunkId
}

/** Stable identity for a Warm Memory summary and index entry. */
export type MemoryEntryId = Branded<'MemoryEntryId'>

/**
 * Brand a Warm Memory entry identifier.
 * @param id - opaque entry identifier.
 * @returns the same string, branded.
 */
export function MemoryEntryId(id: string): MemoryEntryId {
  return id as MemoryEntryId
}
