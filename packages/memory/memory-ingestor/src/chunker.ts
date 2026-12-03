/**
 * Token-aware text chunker and zero-LLM extractive Warm summarizer.
 * Designed to run with minimal CPU/RAM overhead on resource-constrained hosts.
 * @module @deepseek-ai/dsh-memory-ingestor/chunker
 */

const STOPWORDS = new Set([
  'the', 'a', 'an', 'and', 'or', 'but', 'in', 'on', 'at', 'to', 'for', 'of',
  'with', 'by', 'from', 'is', 'are', 'was', 'were', 'be', 'been', 'being',
  'have', 'has', 'had', 'do', 'does', 'did', 'will', 'would', 'could', 'should',
  'may', 'might', 'can', 'this', 'that', 'these', 'those', 'it', 'its', 'as',
  'if', 'then', 'else', 'when', 'where', 'which', 'who', 'what', 'how', 'not',
])

/**
 * Estimate token count for a string (~4 chars per token).
 * @param text - input string.
 * @returns positive integer token estimate.
 */
export function estimateTokens(text: string): number {
  const trimmed = text.trim()
  if (trimmed.length === 0) return 0
  return Math.max(1, Math.ceil(trimmed.length / 4))
}

/**
 * Split text into overlapping token-bounded chunks, preserving paragraph/line boundaries.
 * @param text - source text to chunk.
 * @param maxTokens - maximum tokens per chunk.
 * @param overlapTokens - overlap tokens carried from the end of the previous chunk.
 * @returns non-empty array of chunk strings.
 */
export function chunkText(text: string, maxTokens = 400, overlapTokens = 64): string[] {
  const cleaned = text.trim()
  if (cleaned.length === 0) return []
  if (estimateTokens(cleaned) <= maxTokens) return [cleaned]

  const maxChars = Math.max(128, maxTokens * 4)
  const overlapChars = Math.max(0, Math.min(Math.floor(maxChars / 2), overlapTokens * 4))
  const paragraphs = cleaned.split(/\n{2,}/)

  const chunks: string[] = []
  let current = ''

  const pushChunk = (value: string): void => {
    const t = value.trim()
    if (t.length > 0) chunks.push(t)
  }

  for (const para of paragraphs) {
    if (para.length > maxChars) {
      if (current.length > 0) {
        pushChunk(current)
        current = ''
      }
      // Hard-split oversized paragraph on whitespace/lines.
      let start = 0
      while (start < para.length) {
        let end = Math.min(para.length, start + maxChars)
        if (end < para.length) {
          const lastSpace = para.lastIndexOf(' ', end)
          if (lastSpace > start + Math.floor(maxChars * 0.5)) {
            end = lastSpace
          }
        }
        pushChunk(para.slice(start, end))
        if (end >= para.length) break
        start = Math.max(end - overlapChars, start + 1)
      }
      continue
    }

    const candidate = current.length === 0 ? para : `${current}\n\n${para}`
    if (candidate.length <= maxChars) {
      current = candidate
    } else {
      pushChunk(current)
      const tail = overlapChars > 0 ? current.slice(-overlapChars) : ''
      current = tail.length > 0 ? `${tail}\n\n${para}` : para
    }
  }

  if (current.length > 0) pushChunk(current)
  return chunks
}

/**
 * Extract a concise Warm Memory summary and keyword string without calling an LLM.
 * @param text - Cold chunk content.
 * @param maxSummaryChars - maximum summary length.
 * @returns extractive summary and space-separated top keywords.
 */
export function extractWarmSummary(
  text: string,
  maxSummaryChars = 240,
): { summary: string; keywords: string } {
  const cleaned = text.replace(/\s+/g, ' ').trim()
  const freq = new Map<string, number>()

  for (const raw of cleaned.toLowerCase().split(/[^a-z0-9_.-]+/)) {
    if (raw.length < 3 || STOPWORDS.has(raw)) continue
    freq.set(raw, (freq.get(raw) ?? 0) + 1)
  }

  const topKeywords = [...freq.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 12)
    .map(([word]) => word)
    .join(' ')

  const sentences = cleaned.split(/(?<=[.!?])\s+/).filter((s) => s.length > 0)
  if (sentences.length <= 1) {
    const summary = cleaned.length <= maxSummaryChars ? cleaned : `${cleaned.slice(0, maxSummaryChars - 3)}...`
    return { summary, keywords: topKeywords }
  }

  // Score sentences by keyword density + position bias (first sentence weighted higher).
  const scored = sentences.map((sentence, idx) => {
    const words = sentence.toLowerCase().split(/[^a-z0-9_.-]+/)
    let score = idx === 0 ? 2.0 : 0
    for (const w of words) {
      score += freq.get(w) ?? 0
    }
    return { sentence, idx, score: score / Math.max(1, Math.sqrt(words.length)) }
  })

  scored.sort((a, b) => b.score - a.score)
  const chosen: Array<{ sentence: string; idx: number }> = []
  let len = 0
  for (const item of scored) {
    if (len + item.sentence.length + 1 > maxSummaryChars && chosen.length > 0) continue
    chosen.push({ sentence: item.sentence, idx: item.idx })
    len += item.sentence.length + 1
    if (len >= maxSummaryChars) break
  }

  chosen.sort((a, b) => a.idx - b.idx)
  const summary = chosen.map((c) => c.sentence).join(' ')
  return {
    summary: summary.length <= maxSummaryChars ? summary : `${summary.slice(0, maxSummaryChars - 3)}...`,
    keywords: topKeywords,
  }
}
