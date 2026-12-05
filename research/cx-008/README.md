# CX-008 — Compact compatibility matrices

Research handoff, 2026-12-04. Standalone TypeScript experiment; no changes to the existing Pyright draft PRs. Baseline source audit: `bschnurr/pyright` commit `0806db94aedd3f1218d0138115bad263d3e8c578`, `typeCompatibility.ts` blob `6f3ef41fe8c493378da8169c4cfe0d2da0a7ddc2`, lines 810–1005. Native build, extraction, correctness and corpus incidence unverified.

## Question

Given a finite, immutable operation-local relation R(source, destination), can we amortize repeated subset coverage queries by packing known and true compatibility bits? For source set S and destination set D, the model returns `every(s in S, some(d in D, R(s,d)))`. It does not return a witness, constraints, type, ordering effects, or a diagnostic. This is related to CX-004's candidate bitsets and CX-006's pure Boolean reuse but is not a general Pyright assignability algorithm.

## Implemented strategies

- Scalar: evaluate reached cells independently with short circuiting.
- Byte: lazily allocate one byte per destination for each reached source row, states unknown/false/true. Fetch the row once per source query; retain short circuiting.
- Byte + identity: additionally cache the existential answer for each (source ID, immutable destination array identity).
- Byte + canonical: same answer cache with a collision-free comma-joined sorted integer-set encoding, built once per destination array identity. It can recognize equal-content copies.
- Lazy packed: two Uint32Array bitplanes per touched row, known and true. Encode each distinct destination identity into nonempty word masks. First intersect selected masks with known true bits; if no known witness exists, enumerate only selected unknown bits and stop at first newly discovered true. No evaluation of previously known false cells. The oracle can be called in a different order than scalar; purity is essential.
- Eager packed: evaluate every cell up front, store one truth bit per cell, intersect masks with rows and short circuit. Especially unsuitable for expensive unknown cells and early rejection.

An exact-identity query-answer cache is a stronger control than comparing against naive scalar or cell memoization alone. A canonical cache is stronger again for cloned sets. A full-query result cache could additionally beat row memoization for exactly repeated complete queries; not implemented. Sparse hash cell caching, content-interned bitsets, compressed roaring bitmaps and actual Pyright caches are additional comparison targets. No hardware SIMD is used; JavaScript bitwise operations use 32-bit words.

## Correctness and costs

Invariant: known[s][d] implies the stored truth bit equals R(s,d); a true bit implies known. A selected known witness is sufficient, a fully examined selected set with no witness is false. Every evaluated unknown cell becomes known and is never evaluated again inside this solve. Source queries may contain repeated IDs, destinations must be sorted unique and in range. Empty S is true; empty D with nonempty S is false. The sign bit is handled with unsigned shifts and Math.clz32. No reuse across solve calls. A 16,777,216-cell size cap bounds dense table payload, not total query size, object overhead or work; a production adapter needs cancellation and stricter allocation/time budgets. The model declines malformed inputs rather than asserting incompatibility. Each mode assumes immutable inputs and a pure, total stable oracle; no recursion, mutations, partial information or negative dependency semantics.

For m destinations, one reached row uses m bytes (byte), 8*ceil(m/32) bytes (lazy packed), or 4*ceil(m/32) bytes (eager packed per row, all n rows allocated). Mask construction costs O(k) for k selected columns, excluding validation. Packed intersection costs up to the number of nonempty selected words; unresolved cells still require oracle evaluation. Lazy known/true uses two bits per cell at aligned widths, not one. Dense eager construction costs n*m oracle calls; lazy total is at most n*m calls but can still have substantial repeated mask scans. Maps, array headers, validation sets, strings, result caches and allocation/GC are NOT included in payload byte counters. No peak heap measurement.

## Validation

Node 22.16.0, TypeScript 5.8.3, strict ES2020 CommonJS build. 689 exhaustive relation tables (n,m each 0..3, all source/destination subsets), 1,000 seeded randomized tables with up to 129 destination columns and repeated source IDs, eight explicit word boundary/witness cases, 36 invalid/budget controls. 57,501 expected query results, 345,006 strategy-answer comparisons, zero mismatches. Cached modes also assert no cell evaluated twice. This checks model equivalence only. `test-results.json` is raw output.

## Benchmark

Two fresh Node processes; four warmups per strategy per workload; nine randomized-order samples, median per batch. Includes input validation, mask construction, allocations, oracle calls and instrumentation; excludes workload generation. Results are from one machine; no confidence intervals, hardware counters, isolated clean timings, or independent machine replication. Counter increments may alter timing. Same pure relation is used for all strategies. Costly cases use a synthetic deterministic integer mixer, not real type evaluation. No claims about native Pyright speed or incidence. All cases check answer parity.

First process, median milliseconds:

| Workload | Scalar | Byte | Byte + identity | Byte + canonical | Lazy packed | Eager packed | Lazy vs fastest scalar/byte control (run 1 / 2) |
|---|---:|---:|---:|---:|---:|---:|---:|
| wide-late-1 | 0.3355 | 0.1908 | 0.1965 | 0.2166 | 0.1545 | 0.1318 | 1.23x / 1.18x |
| wide-late-8 | 1.9667 | 0.9568 | 0.3485 | 0.3465 | 0.3290 | 0.2623 | 1.05x / 0.95x |
| wide-late-64 | 15.4065 | 5.8815 | 0.3547 | 0.3853 | 0.5743 | 0.5080 | 0.62x / 0.62x |
| wide-early-64 | 0.0583 | 0.0794 | 0.0535 | 0.0633 | 0.0792 | 0.2890 | 0.68x / 0.64x |
| wide-reject-64 | 0.2338 | 0.0914 | 0.0117 | 0.0238 | 0.0224 | 0.2243 | 0.53x / 0.55x |
| narrow-late-64 | 0.4835 | 0.2767 | 0.1791 | 0.1824 | 0.2165 | 0.1797 | 0.83x / 0.80x |
| wide-different-witness-64 | 8.8538 | 3.3574 | 0.2258 | 0.2406 | 0.3469 | 0.4206 | 0.65x / 0.66x |
| sparse-distinct-masks | 0.0911 | 0.1834 | 0.3105 | 0.3430 | 0.3174 | 0.3640 | 0.29x / 0.31x |
| dense-distinct-masks | 10.8663 | 4.2784 | 4.6362 | 5.2084 | 1.1438 | 0.8600 | 3.74x / 4.21x |
| dense-8-shared-masks | 29.7285 | 10.1627 | 0.9637 | 1.0385 | 0.9245 | 0.8306 | 1.04x / 1.02x |
| costly-1 | 0.2851 | 0.3323 | 0.3615 | 0.3483 | 0.3066 | 2.0613 | 0.93x / 0.98x |
| costly-64 | 20.4198 | 1.3342 | 0.3877 | 0.3994 | 0.4586 | 2.2028 | 0.85x / 0.93x |
| wide-cloned-masks | 15.4523 | 6.1242 | 6.5176 | 1.2187 | 0.9775 | 0.7936 | 1.25x / 1.14x |
| wide-sparse-domain | 0.0881 | 0.1937 | 0.2989 | 0.3127 | 0.2795 | 2.0726 | 0.32x / 0.32x |
| wide-alternating-rejections | 3.7350 | 1.5652 | 1.6609 | 0.5992 | 0.4672 | 0.4858 | 1.28x / 1.25x |

Default wide cases have 64 source rows and 512 columns. `wide-late-64` repeats one full destination array 64 times; matching column is last. Dense distinct masks have 64 genuinely different ~75%-dense sets; sparse distinct masks have eight columns each. `dense-8-shared-masks` reuses eight destination arrays 128 times; cloned masks have identical content but new identities. Wide sparse domain has 4096 columns, only four selected per query. Early/reject and narrow workloads are negative controls. Full fixtures are in bench.ts.

### Interpretations

- Wide repeated late witness: 2,097,152 scalar oracle calls, 32,768 in each cached mode. Byte cell memo still visits 2,097,152 cells; lazy packed visits 66,560 words and 32,768 unknown cells, but byte+identity visits only 32,768 cells plus 4,032 cached row answers. The latter beats packed. Payload bytes 32,768 byte vs 8,192 lazy packed vs 4,096 eager (not total allocation).
- Genuinely distinct dense masks: lazy packed 3.74–4.21x faster than the best scalar/byte control; eager packed is even faster in this particular cheap, nearly dense-evaluation workload. Oracle calls were 1,482,560 scalar, 30,912 byte and 30,656 lazy packed. Most gains against byte memo are avoiding repeated candidate visits, not avoiding expensive oracle calls.
- Cloned masks: identity cache is ineffective; content canonicalization reduces the advantage of lazy packing to 1.14–1.25x. Do not claim identity-cache misses require a matrix.
- Sparse queries: scalar wins by ~3x vs lazy packed. Large sparse domain makes eager evaluation especially wasteful (262,144 oracle calls vs 8,191 scalar calls). Repeated rejection with identical sets also favors the simpler row-answer cache. Expensive single query: eager evaluates all cells and loses, while lazy and ordinary scanning are close. Choose based on actual useful incidence and reuse, not total possible cells.

## Native source audit and design boundaries

`assignToUnionType` first handles invariance (including subtype subsumption); then its non-specialized destination path loops over subtypes and calls assignType with diag, constraints, flags and recursionCount, stopping at the first success. The specialized path evaluates candidates for constraint scoring and chooses/copies winning constraints, with optional-None and literal fast paths. It also retries constrained source type variables and creates diagnostics. `assignFromUnionType` separately does equality elimination, primary matches, constraints, overlap rules, and retries/subsumption. A cached truth bit must not stand in for any of these effects. Even `requiresSpecialization(destType) === false` and absent caller constraints/diag are not sufficient to prove purity. Reordering known positives ahead of unknowns can hide evaluation, cache population, diagnostics, errors and recursion behavior. No native replacement attempted.

Most plausible initial use: a read-only, already materialized eligibility relation for candidate filtering over stable dense IDs, with an independently proved necessary condition (false means impossible, unknown falls back to native check). A true filter bit means candidate, not assignability. A sound negative filter can intersect several masks wordwise but must preserve original survivor order when verifying. Do not eagerly call `assignType` to fill a matrix. An alternate future use is complete pure closed-relation rows from a proven operation-local adapter, if repeated distinct masks are actually observed. CX-003 exact-match indexing already addresses a separate problem; do not duplicate that effort. CX-004 symbolic overload coverage already uses candidate bitsets, so compare against it rather than proposing a second overlapping representation.

### Next steps (native census before implementation)

1. Instrument existing union/overload candidate loops with operation-local directed pair identity, context/flags/depth class, rows/columns, repeated candidate-set identity/content, candidate density, known-positive and known-negative visits, early exit and existing cache outcomes. Identity and counts are evidence of opportunity, not proof of equal semantic state. Use a bounded observer, no extra semantic probes. Measure how often repeated *different* dense subsets occur after existing fast paths.
2. Choose a proven cheap necessary-condition filter, establish ordered survivor parity and measure native cost. Compare scalar filter, existing index, exact set memo, sparse cell map and packed rows. Preserve effectful verifier calls and diagnostic behavior. Treat a changed order or missing/unknown state as fallback.
3. Run native corpus tests, typing conformance, mypy_primer, exact diagnostics/reveals, clean baseline/head timings and memory. Measure cold, warm, incremental, sparse/early exits and existing caches. Stop if real distinct-mask incidence is negligible or conversion dominates. Do not activate on production until proof and evidence exist. A generic global compatibility matrix is not recommended.

## Reproduce

```sh
tsc --strict --target es2020 --module commonjs --outDir dist matrix.ts test.ts bench.ts
node dist/test.js
node dist/bench.js > benchmark.json
node dist/bench.js > benchmark-rerun.json
```
When running with the repository's TypeScript 6, add `--ignoreConfig` after `tsc`; TypeScript 5.8 does not need this flag.
No pnpm dependencies for this standalone experiment. For actual Pyright, use its documented Node 24 and pinned pnpm setup in the previous PR handoff. Native test execution remains outstanding. Existing CX-002–005 drafts are unchanged.

AI-assisted research handoff. Raw benchmark JSON remains in the original archive; reproduce with the included harness.
