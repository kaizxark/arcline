/**
 * Automatic session-turn and document ingestion into ARCline Cold + Warm memory.
 * @module @deepseek-ai/dsh-memory-ingestor
 */

import type { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import type { MemoryChunkInput, SourceId } from '@deepseek-ai/dsh-memory'
import type { SessionEvent, SessionId, SessionSeq } from '@deepseek-ai/dsh-session'
import { chunkText, estimateTokens, extractWarmSummary } from './chunker.ts'

export { chunkText, estimateTokens, extractWarmSummary } from './chunker.ts'

/** Deployment configuration for `memory-ingestor`. */
export interface MemoryIngestorConfig {
  /** Whether to automatically index completed turns from `session/event`. Defaults to `true`. */
  autoIngestTurns?: boolean
  /** Maximum tokens per Cold Memory chunk. Defaults to `400`. */
  chunkSizeTokens?: number
  /** Overlap tokens between consecutive chunks. Defaults to `64`. */
  chunkOverlapTokens?: number
  /** Minimum turn character length before indexing. Defaults to `40`. */
  minTurnChars?: number
}

/** Schemastery schema for `memory-ingestor` configuration. */
export const Config: z<MemoryIngestorConfig> = z.object({
  autoIngestTurns: z.boolean().default(true),
  chunkSizeTokens: z.number().step(1).min(64).max(4096).default(400),
  chunkOverlapTokens: z.number().step(1).min(0).max(1024).default(64),
  minTurnChars: z.number().step(1).min(1).default(40),
})

interface ResolvedIngestorConfig {
  readonly autoIngestTurns: boolean
  readonly chunkSizeTokens: number
  readonly chunkOverlapTokens: number
  readonly minTurnChars: number
}

function resolveConfig(config: MemoryIngestorConfig): ResolvedIngestorConfig {
  return {
    autoIngestTurns: config.autoIngestTurns ?? true,
    chunkSizeTokens: config.chunkSizeTokens ?? 400,
    chunkOverlapTokens: config.chunkOverlapTokens ?? 64,
    minTurnChars: config.minTurnChars ?? 40,
  }
}

/**
 * Chunk, summarize, and ingest an arbitrary document into Cold + Warm memory.
 * @param ctx - Cordis context with `ctx.memory`.
 * @param input - document title, content, and optional metadata/sessionId.
 * @param chunkSizeTokens - max tokens per chunk.
 * @param overlapTokens - overlap tokens between chunks.
 * @returns persisted `SourceId`.
 */
export async function ingestDocumentText(
  ctx: Context,
  input: {
    readonly title: string
    readonly content: string
    readonly sessionId?: SessionId
    readonly metadata?: Readonly<Record<string, unknown>>
  },
  chunkSizeTokens = 400,
  overlapTokens = 64,
): Promise<SourceId> {
  const parts = chunkText(input.content, chunkSizeTokens, overlapTokens)
  const chunks: MemoryChunkInput[] = parts.map((content, chunkIndex) => {
    const { summary, keywords } = extractWarmSummary(content)
    return {
      chunkIndex,
      content,
      summary,
      keywords,
      tokenCount: estimateTokens(content),
    }
  })
  return ctx.memory.ingest({
    sourceKind: 'document',
    ...(input.sessionId !== undefined ? { sessionId: input.sessionId } : {}),
    title: input.title,
    ...(input.metadata !== undefined ? { metadata: input.metadata } : {}),
    chunks,
  })
}

function extractEventText(event: SessionEvent): string {
  if (event.type === 'user/message') {
    const content = event.data.content
    if (typeof content === 'string') return content
    if (!Array.isArray(content)) return ''
    return content
      .map((p) => (typeof p === 'object' && p !== null && 'text' in p && typeof p.text === 'string' ? p.text : ''))
      .filter((s) => s.length > 0)
      .join('\n')
  }
  if (event.type === 'assistant/message') {
    const data = event.data as { stream?: { frames?: Array<{ type?: string; text?: string }> }; text?: unknown }
    if (typeof data.text === 'string') return data.text
    if (Array.isArray(data.stream?.frames)) {
      return data.stream.frames
        .map((f) => (typeof f.text === 'string' ? f.text : ''))
        .filter((s) => s.length > 0)
        .join('')
    }
    return ''
  }
  return ''
}

/** Cordis plugin name. */
export const name = 'memory-ingestor'

/** Required sibling services. */
export const inject = ['memory']

/**
 * Mount automatic turn-to-memory ingestion on `session/event`.
 * @param ctx - Cordis plugin context.
 * @param config - ingestor configuration.
 */
export function apply(ctx: Context, config: MemoryIngestorConfig = {}): void {
  const resolved = resolveConfig(config)
  if (!resolved.autoIngestTurns) return

  const turnBuffers = new Map<string, { seqStart: SessionSeq; lines: string[] }>()
  const pending = new Set<Promise<void>>()

  const track = (op: Promise<void>): void => {
    pending.add(op)
    const done = (): void => { pending.delete(op) }
    void op.then(done, done)
  }

  ctx.effect(function* () {
    yield async () => { await Promise.allSettled(pending) }
    yield ctx.on('session/event', (session, event) => {
      const sessionId = session.id
      if (event.type === 'user/message' || event.type === 'assistant/message') {
        // Skip memory-retrieval injections so we don't re-index already retrieved memory.
        if (
          event.type === 'user/message'
          && typeof event.data.source === 'object'
          && event.data.source !== null
          && 'kind' in event.data.source
          && event.data.source.kind === 'memory-retrieval'
        ) {
          return
        }
        const text = extractEventText(event)
        if (text.length === 0) return
        const role = event.type === 'user/message' ? 'User' : 'Assistant'
        let buf = turnBuffers.get(sessionId)
        if (buf === undefined) {
          buf = { seqStart: event.seq, lines: [] }
          turnBuffers.set(sessionId, buf)
        }
        buf.lines.push(`${role}: ${text}`)
      } else if (event.type === 'turn/end') {
        const buf = turnBuffers.get(sessionId)
        turnBuffers.delete(sessionId)
        if (buf === undefined) return
        const combined = buf.lines.join('\n\n')
        if (combined.length < resolved.minTurnChars) return

        const parts = chunkText(combined, resolved.chunkSizeTokens, resolved.chunkOverlapTokens)
        const chunks: MemoryChunkInput[] = parts.map((content, chunkIndex) => {
          const { summary, keywords } = extractWarmSummary(content)
          return {
            chunkIndex,
            content,
            summary,
            keywords,
            tokenCount: estimateTokens(content),
            seqStart: buf.seqStart,
            seqEnd: event.seq,
          }
        })

        track(
          ctx.memory
            .ingest({
              sourceKind: 'session',
              sessionId,
              title: `Session turn seq ${buf.seqStart}-${event.seq}`,
              chunks,
            })
            .then(() => undefined),
        )
      } else if ((event.type as string) === 'compaction/summary') {
        const rawEvent = event as unknown as {
          seq: SessionSeq
          data?: {
            summary?: Array<{ type?: string; text?: string }>
            shadowedRange?: { start?: SessionSeq; end?: SessionSeq }
          }
        }
        const data = rawEvent.data ?? {}
        const summaryText = Array.isArray(data.summary)
          ? data.summary.map((b) => (typeof b.text === 'string' ? b.text : '')).filter(Boolean).join('\n')
          : ''
        if (summaryText.length >= resolved.minTurnChars) {
          const { summary, keywords } = extractWarmSummary(summaryText)
          track(
            ctx.memory
              .ingest({
                sourceKind: 'session',
                sessionId,
                title: `Compaction summary seq ${data.shadowedRange?.start ?? 0}-${data.shadowedRange?.end ?? rawEvent.seq}`,
                chunks: [{
                  chunkIndex: 0,
                  content: summaryText,
                  summary,
                  keywords,
                  tokenCount: estimateTokens(summaryText),
                  ...(data.shadowedRange?.start !== undefined ? { seqStart: data.shadowedRange.start } : {}),
                  ...(data.shadowedRange?.end !== undefined ? { seqEnd: data.shadowedRange.end } : {}),
                }],
              })
              .then(() => undefined),
          )
        }
      }
    })
  }, 'memory-ingestor lifecycle')
}
