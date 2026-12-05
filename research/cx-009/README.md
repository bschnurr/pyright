# CX-009 — Operation-local structural type interning

**AI-assisted standalone research.** Not a native Pyright implementation. Experiment only in the personal fork, independent of CX-002–008. The aim is to test whether stable structural IDs are worth their construction cost, not to replace the type representation.

## Research question

When many comparisons involve a small pool of immutable, structurally repeated type objects, can a collision-free canonical ID replace repeated recursive equality? Compare against both direct equality and pair-identity memoization. Interning and pair memoization solve different reuse patterns: a canonical ID can serve many different partners; a cached pair result serves only that exact pair.

## Model and correctness

The model is a finite acyclic nominal shape with a nonnegative safe-integer declaration ID, an instance flag and an ordered list of child shapes. It omits all other type metadata. `exact` uses identity, then compares these fields recursively. `createInterner` visits children bottom-up; the full JSON encoding of `[declaration, instance, childIDs]` serves as the map key. The complete tuple is compared by the Map; no fixed-width hash is accepted as proof. A WeakMap maps already visited immutable objects to IDs. The table and identity cache are scoped to the operation; never compare IDs from different tables. By structural induction two valid shapes have equal IDs iff their recursive structural equality is true. Ordered arguments are retained, including multiplicity. The result is exact structural equality, not assignability.

The alternative `pairMemo` caches both true and false ordered pair results including nested comparisons. It is deliberately stronger than a plain root-pair memo. `compareBatch` does cheap root negatives and identity checks before interning and falls back to `exact` on decline. The interner checks pending cycles, invalid declaration IDs/instance flags, a depth-of-traversal limit of 64 and default 200,000 visit budget. Depth is a traversal limit, not a certificate of complete shape height when cached subtrees are reused. The visit count includes fallback equality visits, so decline can conservatively occur sooner than intended. The budget does not bound all memory, key size, baseline fallback work or wall time. Inputs must be immutable and finite acyclic; the fallback is not a general graph-cycle handler or untrusted-input validator. No mutations or cross-operation reuse are supported. The prototype intentionally does not build canonicalized native type objects.

Expected interning work is proportional to visited nodes/edges and key encoding length; repeated references reuse IDs. With k distinct input nodes/edges and p comparisons, ideal operation cost can approach O(k+p) rather than repeated tree traversals. This excludes string hashing/encoding, allocation and fallback, and is not a guarantee for arbitrary JS Map implementations or native Pyright. Exact pair memo can be cheaper when pairs repeat; full structural IDs can be much worse when inputs are fresh or early negatives dominate. No global memory bound asserted.

## Native source audit and semantic boundary

Baseline `0806db94aedd3f1218d0138115bad263d3e8c578`, `types.ts` blob `77fe90677a258c9b71e016532d8bb3ce23bd199b`, `isTypeSame` starts at line 3555; `ClassType.isSameGenericClass` starts at line 1564. See [source](https://github.com/bschnurr/pyright/blob/0806db94aedd3f1218d0138115bad263d3e8c578/packages/pyright-internal/src/analyzer/types.ts#L3555-L3695).

- Reference equality succeeds before all other tests. Category and compatibility-mask flags are normally checked before the recursion cutoff, but options change these rules. At recursionCount > 20 the function can accept otherwise different class details. The same two nominal classes with different declaration/name can be unequal at depth zero but equal under the default options beyond the cutoff. Thus a single exact structural ID comparison cannot replace depth-dependent equality. In particular unequal IDs are NOT automatically a negative certificate; a deep mismatch can be ignored by the native cutoff.
- Class comparisons include generic class identity/details (fullName, flags, source ID, bases and params, with special cases and their own recursion), conditions, tuples versus ordinary type args, missing args as Unknown, literal semantics, unpacked/partial TypedDict flags, optionally exact string flow and explicit type arguments, narrowed TypedDict entries and type form. Function equality has optional call behavior and owner checks. Other type categories and alias handling need independent review.
- Types and shared metadata can change during evaluation. Specialization, speculation, contextual evaluation, caches and invalidation constrain any lifetime. A numeric type object identity is not proof of structural equivalence; an operation-local snapshot must have a defined stable boundary. Assignability is directed and contextual; equality alone cannot be used as a cache for arbitrary assignType.

A possible native v1 is NOT a broad replacement: select only a proven immutable closed nongeneric or explicit-argument class fragment, with necessary fields validated, known recursion budget and fixed options. Prefer shared class identity as a conservative partition where proof is straightforward; do not discard equal native types with distinct shared objects. An exact ID match might serve as a positive certificate for a proved closed fragment; unequal IDs must use native comparison unless negative equivalence is independently proven at the same options and depth. Decline on Unknown, omitted args, recursive aliases, unsupported metadata, cycle, mutability or budget. Do not expose or persist IDs outside their snapshot.

## Tests

Strict TS 5.8.3 ES2020 CommonJS compilation and Node 22.16.0 execution. 576 exhaustive ordered comparisons among 24 small shapes; 2,000 seeded generated tree cases with five pairs each, including clones, distinct trees, swapped order, identity and budget fallback; one deep fallback pair. Both optimizations compared against full recursive equality: 21,154 comparisons, zero mismatches. Three direct decline controls (cycle, invalid declaration, depth). Tests only establish the closed model, not actual Pyright equality. The deep test uses exact model semantics, not native cutoff semantics.

## Timing results

Four warmup batches per strategy per workload, nine shuffled-order samples, median per batch, 4,096 comparisons per workload. Inputs created outside timing; each strategy constructs its operation-local cache and outputs within timing. Stats increments included. Two processes on one machine, no independent machine replication/peak heap/clean CPU profiles or noise intervals. Both processes verify exact answers. Depth d means a unary nominal chain with d wrappers plus a leaf. Cross-product uses 64 left and 64 right objects; samePair repeats one exact pair; cloned uses fresh left/right chains per query; lateNegative uses a different leaf and common wrapper labels; earlyNegative mismatches at root. Model-only timings, milliseconds (process 1 / process 2):

| Depth | Shape | Recursive | Pair memo | Intern |
|---:|---|---:|---:|---:|
| 2 | Cross product | .2278 / .1806 | .8509 / .8716 | .3348 / .3181 |
| 16 | Same pair | .9445 / .8750 | .0900 / .0901 | .1919 / .2028 |
| 16 | Cross product | 1.3558 / 1.2024 | 6.1149 / 6.1528 | .9545 / .8684 |
| 16 | Late negative | 1.1314 / 1.0110 | 5.7643 / 5.6552 | .8851 / .8934 |
| 16 | Fresh clones | 7.0367 / 7.0312 | 18.0088 / 18.2891 | 62.0937 / 58.9968 |
| 32 | Same pair | 1.9594 / 2.2828 | .0978 / .1061 | .2147 / .2021 |
| 32 | Cross product | 3.0186 / 3.3805 | 13.4322 / 13.5337 | 1.8621 / 1.8515 |
| 32 | Late negative | 3.4885 / 3.0449 | 14.0070 / 12.8628 | 1.9206 / 1.7638 |
| 32 | Fresh clones | 29.7905 / 25.8876 | 86.0174 / 74.9266 | 145.6507 / 133.7978 |
| 32 | Early negative | .0566 / .0583 | .3262 / .2678 | .0381 / .0366 |

Cross-product at depth 16: 1.39–1.42x over direct equality, 6.4–7.1x over the expensive nested pair memo control. Depth 32: 1.62–1.83x vs direct, but depth 32 is beyond ordinary Pyright equality's cutoff and cannot justify a native performance estimate. Same-pair depth 16 memo is ~2.1–2.3x faster than interning. Fresh clones depth 16 interning is 8.4–8.8x slower than direct; at depth 32 it declines 1,066 comparisons due to budget and is ~4.9–5.2x slower. Early negative interning does no key creation; the cheap precheck differs from the recursive reference's counter cost, so do not infer a real speedup from that control. These are not clean native wall-time results. Raw JSON and test output are retained in the local research archive.

## Recommended next research

1. Census existing `isTypeSame` calls using actual evaluator operations and separate clean CPU profiling: reference-equal hits, recursion depth/options, repeated ordered pairs, distinct partner degree per object, early root-negative rates, eligibility, stable shared metadata, key size and construction cost. Determine how much survives existing cache/identity fast paths and CX-003 coarse indexing. Use real corpus, not just generated deep types.
2. Test a bounded lazy policy only for expensive, many-partner, repeated identities. Compare ordinary equality, root-only pair memo, nested pair memo, coarse key filter, exact ID and adaptive choices. Include cloned objects, shallow/early failures, recursive cutoff, differing options and changing evaluator state. Do not eagerly intern all inputs or ignore cutoff.
3. Establish native eligibility and prove the certificate separately. Shadow against native results (same direction/options/depth), record both positive and negative mismatches, keep baseline authoritative. Test conditioned types, aliases, generics, explicit/implicit Unknown, literals and TypedDict as fallbacks, and stress invalidation/cancellation/speculation. No global interning or change to Type ownership until evidence supports it.
4. Only activate after native correctness, exact diagnostics/reveals/exit status, conformance, mypy_primer and representative-library results; clean paired baseline/head and flag-off measurements with memory and editor replay. Archive if incidence/benefit is small. This phase does not modify native Pyright or claim a measured speedup.

## Reproduce

From this directory (no dependencies besides TypeScript and Node):

```sh
tsc --strict --target es2020 --module commonjs --outDir dist intern.ts test.ts bench.ts
node dist/test.js
node dist/bench.js > benchmark.json
node dist/bench.js > benchmark-rerun.json
```

When running with the repository's TypeScript 6, add `--ignoreConfig` after `tsc`; TypeScript 5.8 does not need this flag.

In the repository workspace, use documented Node 24 / pinned pnpm 11.21.0 and `pnpm exec tsc` from root with these same source paths. Keep separate worktrees. Native build/Jest unrun. Existing CX-002–005 drafts remain untouched.
