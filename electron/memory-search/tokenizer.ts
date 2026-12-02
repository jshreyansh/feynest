/**
 * BERT WordPiece tokenizer for the memory engine's embedding model
 * (all-MiniLM-L6-v2's tokenizer.json: BertNormalizer with lowercase and
 * accent stripping, BertPreTokenizer, WordPiece with "##" continuations,
 * [CLS] … [SEP]). Written here so the engine needs only the ONNX runtime, not
 * a tokenizers library; tests/memory-search-tokenizer.test.ts pins its output
 * to what transformers.js produces for the same text.
 */

export interface WordPieceConfig {
  vocab: Record<string, number>;
  unkToken: string;
  clsToken: string;
  sepToken: string;
  continuingPrefix: string;
  maxInputCharsPerWord: number;
  lowercase: boolean;
  stripAccents: boolean;
  handleChineseChars: boolean;
  cleanText: boolean;
  specialTokens?: Record<string, number>;
}

/** Reads the parts of a Hugging Face tokenizer.json this tokenizer understands; anything else is refused. */
export function wordPieceConfigFromTokenizerJson(json: unknown): WordPieceConfig {
  const t = json as {
    added_tokens?: Array<{ content: string; id: number; special?: boolean }>;
    normalizer?: { type?: string; clean_text?: boolean; handle_chinese_chars?: boolean; strip_accents?: boolean | null; lowercase?: boolean };
    pre_tokenizer?: { type?: string };
    model?: { type?: string; vocab?: Record<string, number>; unk_token?: string; continuing_subword_prefix?: string; max_input_chars_per_word?: number };
  };
  if (t?.model?.type !== "WordPiece" || !t.model.vocab) throw new Error("tokenizer.json: expected a WordPiece model");
  if (t.normalizer?.type !== "BertNormalizer") throw new Error("tokenizer.json: expected a BertNormalizer");
  if (t.pre_tokenizer?.type !== "BertPreTokenizer") throw new Error("tokenizer.json: expected a BertPreTokenizer");
  const lowercase = t.normalizer.lowercase !== false;
  return {
    vocab: t.model.vocab,
    specialTokens: Object.fromEntries((t.added_tokens ?? []).filter(a => a.special && t.model!.vocab![a.content] === a.id).map(a => [a.content, a.id])),
    unkToken: t.model.unk_token ?? "[UNK]",
    clsToken: "[CLS]",
    sepToken: "[SEP]",
    continuingPrefix: t.model.continuing_subword_prefix ?? "##",
    maxInputCharsPerWord: t.model.max_input_chars_per_word ?? 100,
    lowercase,
    // BertNormalizer: strip_accents unset follows lowercase.
    stripAccents: t.normalizer.strip_accents ?? lowercase,
    handleChineseChars: t.normalizer.handle_chinese_chars !== false,
    cleanText: t.normalizer.clean_text !== false,
  };
}

function isControl(ch: string): boolean {
  if (ch === "\t" || ch === "\n" || ch === "\r") return false;
  return /\p{Cc}|\p{Cf}|\p{Co}|\p{Cs}/u.test(ch);
}

function isWhitespace(ch: string): boolean {
  if (ch === " " || ch === "\t" || ch === "\n" || ch === "\r") return true;
  return /\p{Zs}/u.test(ch);
}

function isPunctuation(ch: string): boolean {
  const cp = ch.codePointAt(0)!;
  if ((cp >= 33 && cp <= 47) || (cp >= 58 && cp <= 64) || (cp >= 91 && cp <= 96) || (cp >= 123 && cp <= 126)) return true;
  return /\p{P}/u.test(ch);
}

function isChineseChar(cp: number): boolean {
  return (
    (cp >= 0x4e00 && cp <= 0x9fff) ||
    (cp >= 0x3400 && cp <= 0x4dbf) ||
    (cp >= 0x20000 && cp <= 0x2a6df) ||
    (cp >= 0x2a700 && cp <= 0x2b73f) ||
    (cp >= 0x2b740 && cp <= 0x2b81f) ||
    (cp >= 0x2b820 && cp <= 0x2ceaf) ||
    (cp >= 0xf900 && cp <= 0xfaff) ||
    (cp >= 0x2f800 && cp <= 0x2fa1f)
  );
}

export class WordPieceTokenizer {
  private readonly unkId: number;
  private readonly clsId: number;
  private readonly sepId: number;
  private readonly config: WordPieceConfig;
  /** A Map, so words like "constructor" don't find Object.prototype's members. */
  private readonly vocab: Map<string, number>;

  constructor(config: WordPieceConfig) {
    this.config = config;
    this.vocab = new Map(Object.entries(config.vocab));
    const id = (token: string) => {
      const value = this.vocab.get(token);
      if (value === undefined) throw new Error(`tokenizer: ${token} is not in the vocabulary`);
      return value;
    };
    this.unkId = id(config.unkToken);
    this.clsId = id(config.clsToken);
    this.sepId = id(config.sepToken);
  }

  normalize(text: string): string {
    let out = "";
    for (const ch of text) {
      const cp = ch.codePointAt(0)!;
      if (this.config.cleanText) {
        if (cp === 0 || cp === 0xfffd || isControl(ch)) continue;
        if (isWhitespace(ch)) {
          out += " ";
          continue;
        }
      }
      if (this.config.handleChineseChars && isChineseChar(cp)) {
        out += ` ${ch} `;
        continue;
      }
      out += ch;
    }
    if (this.config.stripAccents) out = out.normalize("NFD").replace(/\p{Mn}/gu, "");
    if (this.config.lowercase) out = out.toLowerCase();
    return out;
  }

  /** Whitespace-separated words, with every punctuation character its own word. */
  preTokenize(text: string): string[] {
    const words: string[] = [];
    let current = "";
    for (const ch of text) {
      if (isWhitespace(ch)) {
        if (current) words.push(current);
        current = "";
      } else if (isPunctuation(ch)) {
        if (current) words.push(current);
        words.push(ch);
        current = "";
      } else {
        current += ch;
      }
    }
    if (current) words.push(current);
    return words;
  }

  private wordPiece(word: string, out: number[]): void {
    const chars = Array.from(word);
    if (chars.length > this.config.maxInputCharsPerWord) {
      out.push(this.unkId);
      return;
    }
    const pieces: number[] = [];
    let start = 0;
    while (start < chars.length) {
      let end = chars.length;
      let found: number | undefined;
      while (start < end) {
        const piece = (start > 0 ? this.config.continuingPrefix : "") + chars.slice(start, end).join("");
        const id = this.vocab.get(piece);
        if (id !== undefined) {
          found = id;
          break;
        }
        end -= 1;
      }
      if (found === undefined) {
        out.push(this.unkId);
        return;
      }
      pieces.push(found);
      start = end;
    }
    out.push(...pieces);
  }

  private tokenPieces(text: string, limit: number, keep?: ReadonlySet<string>): { ids: number[]; selected: boolean[] } {
    const ids: number[] = [];
    const selected: boolean[] = [];
    // Added special tokens are recognized before BERT normalization, just
    // as Hugging Face's tokenizer does (literal [MASK] stays one token).
    const special = this.config.specialTokens ?? {};
    const pattern = Object.keys(special).sort((a,b) => b.length-a.length).map(t => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|");
    const parts = pattern ? text.split(new RegExp(`(${pattern})`, 'g')) : [text];
    for (const part of parts) {
      if (Object.hasOwn(special, part)) { ids.push(special[part]); selected.push(false); }
      else for (const word of this.preTokenize(this.normalize(part))) {
        const before=ids.length;
        this.wordPiece(word, ids);
        for(let i=before;i<ids.length;i++)selected.push(keep?.has(word)??true);
        if (ids.length >= limit) break;
      }
      if (ids.length >= limit) break;
    }
    ids.length = Math.min(ids.length, limit);
    selected.length=ids.length;
    return {ids,selected};
  }

  /** Word-piece ids of a text, no special tokens, stopping after `limit`. */
  pieces(text: string, limit: number): number[] {
    return this.tokenPieces(text,limit).ids;
  }

  /** Select positions by whole normalized words, not shared subword ids. */
  contentMask(text: string, words: readonly string[], maxLength: number): boolean[] {
    if (!Number.isInteger(maxLength) || maxLength<2) throw new Error('token limit must be >= 2');
    const keep=new Set(words.flatMap(word=>this.preTokenize(this.normalize(word))));
    return [false,...this.tokenPieces(text,maxLength-2,keep).selected,false];
  }

  /**
   * A pair, as a cross-encoder reads it: [CLS] a [SEP] b [SEP], with type ids
   * 0 for the first part and 1 for the second, cut longest-first (as Hugging
   * Face tokenizers do) to `maxLength` in all.
   */
  encodePair(a: string, b: string, maxLength: number): { ids: number[]; typeIds: number[] } {
    if (!Number.isInteger(maxLength) || maxLength < 3) throw new Error("pair token limit must be >= 3");
    const room = maxLength - 3;
    const first = this.pieces(a, room);
    const second = this.pieces(b, room);
    while (first.length + second.length > room) {
      if (first.length > second.length) first.pop();
      else second.pop();
    }
    const ids = [this.clsId, ...first, this.sepId, ...second, this.sepId];
    const typeIds = ids.map((_, i) => (i < first.length + 2 ? 0 : 1));
    return { ids, typeIds };
  }

  /** Token ids with [CLS] and [SEP], truncated to `maxLength` in all. */
  encode(text: string, maxLength: number): number[] {
    if (!Number.isInteger(maxLength) || maxLength < 2) throw new Error("token limit must be >= 2");
    return [this.clsId, ...this.pieces(text, maxLength - 2), this.sepId];
  }
}
