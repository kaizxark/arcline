/**
 * Comparative evaluation benchmark for ARCline Adaptive External Memory.
 * Measures Recall@K, MRR, context token savings, and retrieval latency across
 * BM25-only, Vector-only, and Hybrid (BM25 + Vector RRF) modes.
 *
 * Usage:
 *   pnpm exec tsx benchmarks/memory-eval/eval.ts
 */

import { Context } from '@deepseek-ai/cordis'
import { SessionId } from '@deepseek-ai/dsh-session'
import * as memoryEmbedder from '@deepseek-ai/dsh-memory-embedder'
import * as memorySqlite from '@deepseek-ai/dsh-memory-sqlite'
import * as memoryIngestor from '@deepseek-ai/dsh-memory-ingestor'
import { ingestDocumentText } from '@deepseek-ai/dsh-memory-ingestor'
import type { MemorySearchMode } from '@deepseek-ai/dsh-memory'

interface EvalCase {
  readonly id: string
  readonly title: string
  readonly content: string
  readonly query: string
}

const NEEDLE_CASES: readonly EvalCase[] = [
  {
    id: 'needle-1',
    title: 'Database Failover Runbook',
    content: 'Primary PostgreSQL replica failover uses pg_promote withwal_keep_size=2048MB on node db-prod-03.',
    query: 'Which node and command are used for PostgreSQL replica failover?',
  },
  {
    id: 'needle-2',
    title: 'TLS Certificate Rotation',
    content: 'Internal mTLS certificates expire every 72 hours and are renewed by cert-manager issuer vault-pki-prod.',
    query: 'What renews internal mTLS certificates and how often do they expire?',
  },
  {
    id: 'needle-3',
    title: 'Rate Limiter Configuration',
    content: 'The API gateway enforces a sliding window of 1200 requests per minute per tenant using Redis Lua scripts.',
    query: 'How is the API gateway tenant rate limit implemented?',
  },
  {
    id: 'needle-4',
    title: 'Quantized Model Deployment',
    content: 'Qwen2.5-3B-Instruct runs in Q4_K_M quantization with a 4096-token Hot context window on 4GB VRAM.',
    query: 'What quantization and Hot context limit does Qwen2.5-3B use?',
  },
  {
    id: 'needle-5',
    title: 'Kafka Consumer Lag Incident',
    content: 'Consumer group billing-workers stalled on partition 7 due to a poison-pill Avro schema version 14.',
    query: 'Why did the billing-workers Kafka consumer group stall?',
  },
  {
    id: 'needle-6',
    title: 'Auth Token Signing Key',
    content: 'JWT access tokens use EdDSA (Ed25519) keys rotated via KUBE_SECRET_JWT_KEY in namespace identity-core.',
    query: 'Which algorithm and secret variable are used for JWT signing?',
  },
]

function buildDistractors(count: number): Array<{ title: string; content: string }> {
  const topics = [
    'Frontend React component styling with Tailwind CSS utility classes and responsive breakpoints.',
    'Weekly sprint retrospective notes covering backlog grooming and story point estimation.',
    'CI pipeline caching optimization for pnpm store and Docker layer builds.',
    'Unit test coverage reports for utility string formatting and date parsing helpers.',
    'Accessibility audit checklist for keyboard navigation and ARIA landmark roles.',
  ]
  return Array.from({ length: count }, (_, i) => ({
    title: `Historical Turn #${i + 1}`,
    content: `${topics[i % topics.length]} Reference log entry ${i + 100} with routine status OK.`,
  }))
}

async function runMode(mode: MemorySearchMode): Promise<void> {
  const ctx = new Context()
  await ctx.plugin(memoryEmbedder, { mode: 'local-hash', dimensions: 384 })
  await ctx.plugin(memorySqlite, { path: ':memory:', defaultMinScore: 0 })
  await ctx.plugin(memoryIngestor, { autoIngestTurns: false })

  const sessionId = SessionId('eval-session')
  const tIngestStart = performance.now()

  const distractors = buildDistractors(94)
  for (const d of distractors) {
    await ingestDocumentText(ctx, { title: d.title, content: d.content, sessionId })
  }
  const expectedSourceByNeedle = new Map<string, string>()
  for (const needle of NEEDLE_CASES) {
    const srcId = await ingestDocumentText(ctx, { title: needle.title, content: needle.content, sessionId })
    expectedSourceByNeedle.set(needle.id, srcId)
  }
  const ingestMs = performance.now() - tIngestStart
  const stats = await ctx.memory.stats()

  let hitsAt1 = 0
  let hitsAt4 = 0
  let rrSum = 0
  let injectedTokensSum = 0
  const latencies: number[] = []

  for (const needle of NEEDLE_CASES) {
    const expectedSource = expectedSourceByNeedle.get(needle.id)!
    const res = await ctx.memory.retrieve({ query: needle.query, mode, topK: 4, sessionId }, 600)
    latencies.push(res.durationMs)
    injectedTokensSum += res.totalTokensInjected

    const rankIdx = res.hits.findIndex((h) => h.sourceId === expectedSource)
    if (rankIdx === 0) hitsAt1++
    if (rankIdx !== -1 && rankIdx < 4) hitsAt4++
    if (rankIdx !== -1) rrSum += 1 / (rankIdx + 1)
  }

  const n = NEEDLE_CASES.length
  const avgInjected = Math.round(injectedTokensSum / n)
  const avgLatency = (latencies.reduce((a, b) => a + b, 0) / n).toFixed(2)
  const compressionRatio = (stats.totalColdTokens / Math.max(1, avgInjected)).toFixed(1)

  console.log(
    `| ${mode.padEnd(6)} | R@1: ${((hitsAt1 / n) * 100).toFixed(1)}% | R@4: ${((hitsAt4 / n) * 100).toFixed(1)}% | MRR: ${(rrSum / n).toFixed(3)} | Avg Injected: ${avgInjected}/${stats.totalColdTokens} tok (${compressionRatio}x saved) | Avg Latency: ${avgLatency}ms | Ingest: ${Math.round(ingestMs)}ms |`,
  )

  await ctx.fiber.dispose()
}

async function main(): Promise<void> {
  console.log('=== ARCline Adaptive External Memory Evaluation (100 Cold Chunks) ===')
  for (const mode of ['bm25', 'vector', 'hybrid'] as const) {
    await runMode(mode)
  }
}

void main()
