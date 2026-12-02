/**
 * Relevance of a passage to a question, read together by a small
 * cross-encoder (ms-marco-MiniLM-L-6-v2, int8-quantized ONNX): one logit per
 * pair, above 0 when the passage answers the question and well below when it
 * doesn't. Unlike the embedding's similarity, which every passage has some
 * of, this says whether anything relevant was found at all, so the engine
 * uses it to abstain, and to order the few best candidates.
 *
 * Like the embedder, the runtime is passed in.
 */
import type { OrtLike, OrtSessionLike } from "./embedder.ts";
import type { WordPieceTokenizer } from "./tokenizer.ts";

export interface RerankerOptions {
  ort: OrtLike;
  model: Uint8Array;
  tokenizer: WordPieceTokenizer;
  /** Tokens per pair, special tokens included. */
  maxTokens?: number;
  sessionOptions?: Record<string, unknown>;
}

export class Reranker {
  private readonly session: OrtSessionLike;
  private readonly ort: OrtLike;
  private readonly tokenizer: WordPieceTokenizer;
  private readonly maxTokens: number;

  private constructor(session: OrtSessionLike, options: RerankerOptions) {
    this.session = session;
    this.ort = options.ort;
    this.tokenizer = options.tokenizer;
    this.maxTokens = options.maxTokens ?? 256;
  }

  static async create(options: RerankerOptions): Promise<Reranker> {
    const session = await options.ort.InferenceSession.create(options.model, options.sessionOptions ?? {});
    for (const name of ["input_ids", "attention_mask"]) {
      if (!session.inputNames.includes(name)) throw new Error(`relevance model has no ${name} input`);
    }
    const reranker = new Reranker(session, options);
    const [probe] = await reranker.score("probe", ["probe"]);
    if (!Number.isFinite(probe)) throw new Error("relevance model returned no score");
    return reranker;
  }

  /** One logit per passage, in order; all pairs in one padded batch. */
  async score(query: string, passages: readonly string[]): Promise<number[]> {
    if (!passages.length) return [];
    const pairs = passages.map((p) => this.tokenizer.encodePair(query, p, this.maxTokens));
    const width = Math.max(...pairs.map((p) => p.ids.length));
    const n = pairs.length;
    const ids = new BigInt64Array(n * width);
    const mask = new BigInt64Array(n * width);
    const types = new BigInt64Array(n * width);
    pairs.forEach((pair, row) => {
      pair.ids.forEach((id, i) => {
        ids[row * width + i] = BigInt(id);
        mask[row * width + i] = 1n;
        types[row * width + i] = BigInt(pair.typeIds[i]);
      });
    });
    const feeds: Record<string, unknown> = {
      input_ids: new this.ort.Tensor("int64", ids, [n, width]),
      attention_mask: new this.ort.Tensor("int64", mask, [n, width]),
    };
    if (this.session.inputNames.includes("token_type_ids")) feeds.token_type_ids = new this.ort.Tensor("int64", types, [n, width]);
    const out = await this.session.run(feeds);
    const logits = out.logits ?? Object.values(out)[0];
    if (!logits) throw new Error("relevance model returned no output");
    return Array.from(logits.data as Float32Array).slice(0, n);
  }

  async dispose(): Promise<void> {
    await this.session.release?.();
  }
}
