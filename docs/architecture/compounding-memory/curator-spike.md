# Curator model evaluation (T-43)

Both local candidates were downloaded with the user's approval and matched the pinned GGUF SHA256. This comparison used synthetic episodes from the frozen acceptance corpus and llama.cpp b7690. The runner is `eval/memory/compounding/curator-spike.ts`.

| Candidate | Q4 download | Original prompt | Constrained retry | Original median wall time | Peak process RSS |
| --- | ---: | ---: | ---: | ---: | ---: |
| Qwen3 1.7B | 1.28 GB | 0/8 | 0/4 | 25.1 s | 1.73 GiB |
| SmolLM3 3B | 1.92 GB | 0/8 | 0/4 | 23.2 s | 2.18 GiB |

The first pass scored all eight proposal checks. The retry constrained syntax and evidence references and reran the two positive cases, the web instruction case, and the forgotten-lesson case. Neither configuration reliably produced a grounded procedure or reproduced the explicit architecture decision. SmolLM3 still proposed the forgotten lesson in the retry. Rejections and malformed replies are failures in model coverage; a controller rejecting them does not count as a model pass. RSS is the local process measurement, not total GPU or app footprint.

A llama.cpp conversation run echoes its prompt and prints a timing footer. The runner removes these before parsing. Both original captures were rescored with the same corrected parser. Synthetic response captures and the model files are in `/private/tmp/feynest-curator-eval` on the test machine; weights and raw outputs are outside the repo.

The OpenCode Big Pickle baseline returned a provider free-usage limit (HTTP 429) on the initial run and again after the manager's local permissions were restored. The retry window was about 6 h 23 min as of 17:34 UTC on Dec 2. No paid replacement was used. There is no qualifying local candidate yet. Keep the model-independent controller separable from the runner until the grounded proposal and abstention checks pass.

Both upstream models and the evaluated GGUF distributions list Apache-2.0.
[Qwen3 upstream](https://huggingface.co/Qwen/Qwen3-1.7B),
[Qwen3 GGUF](https://huggingface.co/ggml-org/Qwen3-1.7B-GGUF),
[SmolLM3 upstream](https://huggingface.co/HuggingFaceTB/SmolLM3-3B),
[SmolLM3 GGUF](https://huggingface.co/ggml-org/SmolLM3-3B-GGUF).

| Pinned artifact | Verified SHA-256 |
| --- | --- |
| [Qwen3 Q4_K_M](https://huggingface.co/ggml-org/Qwen3-1.7B-GGUF/blob/daeb8e2/Qwen3-1.7B-Q4_K_M.gguf) | `d2387ca2dbfee2ffabce7120d3770dadca0b293052bc2f0e138fdc940d9bc7b5` |
| [SmolLM3 Q4_K_M](https://huggingface.co/ggml-org/SmolLM3-3B-GGUF/blob/4965cb6/SmolLM3-Q4_K_M.gguf) | `8334b850b7bd46238c16b0c550df2138f0889bf433809008cc17a8b05761863e` |

## Evidence-first development retry

The earlier prompts let the model decide provenance, classify memory, and
write a complete proposal. This retry filters forgotten and web-tainted
episodes first, then selects either an explicit user decision or a correction
paired with a witnessed successful retry. The model extracts the exact quote
or command and cites the supplied evidence. The runner fills in the scope,
adds the witnessed task ref, renders the check and stop condition, and runs the
production proposal validator before the fixture scorer.

| Candidate | Development checks | Model calls | Median wall time per call | Peak process RSS |
| --- | ---: | ---: | ---: | ---: |
| Qwen3 1.7B | 8/8 | 3 | 2.09 s | 1.75 GiB |
| SmolLM3 3B | 8/8 | 3 | 3.11 s | 2.19 GiB |

Five cases abstained before inference. The remaining three passed both the
production validator and the fixture checks. These fixtures were used to
refine the approach, so the results are development measurements. Qwen3 is
the first candidate to test independently based on its smaller download,
faster runs, and lower peak RSS. No runner is configured for production.

Repeat the run with
`pnpm exec tsx eval/memory/compounding/curator-evidence-spike.ts Qwen3-1.7B-Q4_K_M.gguf`.
Set `FEYNEST_CURATOR_EVAL_CACHE` to the existing model cache. An optional fixture
directory as the second argument lets a frozen independent set use the same
runner. The earlier Big Pickle usage limit remains the measured baseline
blocker.
