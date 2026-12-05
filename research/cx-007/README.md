# CX-007 — Adaptive operation-local reuse

Status: standalone research only; published in an isolated research draft. CX-002–005 are already handed off to the maintainer. Builds and tests here use Node 22.16.0 / TypeScript 5.8.3, not the native Pyright workspace. This phase investigates a choice between atom-only memoization and selected gate-identity memoization. It does not implement a universal dispatcher between union indexing, overload solving and protocol worklists.

## Motivation and boundary

CX-006 found that compiling structural Boolean DAGs is prohibitively expensive per call in the tested model, while lazy identity caching can help if an existing producer shares expensive subexpressions. Always-on gate memoization loses on cloned expressions and cheap short-circuit failures. CX-003's earlier adaptive scan/index research independently found that choosing an index only after observed failed comparisons can avoid some up-front cost, and that fallback implementation overhead matters. This suggests using cheap workload signals *after* a correctness gate rather than predicting arbitrary type-evaluator behavior.

The input is an ordered batch of finite acyclic stable expression objects (AND/OR, constants, atom IDs) from `circuit.ts`, copied from CX-006. Atoms denote directed context-qualified pure predicates, with stable values and a total reader throughout one batch. ID range and graph validity are preconditions; unlike the prior compiler these evaluators are not validation boundaries for untrusted data. Options are trusted internal nonnegative settings (default below). All memoization is local to one evaluation; no cross-edit reuse. No atom or graph is constructed from actual Pyright types. No production policy activation.

The actual union paths audited in CX-006 contain exact matching, constraint updates, variance, subtype subsumption and diagnostic retries. A batch of native assignType calls is not necessarily a pure Boolean batch. Do not infer safe reuse from object identity, absent external constraints, or repeated calls in a trace. Prove effect independence, context, completion, recursion and cancellation behavior first. Protocol cycles require the distinct fixed-point model of CX-005, and overload context inference is outside this model.

## Algorithm V1: bounded pilot and targeted caching

`adaptive.ts` uses the baseline atom memo for the entire batch. If there are fewer than 256 roots, just traverse. Otherwise evaluate the first 16 roots normally with a shallow observer at actually reached immediate child gates (not all descendants). Count at most 128 gate observations. For each observed child object, record its first Boolean value, occurrence count, and sum of visited descendant counts on subsequent occurrences. Select it if seen at least 3 times with at least 128 redundant descendant visits. This measures work actually done, not future savings. Do not count a child that short-circuiting never reaches. The rest of the batch either takes the baseline recursive visitor (no further map lookups for gates), or a shallow selected-child lookup that returns the previously observed stable value. Unselected subtrees use the baseline unchanged. No eager compile; no broad gate cache; no re-evaluation of selected expressions. Atom-only cache is retained across the pilot and tail.

Important complexity: pilot observation overhead is bounded by 128 recorded reached gate occurrences, not by total CPU/time (normal evaluation still happens). Extra Map entries O(128), and selected entries no greater than observed. Worst-case traversal is still as large as baseline, with additional bookkeeping. Descendant count is not a calibrated CPU cost; atom results are already memoized in this experiment. Sampling can miss many opportunities. Thresholds are hand-picked research values, not production parameters.

## V2: periodic reconsideration

`adaptive-epochs.ts` splits the batch into epochs of 256 roots. Run a fresh pilot and select gates at the start of an epoch, with the same gates and thresholds as V1. Forget the selected gate cache at the end of the epoch (atom memo remains). If a declined epoch has fewer than 8 visits per root on average, skip the next pilot; monitor visits already counted and re-arm after an expensive epoch. A successful selection re-arms the next epoch. A final epoch smaller than twice the pilot size skips probing. This gives bounded adaptation to phase shifts but redoes some work even when selection would have remained profitable. Total observation bound 128 * ceil(roots/256); gate results remain operation-local. This is not a competitive-ratio guarantee. Epoch boundaries can alias the workload, and a cheap-to-expensive transition can incur one epoch of delay.

## Correctness argument and checks

Given the stated finite pure model, each reached gate's result is a deterministic function of stable atom values and immutable children. Baseline pilot and tail follow original order; replacing a later visit with that same result preserves short circuit decisions. Every atom in the skipped evaluation path was already evaluated by the pilot (and cached in baseline atom memo); no fresh atom read is skipped or reordered compared to atom memo reference. Induct over roots and their reached paths. This is not a claim of equivalent visit traces or native assignability; cancellation/diagnostic/constraint/cache effects cannot be modeled as pure reads. No reordering is used. Tests compare exact ordered root outputs and exact order of actual atom reader calls (not gate visit sequence) against `evaluateTree(..., true)`.

`test.ts`: 3,000 seeded random pools of acyclic expression objects with 8 assignments each; tests deliberately lower thresholds to exercise activation, plus 6 explicit default controls (wide shared, cheap false, empty, small, cloned, later sharing). 24,006 workloads, two candidates checked each = 48,012 comparisons; zero mismatches. V1 selected gates on 18,825 workloads (mostly forced small thresholds), not a natural incidence estimate. Explicit default checks require wide activation, decline cheap failure, and periodic recovery when sharing begins late. Native tests not run. The tests do not cover invalid graph inputs because those are excluded by contract.

## Measurements

Baseline: dense atom memo, ordinary recursive visitor. Also compare CX-006 lazy WeakMap gate caching. Inputs constructed outside timed region; fresh memo, output and stats allocation included on every evaluation. Atom reader intentionally cheap. Same atom array size across strategies within each workload; synthetic IDs and dense cache are not a Pyright representation. Counters included in all timings. Three warm-up batches, nine rotated-order timed batches, median per evaluation, repetitions by size (100/40/12 for widths 32/256/1024; holdout 12/4 at 1024/4096). Two fresh Node processes per benchmark. Not independent machine replication, no native timings, no same-binary noise calibration or memory/CPU profiling. Raw individual samples included. Differences near 1x are not evidence of improvements: code layout, array traversal and JIT differences confound them. The strong baseline already memoizes atoms, so savings are traversal visits, not necessarily native type comparisons.

First V1 screen (`benchmark.json`, `benchmark-rerun.json`), width 1024: shared all-true 0.34636 ms atom memo vs .03984 adaptive, 8.69x / 7.77x; mixed 3.13x / 3.00x. Unique 0.95x / 0.89x; early failure 0.86x / 0.96x. V1 declined late or deep sharing entirely. V2 and V1 were then timed together in `benchmark-epochs*.json`.

Width 1024, first process median ms, plus epoch speedup in both processes:

| Workload | Atom memo | Always lazy | V1 | V2 | V2 ratio first / second | V2 hits |
|---|---:|---:|---:|---:|---:|---:|
| shared | 0.36980 | 0.08768 | 0.03677 | 0.05414 | 6.83x / 7.56x | 960 |
| cloned | 0.38829 | 0.47938 | 0.33478 | 0.36254 | 1.07x / 1.07x | 0 |
| unique | 0.47570 | 0.51967 | 0.40679 | 0.44172 | 1.08x / 1.08x | 0 |
| early | 0.02828 | 0.06027 | 0.02851 | 0.02905 | 0.97x / 1.09x | 0 |
| lateShare | 0.37398 | 0.07913 | 0.34361 | 0.12974 | 2.88x / 3.02x | 720 |
| pilotOnly | 0.39102 | 0.47024 | 0.33737 | 0.35681 | 1.10x / 1.07x | 0 |
| deepShare | 0.39871 | 0.13989 | 0.35100 | 0.39405 | 1.01x / 1.09x | 0 |
| mixed | 0.38400 | 0.18041 | 0.12269 | 0.12393 | 3.10x / 2.99x | 720 |

Holdout workloads selected to challenge the heuristic (no threshold retuning), first process ms and both epoch ratios:

| Width | Workload | Atom memo | Always lazy | V1 | V2 | V2 ratio first / second | V2 hits |
|---:|---|---:|---:|---:|---:|---:|---:|
| 1024 | missEveryPilot | 0.34202 | 0.10825 | 0.32051 | 0.32808 | 1.04x / 0.83x | 0 |
| 1024 | cheapThenShared | 0.18723 | 0.04295 | 0.19768 | 0.13087 | 1.43x / 1.54x | 240 |
| 1024 | manySharedGroups | 0.35368 | 0.10592 | 0.33960 | 0.34636 | 1.02x / 1.05x | 0 |
| 1024 | singleAtomRoots | 0.01916 | 0.01639 | 0.01736 | 0.01525 | 1.26x / 1.16x | 0 |
| 1024 | shortShared | 0.05572 | 0.08511 | 0.05606 | 0.05597 | 1.00x / 1.03x | 0 |
| 1024 | repeatedFalse | 0.38651 | 0.06698 | 0.04254 | 0.04415 | 8.75x / 8.92x | 960 |
| 4096 | missEveryPilot | 1.47247 | 0.57583 | 1.40272 | 1.46379 | 1.01x / 1.05x | 0 |
| 4096 | cheapThenShared | 0.81323 | 0.24827 | 0.70702 | 0.21923 | 3.71x / 3.64x | 1680 |
| 4096 | manySharedGroups | 1.45338 | 0.47019 | 1.36731 | 1.36676 | 1.06x / 1.09x | 0 |
| 4096 | singleAtomRoots | 0.10108 | 0.08350 | 0.09301 | 0.08510 | 1.19x / 1.24x | 0 |
| 4096 | shortShared | 0.24233 | 0.44513 | 0.21729 | 0.22565 | 1.07x / 0.97x | 0 |
| 4096 | repeatedFalse | 1.38981 | 0.34327 | 0.07100 | 0.15627 | 8.89x / 8.81x | 3840 |

Workload definitions: shared = all roots share the same 32-child prefix object; cloned = identical structure but different prefix identities; unique = distinct atoms per prefix; early = first atom false; lateShare = first 16 cloned then shared; pilotOnly = first 16 shared then cloned; deepShare = shared prefix under unique wrapper gate; mixed = every fourth cloned; missEveryPilot = first 16 of each epoch cloned, others shared; cheapThenShared = first half single atom roots then shared; manySharedGroups = 64 distinct repeated prefix objects; singleAtomRoots = no gates; shortShared = only 2 descendants; repeatedFalse = last child false, expensive false value reused.

Interpretation: epoch policy recovers late sharing and cheap-to-expensive phases, but costs more than one pilot for steady sharing. Misses adversarial alignment, many dispersed groups, and nested sharing. It can regress ~17% on a holdout in one process. Short shared/early failure should generally decline; differences close to 1x may be noise. Always-on lazy identity caching is a useful control and beats both policies on hidden sharing. There is no universal best policy. No general structural equivalence identification, no indexing or worklist selection implemented by this prototype. No claim of optimality or native speedup.

## Proposed next step — evidence before native planner

1. On real Pyright source, collect operation-specific counters with existing observer/trace facilities: number of eligible comparison roots, residual widths, actual repeat identities and depths, effects/constraint and flag context, existing cache hits, early exit frequency, and work after caches. Trace equality of identities alone is not a semantic certificate. No eager queries to fill missing state. Clean CPU profiles separate from observed runs.
2. Establish each eligibility proof independently. A selector must only choose between already-correct interchangeable implementations for the same operation. Never use a heuristic to choose semantic behavior, change recursion limits, or skip effectful work. Keep existing diagnostics authoritative in shadow mode. Do not switch between assignability, overload coverage and protocol solving as if they were interchangeable.
3. Prefer direct measured counters specific to each candidate: CX-002 retained width and skipped-name scans, CX-003 failed equality and bucket selectivity, CX-004 effective independent axes and state growth, CX-005 shared closed obligations and existing cache hits, CX-006 reusable gate identity and lifetime. Require material incidence before adding any planner overhead. Calibrate with representative training workloads and frozen holdout controls, including short-circuit failures and tiny operations.
4. Native evaluation protocol: compare real baseline, flag-off candidate, flag-on candidate, always-on simple alternative, and same-binary controls in paired randomized runs, with exact diagnostics/reveals, conformance, mypy_primer, CPU/wall/heap and incremental replay. Account for instrumentation and plan building costs, cache lifetime/invalidation and concurrency. Require a positive total measured effect, not a ratio on selected hot cases alone. Retain negative results; stop if simpler static heuristics perform adequately.
5. Consider a separate native research branch only with maintainer authorization. Current handoff is standalone, and the existing PRs remain untouched.

## Reproduce

```sh
tsc --strict --target ES2020 --module commonjs --outDir dist *.ts
node dist/test.js


node dist/bench-holdout.js > benchmark-holdout.json
node dist/bench-holdout.js > benchmark-holdout-rerun.json
```

When running with the repository's TypeScript 6, add `--ignoreConfig` after `tsc`; TypeScript 5.8 does not need this flag.

This branch includes the adaptive policies, correctness suite and adversarial holdout benchmark. Earlier benchmark harnesses and raw timing JSON remain in the original archive. AI-assisted research; no native evaluator activation.
