/**
 * Ranked text search (BM25) over short descriptions. No embeddings: it has to
 * work with any model, and with none set up for searching.
 */
export interface RankedItem {
  name: string;
  description: string;
}

const SATURATION = 1.2;
const LENGTH_WEIGHT = 0.75;
const NAME_WEIGHT = 3;
const PREFIX_WEIGHT = 0.3;
const MIN_PREFIX = 3;

function words(text: string): string[] {
  return text
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean)
    .map((word) => (word.length > 3 && /[^s]s$/.test(word) ? word.slice(0, -1) : word));
}

/** The best matches first; nothing that shares no word with the query. */
export function rank<T extends RankedItem>(items: T[], query: string, limit: number): T[] {
  const wanted = [...new Set(words(query))];
  const docs = items.map((item) => {
    const counts = new Map<string, number>();
    const add = (text: string, weight: number): void => {
      for (const word of words(text)) counts.set(word, (counts.get(word) ?? 0) + weight);
    };
    add(item.name, NAME_WEIGHT);
    add(item.description, 1);
    return { item, counts, length: [...counts.values()].reduce((sum, count) => sum + count, 0) };
  });
  const average = docs.reduce((sum, doc) => sum + doc.length, 0) / (docs.length || 1) || 1;

  const frequency = (counts: Map<string, number>, word: string): number => {
    const exact = counts.get(word);
    if (exact || word.length < MIN_PREFIX) return exact ?? 0;
    let best = 0;
    for (const [other, count] of counts) {
      if (other.startsWith(word)) best = Math.max(best, count * PREFIX_WEIGHT);
    }
    return best;
  };

  const scores = docs.map(() => 0);
  for (const word of wanted) {
    const found = docs.map((doc) => frequency(doc.counts, word));
    const having = found.filter((count) => count > 0).length;
    const rarity = Math.log(1 + (docs.length - having + 0.5) / (having + 0.5));
    found.forEach((count, index) => {
      const size = 1 - LENGTH_WEIGHT + (LENGTH_WEIGHT * docs[index].length) / average;
      scores[index] += (rarity * count * (SATURATION + 1)) / (count + SATURATION * size);
    });
  }
  return docs
    .map((doc, index) => ({ item: doc.item, score: scores[index] }))
    .filter(({ score }) => score > 0)
    .sort((a, b) => b.score - a.score || a.item.name.localeCompare(b.item.name))
    .slice(0, limit)
    .map(({ item }) => item);
}
