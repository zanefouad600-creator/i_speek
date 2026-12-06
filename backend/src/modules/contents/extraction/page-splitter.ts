/**
 * Splits extracted text into logical reading pages.
 *
 * Rules: paragraph boundaries are never merged across, sentences are kept
 * whole where they fit, words are never cut. A single sentence longer than
 * the limit is split at word boundaries; a single word longer than the limit
 * is the only case that falls back to a hard character split.
 */
export function splitTextIntoChunks(text: string, maxChars: number): string[] {
  const limit = Math.max(1, Math.floor(maxChars));
  const normalized = text.replace(/\r\n?/g, '\n');
  const paragraphs = normalized
    .split(/\n{2,}/)
    .map((paragraph) => paragraph.replace(/\s*\n\s*/g, ' ').trim())
    .filter((paragraph) => paragraph.length > 0);

  const chunks: string[] = [];
  for (const paragraph of paragraphs) {
    chunks.push(...chunkParagraph(paragraph, limit));
  }
  return chunks;
}

function chunkParagraph(paragraph: string, limit: number): string[] {
  const chunks: string[] = [];
  let current = '';

  const flush = () => {
    if (current.trim().length > 0) {
      chunks.push(current.trim());
    }
    current = '';
  };

  for (const sentence of splitSentences(paragraph)) {
    const trimmed = sentence.trim();
    if (trimmed.length === 0) {
      continue;
    }
    if (trimmed.length > limit) {
      flush();
      chunks.push(...splitLongSentence(trimmed, limit));
      continue;
    }
    if (current.length === 0) {
      current = trimmed;
    } else if (current.length + 1 + trimmed.length <= limit) {
      current = `${current} ${trimmed}`;
    } else {
      flush();
      current = trimmed;
    }
  }
  flush();
  return chunks;
}

function splitSentences(paragraph: string): string[] {
  const sentences = paragraph.match(/[^.!?]+[.!?]+["')\]]*\s*|[^.!?]+$/g);
  return sentences ?? [paragraph];
}

function splitLongSentence(sentence: string, limit: number): string[] {
  const chunks: string[] = [];
  let current = '';

  const flush = () => {
    if (current.trim().length > 0) {
      chunks.push(current.trim());
    }
    current = '';
  };

  for (const word of sentence.split(/\s+/).filter(Boolean)) {
    if (word.length > limit) {
      flush();
      for (let i = 0; i < word.length; i += limit) {
        chunks.push(word.slice(i, i + limit));
      }
      continue;
    }
    if (current.length === 0) {
      current = word;
    } else if (current.length + 1 + word.length <= limit) {
      current = `${current} ${word}`;
    } else {
      flush();
      current = word;
    }
  }
  flush();
  return chunks;
}

export function countWords(text: string): number {
  const trimmed = text.trim();
  if (trimmed.length === 0) {
    return 0;
  }
  return trimmed.split(/\s+/).length;
}
