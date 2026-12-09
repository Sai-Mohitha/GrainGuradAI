import type { GrainType, RetrievedGuideline } from '../../src/types.ts';
import { VERIFIED_GUIDELINES, type GuidelineDocument } from './guidelines.ts';

const STOPWORDS = new Set([
  'a', 'an', 'the', 'and', 'or', 'but', 'if', 'in', 'on', 'at', 'to', 'for', 'of', 'with',
  'by', 'from', 'as', 'is', 'are', 'was', 'were', 'be', 'been', 'being', 'this', 'that',
  'these', 'those', 'it', 'its', 'they', 'their', 'we', 'our', 'can', 'could', 'should',
  'would', 'will', 'may', 'might', 'must', 'what', 'why', 'how', 'when', 'where', 'which',
  'who', 'do', 'does', 'did', 'has', 'have', 'had', 'not', 'no', 'more', 'most', 'very',
  'than', 'then', 'into', 'over', 'under', 'also', 'such', 'about', 'between', 'within',
]);

function normalizeToken(token: string): string {
  // Lightweight deterministic suffix stripping for agricultural terms
  let t = token.toLowerCase().replace(/[^a-z0-9]/g, '');
  if (t === 'co2') return 'co2';
  if (t.length <= 2) return '';
  if (t.endsWith('ing') && t.length > 5) t = t.slice(0, -3);
  else if (t.endsWith('ies') && t.length > 4) t = `${t.slice(0, -3)}y`;
  else if (t.endsWith('es') && t.length > 4) t = t.slice(0, -2);
  else if (t.endsWith('s') && !t.endsWith('ss') && t.length > 4) t = t.slice(0, -1);
  return t;
}

export function tokenize(text: string): string[] {
  const raw = text
    .replace(/co₂/gi, 'co2')
    .toLowerCase()
    .split(/[^a-z0-9]+/);
  const tokens: string[] = [];
  for (const r of raw) {
    if (!r || STOPWORDS.has(r)) continue;
    const norm = normalizeToken(r);
    if (norm && !STOPWORDS.has(norm)) {
      tokens.push(norm);
    }
  }
  return tokens;
}

interface IndexedDocument {
  doc: GuidelineDocument;
  tfIdf: Map<string, number>;
  norm: number;
}

class TfidfRetriever {
  private idf = new Map<string, number>();
  private index: IndexedDocument[] = [];

  constructor(docs: GuidelineDocument[]) {
    const N = docs.length;
    const docFreq = new Map<string, number>();
    const docTokenLists: string[][] = [];

    for (const doc of docs) {
      // Weight title and category terms slightly higher by repeating title once
      const tokens = tokenize(`${doc.title} ${doc.title} ${doc.category} ${doc.grain_scope} ${doc.content}`);
      docTokenLists.push(tokens);
      const unique = new Set(tokens);
      for (const term of unique) {
        docFreq.set(term, (docFreq.get(term) ?? 0) + 1);
      }
    }

    // Smooth IDF: log((N + 1) / (df + 1)) + 1 (matches scikit-learn TfidfVectorizer default)
    for (const [term, df] of docFreq.entries()) {
      this.idf.set(term, Math.log((N + 1) / (df + 1)) + 1);
    }

    for (let i = 0; i < docs.length; i++) {
      const tokens = docTokenLists[i];
      const counts = new Map<string, number>();
      for (const t of tokens) counts.set(t, (counts.get(t) ?? 0) + 1);

      const vec = new Map<string, number>();
      let sqSum = 0;
      for (const [term, cnt] of counts.entries()) {
        const tf = 1 + Math.log(cnt); // sublinear TF scaling
        const weight = tf * (this.idf.get(term) ?? 1);
        vec.set(term, weight);
        sqSum += weight * weight;
      }

      this.index.push({
        doc: docs[i],
        tfIdf: vec,
        norm: Math.sqrt(sqSum) || 1,
      });
    }
  }

  search(query: string, topK = 4, grainPreference?: GrainType): RetrievedGuideline[] {
    const tokens = tokenize(query);
    if (tokens.length === 0) {
      return this.index.slice(0, topK).map((entry) => ({
        ...entry.doc,
        similarity_score: 0.1,
        matched_terms: [],
      }));
    }

    const qCounts = new Map<string, number>();
    for (const t of tokens) qCounts.set(t, (qCounts.get(t) ?? 0) + 1);

    const qVec = new Map<string, number>();
    let qSq = 0;
    for (const [term, cnt] of qCounts.entries()) {
      const idfVal = this.idf.get(term);
      if (idfVal === undefined) continue;
      const weight = (1 + Math.log(cnt)) * idfVal;
      qVec.set(term, weight);
      qSq += weight * weight;
    }
    const qNorm = Math.sqrt(qSq) || 1;

    const scored = this.index.map((entry) => {
      let dot = 0;
      const matched: string[] = [];
      for (const [term, qW] of qVec.entries()) {
        const dW = entry.tfIdf.get(term);
        if (dW !== undefined) {
          dot += qW * dW;
          matched.push(term);
        }
      }
      let cosine = dot / (qNorm * entry.norm);

      // Gentle grain-scope alignment without distorting genuine cosine relevance
      if (grainPreference && entry.doc.grain_scope !== 'General') {
        if (entry.doc.grain_scope === grainPreference) cosine = Math.min(1, cosine * 1.12);
        else cosine = cosine * 0.78;
      }

      return {
        ...entry.doc,
        similarity_score: Number(cosine.toFixed(4)),
        matched_terms: matched.slice(0, 8),
      };
    });

    scored.sort((a, b) => b.similarity_score - a.similarity_score);
    return scored.slice(0, topK);
  }
}

export const guidelineRetriever = new TfidfRetriever(VERIFIED_GUIDELINES);
