# CX-006 — Pure Boolean expression sharing

**Status:** standalone research, not native Pyright implementation. Published as an isolated fork research draft; not connected to the evaluator. Tested with Node v22.16.0 and TypeScript 5.8.3 in the local runner, no external dependencies. Earlier experiments remain in their existing draft PRs.

## Question and native source boundary

Can common subexpression elimination reduce the cost of repeated pure compatibility obligations? The simplest abstract union relation is `AND(s in source, OR(d in dest, R(d,s)))`, with each R a directed stable predicate. That is not the semantics of arbitrary Pyright assignType. Source audit at `bschnurr/pyright` baseline `0806db94aedd3f1218d0138115bad263d3e8c578`, `packages/pyright-internal/src/analyzer/typeEvaluator/typeCompatibility.ts`, blob `6f3ef41fe8c493378da8169c4cfe0d2da0a7ddc2`, lines 540–830: whole-union equality, special Any+TypeVar inference, exact-match elimination, TypedDict equivalents, primary pairing, constraint updates, variance, partial-overlap flags, subsumption, diagnostic retries. `assignToUnionType` has its own invariant path. None may be replaced with the simple formula without a separate proof. [Source](https://github.com/bschnurr/pyright/blob/0806db94aedd3f1218d0138115bad263d3e8c578/packages/pyright-internal/src/analyzer/typeEvaluator/typeCompatibility.ts#L540-L830).

The relation atom must denote a stable *directed, context-qualified* Boolean, not an unqualified type pair. Exclude constraint mutations, diagnostic output, speculative/cache effects, contextual inference, incomplete results, recursion approximations and cancellation-sensitive evaluation unless proven equivalent. Even a call with undefined constraints and diag can have internal state effects. No cross-edit cache or direct native atom adapter is supplied.

## Model and algorithm

`circuit.ts` defines immutable-by-contract acyclic AND/OR trees, constants and integer atom IDs. `compile` creates a local ordered DAG with structural interning (operator plus ordered child IDs), removes duplicate children, folds constants, and collapses singleton gates. A WeakMap reuses identical input objects. It checks invalid IDs, cycles and a 128-depth / 200,000-occurrence default budget, returning undefined on decline. It validates even an absorbed branch. The budget bounds visits, not exact bytes or CPU time. Input graphs must be stable and conform to the TypeScript shape; this is not an untrusted-input parser. `evaluate` creates a fresh memo per evaluation with lazy short-circuit evaluation. No cache of atom values is retained between evaluations. Plans are not runtime-frozen. The contract requires immutable plans and a total, deterministic, side-effect-free atom reader for the duration of an evaluation. Constant absorption can skip previously evaluated atoms, so preservation of evaluation trace, exceptions or effects is not promised.

Correctness: structural induction over finite acyclic expressions. Identity constants can be removed, absorbing constants determine gate value, duplicate Boolean terms do not alter truth, and identical ordered child lists define the same expression. Per-evaluation memoization reuses only equal deterministic results. This is a restricted Boolean equivalence, not a proof of native assignability equivalence or circuit minimization. It does not contradict the earlier conditional circuit lower-bound discussion: costs of constructing/reading relations and encoding input matter, and structured repeated expressions are not worst-case instances. Cycles are rejected here; CX-005's greatest-fixed-point algorithm is a separate problem.

Comparators: `evaluateTree` with no memo and with dense per-evaluation atom-only memo; `evaluateLazy` with atom memo plus gate identity WeakMap, no eager compilation. Identity cache can only share already shared object references; distinct but structurally equal objects do not hit it. No comparator is actual Pyright.

## Correctness evidence

`test.ts`: 2,592 ordered small expression cases, all four truth assignments; 3,000 seeded random cases with eight assignments each. Total 5,592 cases, 34,368 assignment vectors; check all root outputs of DAG, atom-only and lazy identity evaluator against ordinary recursive tree. Check no extra atom reads for compiled DAG relative to atom memo. Four rejection controls (cycle, invalid absorbed atom, budget, depth), one empty graph control. Zero mismatches. This is model testing, not native regression coverage. It does not exercise real Pyright types.

## Benchmark methodology

`bench.ts`: synthetic batches of 16, 256, 1024 roots; each shared case has 32 common atom checks and a unique per-root atom, with structurally identical but separately allocated prefix objects. Unique cases have 32 distinct atoms per root. Early-fail cases have one false atom per root before a large unused subtree. Extra duplicate-gate case. Input construction outside timed region. Count visits, actual atom reads and cache hits; atom lookup is deliberately cheap. Include new memo allocation per evaluation, output array and counters. Warm DAG is precompiled once; cold DAG includes compile + evaluation. No actual type operations. Three warmup batches; nine rotated-order timed batches, 100/10/3 evaluations per batch by size, median per evaluation. Two fresh Node processes (`benchmark.json`, `benchmark-rerun.json`). No independent machine replication, CPU/heap profiling or same-binary statistical noise estimate. Timing ratios are descriptive. Raw samples retained.

At 1024 roots, first / second process, milliseconds:

| Workload | Atom memo | Warm DAG | Cold DAG | Compile only |
|---|---:|---:|---:|---:|
| Shared | .40785 / .36021 | .04091 / .03999 | 15.13353 / 12.40489 | 16.51576 / 12.27999 |
| Unique | .57050 / .52433 | .51855 / .51723 | 17.63207 / 17.07707 | 17.28093 / 16.18187 |
| Early fail | .02498 / .02541 | .06920 / .07289 | 22.15200 / 18.82090 | 22.53403 / 21.68709 |

Shared case: 35,840 tree visits vs 3,104 DAG visits (11.55x reduction), atom-only and DAG both read 1,056 atoms (no reduction vs strong atom cache). Uncached tree reads 33,792 atoms. Warm DAG 9.97x / 9.01x faster than atom memo; cold DAG 37.1x / 34.4x slower. Approximate break-even compile/(atom memo - warm DAG) requires 46 / 39 evaluations of the same plan under these conditions, assuming no invalidation and stable structure. Compile and cold measurements are independently timed, so their medians need not add exactly. Early failure has only 1 actual atom read in both memoized approaches; eager compile explores unreachable branches. Warm DAG regresses ~2.8x, cold much worse. This rules out eager compilation as a default per-call technique on these workloads.

`lazy-bench.ts`: independent benchmark of shared-reference vs cloned-prefix input with either all true or early failure, three warmup batches, nine rotated timed batches, repetitions 300/50/20. Two processes. For 1024 roots sharing the exact prefix object and all true, first-run atom-only .34998 ms, lazy identity .07479 ms, warm DAG .03400 ms. Lazy identity visits same 3,104 nodes as DAG without compile. For separately allocated prefixes lazy identity .44785 ms vs atom-only .34828 ms (regression; same visit counts). For shared identity but early failure lazy .07368 vs atom-only .02853 ms, also regression despite fewer visits. See `lazy-benchmark*.json` for both complete screens. Neither always wins.

## Proposed next research (do not activate native optimization yet)

1. Identify real repeat *relations* and repeat *whole subexpressions* separately. Native pair identity repeats are only candidate signals, not purity certificates. Use existing trace tools in isolated captures and clean CPU profiles. Compare after existing caches. Count number of roots, breadth/depth, unique predicate IDs, repeat gate structures, early exits, state/flag/depth changes and plan lifetime. No assumption that calls form pure Boolean AND/OR dependencies.
2. Try cheap operation-local reuse of an already-computed pure result before considering a circuit. If a producer already constructs a stable shared representation, measure lazy identity reuse; avoid rebuilding structural hashes from all candidate expressions. Test single-root, cheap, failing, and unshared controls. No eager exploration of candidates that baseline would never evaluate.
3. Require a well-defined closed fragment and proof of effect independence; no native results from uncertain graph extraction. If the baseline has constraint or cache effects, retain it. Separate observer builds from clean performance measurements; shadow results must not change decisions or mutate evaluator state. Account for invalidation/cancellation/recursion approximation. Measure extraction + solve + allocation + invalidation, compare against the real baseline and a simple memoization control.
4. Only revisit plan compilation if native traces show high repeated structure with a safe reuse lifetime and material measured cost. Current data disfavors it as a default. Avoid combining unrelated CX-002/003/004/005 work. Prefer narrow, reversible experiments and preserve negative results.

## Run

From this directory:

```sh
tsc --strict --target ES2020 --module commonjs --outDir dist circuit.ts test.ts bench.ts lazy-bench.ts
node dist/test.js
node dist/bench.js
node dist/lazy-bench.js
```

With the repository's TypeScript 6 (`pnpm exec tsc` from the repo root), add `--ignoreConfig`; otherwise tsc reports TS5112 because the repository root `tsconfig.json` is present. Do not commit `dist`.

No native checkout/build attempted in this phase. No CI or native speedup claims. Existing CX-002–005 drafts are unchanged.

Raw timing JSON remains in the original research archive; reproduce with the commands above. This is AI-assisted research, not an upstream contribution.
