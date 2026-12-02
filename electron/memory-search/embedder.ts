/**
 * Sentence embeddings for the memory engine: a small BERT-style model
 * (all-MiniLM-L6-v2, int8-quantized ONNX) run by the ONNX runtime, mean
 * pooled over real tokens and L2-normalized, as sentence-transformers does.
 *
 * The runtime is passed in, not imported, so the same code runs in the
 * utility process and in the eval, and this file pulls in nothing native
 * by itself.
 */
import { WordPieceTokenizer } from "./tokenizer.ts";

/** The subset of onnxruntime-common the embedder uses. */
export interface OrtLike {
  Tensor: new (type: "int64", data: BigInt64Array, dims: readonly number[]) => unknown;
  InferenceSession: {
    create(model: Uint8Array, options?: Record<string, unknown>): Promise<OrtSessionLike>;
  };
}

export interface OrtSessionLike {
  readonly inputNames: readonly string[];
  run(feeds: Record<string, unknown>): Promise<Record<string, { data: unknown; dims: readonly number[] }>>;
  release?(): Promise<void>;
}

export interface EmbedderOptions {
  ort: OrtLike;
  model: Uint8Array;
  tokenizer: WordPieceTokenizer;
  /** Tokens per text, [CLS] and [SEP] included. */
  maxTokens?: number;
  sessionOptions?: Record<string, unknown>;
}

export interface TokenEvidence { mean: number; lowerQuartile: number }

export class Embedder {
  readonly dimensions: number;
  private readonly session: OrtSessionLike;
  private readonly ort: OrtLike;
  private readonly tokenizer: WordPieceTokenizer;
  private readonly maxTokens: number;

  private constructor(session: OrtSessionLike, options: EmbedderOptions, dimensions: number) {
    this.session = session;
    this.ort = options.ort;
    this.tokenizer = options.tokenizer;
    this.maxTokens = options.maxTokens ?? 256;
    this.dimensions = dimensions;
  }

  static async create(options: EmbedderOptions): Promise<Embedder> {
    const session = await options.ort.InferenceSession.create(options.model, options.sessionOptions ?? {});
    for (const name of ["input_ids", "attention_mask"]) {
      if (!session.inputNames.includes(name)) throw new Error(`embedding model has no ${name} input`);
    }
    const probe = new Embedder(session, options, 0);
    const dims = (await probe.embedRaw("probe")).length;
    return new Embedder(session, options, dims);
  }

  private async states(text: string): Promise<{ ids: number[]; data: Float32Array; width: number }> {
    const ids = this.tokenizer.encode(text, this.maxTokens);
    const n = ids.length;
    const inputIds = BigInt64Array.from(ids, (id) => BigInt(id));
    const mask = new BigInt64Array(n).fill(1n);
    const feeds: Record<string, unknown> = {
      input_ids: new this.ort.Tensor("int64", inputIds, [1, n]),
      attention_mask: new this.ort.Tensor("int64", mask, [1, n]),
    };
    if (this.session.inputNames.includes("token_type_ids")) {
      feeds.token_type_ids = new this.ort.Tensor("int64", new BigInt64Array(n), [1, n]);
    }
    const out = await this.session.run(feeds);
    const hidden = out.last_hidden_state ?? Object.values(out)[0];
    if (!hidden) throw new Error("embedding model returned no output");
    const data = hidden.data as Float32Array;
    if (hidden.dims.length !== 3 || hidden.dims[0] !== 1 || hidden.dims[1] !== n) throw new Error("embedding model must return token states [1, tokens, dimensions]");
    const width = hidden.dims[hidden.dims.length - 1];
    if (!Number.isInteger(width) || width < 1 || data.length !== n * width) throw new Error("invalid embedding output shape");
    return { ids, data, width };
  }

  private async embedRaw(text: string): Promise<Float32Array> {
    const { ids, data, width } = await this.states(text);
    const n = ids.length;
    const vec = new Float32Array(width);
    for (let t = 0; t < n; t++) {
      for (let d = 0; d < width; d++) vec[d] += data[t * width + d];
    }
    let norm = 0;
    for (let d = 0; d < width; d++) {
      vec[d] /= n;
      norm += vec[d] * vec[d];
    }
    if (!Number.isFinite(norm) || norm <= 0) throw new Error("embedding model returned an invalid vector");
    norm = Math.sqrt(norm);
    for (let d = 0; d < width; d++) vec[d] /= norm;
    return vec;
  }

  /** One normalized vector per text. */
  async embed(text: string): Promise<Float32Array> {
    return this.embedRaw(text);
  }

  /** Contextual token coverage, for a bounded shortlist of weak note matches.
   * Reuses the sentence model; it is corroborating evidence, not entailment.
   * No token-state cache persists deleted or previously visible note text.
   */
  async evidence(query: string, passages: readonly string[], words: readonly string[]): Promise<TokenEvidence[]> {
    if (!passages.length) return [];
    const q = await this.states(query);
    const keep = this.tokenizer.contentMask(query,words,this.maxTokens);
    const vectors = (states: Awaited<ReturnType<Embedder['states']>>, filter?: readonly boolean[]) => {
      const result: Float32Array[] = [];
      for (let t=1;t<states.ids.length-1;t++) {
        if (filter && !filter[t]) continue;
        const v=states.data.slice(t*states.width,(t+1)*states.width);
        let norm=0;for(const x of v)norm+=x*x;
        if (!Number.isFinite(norm) || norm<=0) throw new Error('invalid token evidence vector');
        norm=Math.sqrt(norm);for(let d=0;d<v.length;d++)v[d]/=norm;
        result.push(v);
      }
      return result;
    };
    const queryVectors=vectors(q,keep);
    if (!queryVectors.length) return passages.map(()=>({mean:0,lowerQuartile:0}));
    const result: TokenEvidence[]=[];
    for (const passage of passages) {
      const documentVectors=vectors(await this.states(passage));
      const scores=queryVectors.map(v=>{
        let best=0;for(const d of documentVectors)best=Math.max(best,dot(v,d));return best;
      }).sort((a,b)=>a-b);
      result.push({mean:scores.reduce((a,b)=>a+b,0)/scores.length,lowerQuartile:scores[Math.floor(scores.length/4)]});
    }
    return result;
  }

  async dispose(): Promise<void> {
    await this.session.release?.();
  }
}

export function dot(a: Float32Array, b: Float32Array): number {
  if (a.length !== b.length) throw new Error("embedding vector dimensions differ; rebuild the index");
  let s = 0;
  for (let i = 0; i < a.length; i++) s += a[i] * b[i];
  return s;
}
