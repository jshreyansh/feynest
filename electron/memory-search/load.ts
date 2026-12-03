/**
 * Loads the memory engine's meaning model from its resources folder
 * (scripts/fetch-memory-engine.mjs lays it out):
 *
 *   <dir>/model/model_quantized.onnx, <dir>/model/tokenizer.json
 *   <dir>/reranker/model_quantized.onnx, <dir>/reranker/tokenizer.json
 *   <dir>/runtime/darwin-<arch>/node_modules/onnxruntime-node
 *
 * Failing to load is a state, not a crash: the caller gets the reason and
 * runs keyword-only, reporting coverage as degraded.
 */
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { createHash } from "node:crypto";
import { Embedder, type OrtLike } from "./embedder.ts";
import { Reranker } from "./reranker.ts";
import { WordPieceTokenizer, wordPieceConfigFromTokenizerJson } from "./tokenizer.ts";

export interface LoadedModel {
  embedder: Embedder;
  /** Names the vectors: model/tokenizer hashes, token limit and tokenizer version. */
  modelId: string;
  loadMs: number;
}

export interface ModelFiles {
  model: string;
  tokenizer: string;
}

export function bundledModelFiles(dir: string): ModelFiles {
  return { model: path.join(dir, "model", "model_quantized.onnx"), tokenizer: path.join(dir, "model", "tokenizer.json") };
}

export function bundledRerankerFiles(dir: string): ModelFiles {
  return { model: path.join(dir, "reranker", "model_quantized.onnx"), tokenizer: path.join(dir, "reranker", "tokenizer.json") };
}

export function bundledRuntimeDir(dir: string, platform = process.platform, arch = process.arch): string {
  return path.join(dir, "runtime", `${platform}-${arch}`, "node_modules", "onnxruntime-node");
}

const MAX_TOKENS = 256;

function requireRuntime(runtimeDir: string): OrtLike {
  if (!fs.existsSync(runtimeDir)) throw new Error(`the ONNX runtime for ${process.platform}-${process.arch} isn't in this build`);
  // A native module outside the bundle: required by absolute path, on purpose.
  const requireFrom = createRequire(path.join(runtimeDir, "package.json"));
  return requireFrom(runtimeDir) as OrtLike;
}

function readFiles(files: ModelFiles): { model: Buffer; tokenizer: WordPieceTokenizer } {
  for (const file of [files.model, files.tokenizer]) {
    if (!fs.existsSync(file)) throw new Error(`${path.basename(file)} isn't in this build`);
  }
  const tokenizer = new WordPieceTokenizer(wordPieceConfigFromTokenizerJson(JSON.parse(fs.readFileSync(files.tokenizer, "utf8"))));
  return { model: fs.readFileSync(files.model), tokenizer };
}

function sessionOptions(threads: number | undefined) {
  return { executionProviders: ["cpu"], intraOpNumThreads: threads ?? 2, interOpNumThreads: 1, graphOptimizationLevel: "all" };
}

export async function loadModel(options: { runtimeDir: string; files: ModelFiles; threads?: number }): Promise<LoadedModel> {
  const started = performance.now();
  const ort = requireRuntime(options.runtimeDir);
  const { model, tokenizer } = readFiles(options.files);
  const embedder = await Embedder.create({ ort, model, tokenizer, maxTokens: MAX_TOKENS, sessionOptions: sessionOptions(options.threads) });
  const tokenizerId = createHash("sha256").update(fs.readFileSync(options.files.tokenizer)).digest("hex").slice(0, 16);
  const modelId = `${createHash("sha256").update(model).digest("hex").slice(0, 16)}:${tokenizerId}:${MAX_TOKENS}:bert-v1`;
  return { embedder, modelId, loadMs: performance.now() - started };
}

export async function loadReranker(options: { runtimeDir: string; files: ModelFiles; threads?: number }): Promise<{ reranker: Reranker; loadMs: number }> {
  const started = performance.now();
  const ort = requireRuntime(options.runtimeDir);
  const { model, tokenizer } = readFiles(options.files);
  const reranker = await Reranker.create({ ort, model, tokenizer, maxTokens: MAX_TOKENS, sessionOptions: sessionOptions(options.threads) });
  return { reranker, loadMs: performance.now() - started };
}
