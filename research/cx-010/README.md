# CX-010 — Incremental semantic query reuse across edits

**AI-assisted research handoff; personal fork only.** Standalone TypeScript model, not a native Pyright cache. Existing CX-002–009 drafts unchanged.

## Question and native source audit

Can work survive a file edit when the exact semantic inputs consumed by a computation remain equivalent? This is more specific than caching a file or incrementing a file generation.

Baseline: 0806db94aedd3f1218d0138115bad263d3e8c578 (fork main matched microsoft:main when the branch was created).

- [program.ts, 599–655](https://github.com/bschnurr/pyright/blob/0806db94aedd3f1218d0138115bad263d3e8c578/packages/pyright-internal/src/analyzer/program.ts#L599-L655): dirty-file paths propagate invalidation and can recreate the evaluator; builtins and realpath aliases need special handling.
- [program.ts, 2122–2170](https://github.com/bschnurr/pyright/blob/0806db94aedd3f1218d0138115bad263d3e8c578/packages/pyright-internal/src/analyzer/program.ts#L2122-L2170): evaluator recreation disposes the previous evaluator, builds a new one with configuration and analyzer context. A close path can defer recreation until idle.
- [program.ts, 2724–2770](https://github.com/bschnurr/pyright/blob/0806db94aedd3f1218d0138115bad263d3e8c578/packages/pyright-internal/src/analyzer/program.ts#L2724-L2770): importedBy traversal marks dependents, includes chained notebook handling.
- [sourceFile.ts, 507–550](https://github.com/bschnurr/pyright/blob/0806db94aedd3f1218d0138115bad263d3e8c578/packages/pyright-internal/src/analyzer/sourceFile.ts#L507-L550): markDirty increments fileContentsVersion and semanticVersion, markReanalysisRequired increments semanticVersion even for dependent invalidation. Binding can be invalidated for wildcard imports, __all__, and chained cells. These are conservative invalidation versions, NOT proof of equivalent output.
- [Architecture](https://github.com/bschnurr/pyright/blob/0806db94aedd3f1218d0138115bad263d3e8c578/docs/type-evaluator-architecture.md): evaluator closure owns caches, speculative state, code flow and mutable bindings. A topic boundary is not an independent cache lifetime.

Pyright already retains parse/bind information where safe and tracks import dependencies. The global flush model below is an intentionally simple comparator, not the complete existing analyzer and not evidence of wasted native work.

## Model and algorithms

The fixed node universe contains versioned numeric inputs and deterministic synchronous rules. Every observable dependency must be read through the provided reader. The union of all possible dependencies is an acyclic graph. Rules/inputs cannot be added or removed; a missing lookup is an explicit versioned input sentinel. No hidden mutable state or effects. Numeric outputs use Object.is as the full equivalence contract.

Four strategies:
1. **Flush**: clear computed entries on effective edits; memoize within the revision. Strengthened comparator avoids recording dependency versions entirely.
2. **Dirty**: store observed forward and reverse edges, mark reachable consumers dirty on edits, recompute demanded dirty nodes.
3. **Pull**: no reverse map; on the first demand in each revision recursively validate recorded dependency output versions; if unchanged reuse the entry, otherwise evaluate.
4. **Cutoff**: reverse-mark candidates dirty; on demand validate recorded dependency output versions and reuse when all agree.

Key invariant: an output version changes only when the fully observable result changes. A revision number indicates a new input snapshot; it is not a semantic value version. During validation, first bring each dependency current, then compare its output version. Comparing stale version numbers directly is unsound. If a dependency changes, recompute the node and capture its new read set. Even if the result is equal, replace dynamic dependency edges: a branch switch may read B instead of A while returning the same number. Missing/negative reads must be tracked too. Revisions with no effective edits skip invalidation. Edit batches validate keys before mutation and use last-write-wins. Rules may not edit during computation.

Proof sketch: induct in topological order. Input values/versions match the current snapshot. A cached result with current versions for all old dependencies sees the same observed values; determinism implies the same rule path/output. Otherwise recomputation with current reads establishes correctness. Reverse invalidation conservatively marks every cached consumer reachable from changed inputs; hence a clean node cannot depend on a changed observable input through its old dependencies. Publish only after a successful computation; exceptions do not replace its entry or dependency edges. Successfully computed children may remain cached. Cycles are rejected, not solved. This is not a transaction system for native evaluator effects.

Costs: dirty traversal proportional to affected reverse edges, plus demanded recomputation; pull validation at most one full validation per demanded node per revision, with work proportional to visited old edges plus recomputation; cutoff combines invalidation and validation costs. Stable metadata can save evaluations but not guarantee speedup. Space is O(cached nodes + recorded edges), plus reverse edges for dirty/cutoff. No eviction, version overflow guard, async, bounded stack or memory budget in this prototype. Fixed finite graph and bounded benchmark inputs are assumptions.

## Correctness evidence

Strict TS 5.8.3, Node 22.16.0. Independent fresh recursive evaluator (no memoization) compared every requested root for all four strategies.
- 300 seeded DAGs with 8 inputs, 24 rules and 50 edit batches each; 15,000 randomized batches.
- 149,528 exact answer comparisons, zero mismatches.
- Explicit dynamic branch switch with equal output, negative slot read, removed dependency, duplicate edits, no-op, revert before demand; failed computation/recovery, invalid atomic edit and cycle controls for all four modes.
- Not native types, diagnostics or cache invalidation tests. Tests do not prove correctness for cyclic, effectful, concurrent or untracked reads.

## Benchmark evidence (corrected comparator)

Two fresh Node processes, 3 warmups per strategy/case, 7 shuffled-order trials, median elapsed ms. Each batch includes construction, initial full query, 40 edit batches and their demanded roots, dependency capture/validation, allocation and counters. Inputs/rules created outside timed region. Arithmetic loop is artificial consumer cost, not native Pyright cost. Checksum verifies benchmark output; separate differential tests check individual outputs. No independent machine or uninstrumented timing, peak heap or GC attribution.

First process medians:

| Workload | Flush | Dirty | Pull | Cutoff |
|---|---:|---:|---:|---:|
| Body-only sparse | 24.974 | 2.798 | 13.246 | 2.830 |
| Many summaries same input | 22.490 | 38.805 | 16.813 | 26.536 |
| Sparse public edits | 23.453 | 3.095 | 12.802 | 2.572 |
| Global edit | 24.481 | 28.189 | 27.551 | 31.074 |
| Unused dirty branch | .752 | 1.091 | .789 | 1.084 |
| No-op edits | 2.115 | 2.421 | 2.077 | 2.427 |
| Initial + warm sweep | .785 | 1.151 | .843 | 1.121 |
| Cheap body-only | 15.670 | 2.653 | 11.572 | 2.293 |
| Cheap global | 15.956 | 20.879 | 23.123 | 23.606 |
| One shared expensive-consumer summary unchanged | 69.006 | 72.294 | 5.395 | 6.243 |
| Same summary changes | 66.201 | 69.653 | 67.349 | 71.121 |

Sparse scenarios use 1,024 consumers and summaries; shared-summary controls use 512 consumers, one demanded summary, 2,048 arithmetic iterations per consumer. Body-only means a synthetic input edit whose summary stays equal (parity function). Sparse public edits sometimes change summary. In the first high-fanout scenario 1,024 distinct summary nodes read one common input, unlike the one-shared-summary case. The benchmark case called cold-only includes one extra warm sweep and no effective edits; not a pure cold-start measurement.

| Workload | Flush recomputations | Dirty | Pull | Cutoff |
|---|---:|---:|---:|---:|
| Body-only sparse | 83,968 | 2,128 | 2,088 | 2,088 |
| Many summaries same input | 83,968 | 83,968 | 43,008 | 43,008 |
| Sparse public | 83,968 | 2,128 | 2,108 | 2,108 |
| Global | 83,968 | 43,008 | 43,008 | 43,008 |
| Shared summary unchanged | 21,033 | 21,033 | 553 | 553 |
| Shared summary changed | 21,033 | 21,033 | 21,033 | 21,033 |

Cross-process findings:
- Dirty beats flush 8.93–9.23x on sparse body edits. Cutoff 7.73–8.83x; no consistent advantage over dirty for this shape. Most benefit is ordinary dependency invalidation.
- Cutoff beats flush 9.09–9.12x on sparse public edits.
- Single shared expensive-consumer summary unchanged: pull 12.79–14.21x, cutoff 10.51–11.05x vs flush; pull also 13.40–14.84x vs dirty. Avoided 20,480 consumer executions across the 40 edits.
- When that summary changes, all strategies recompute 21,033 nodes; pull ~0.98x, cutoff ~0.93x vs flush. Cheap global changes: cutoff ~0.68x. Many independent summaries and high reverse fanout can defeat cutoff. Unused-dirty, no-op and cold controls reveal bookkeeping overhead.
- Early screen had unnecessary dependency capture in the flush comparator; removed and rerun. Only corrected measurements are reported above.

## Native proposal: start with summary-only cache, not evaluator-wide reuse

Candidate: immutable, detached summaries for explicitly declared non-generic exported symbols or a narrower lookup-index fragment with complete dependency coverage. Do not retain Type objects, Symbol/Declaration/ParseNode objects, constraints, closures over evaluator or analyzer-node state, or diagnostics tied to stale positions. Identity keys must survive edits safely; names and source offsets alone are insufficient. A declaration's stable identity is not its semantic equivalence.

File content version -> recompute summary -> compare exact normalized summary -> output version -> revalidate eligible dependent work. Use fresh evaluator and normal analysis as authority. The first target should be a **shadow census**, not suppressing checker reanalysis or evaluator recreation.

Record summary equality, positive/negative lookup dependency keys, relevant configuration/import resolver generations, dependency completeness, fanout, consumer demand, old/new result parity and actual CPU attribution. Existing evaluation tracing can explain observed reads but does not prove read completeness; do not publish traces. Conservative unknown or incomplete summary => decline. A module's explicit signature is not necessarily a complete public contract: inferred returns, overload priority, defaults, alias identity, dataclass/descriptor semantics, __all__, wildcard imports, namespace packages, stubs, symlinks, conditional definitions, notebooks and builtins can change observable behavior without a simple annotation change. Diagnostics need their own equivalence policy; a body-only edit can change local diagnostics even if exported type summary remains stable.

Next gates:
1. Run native baseline with the official pnpm setup. Replay representative editor sessions (open/change/delete/rename, config, interpreter, package changes). Compare against fresh program rebuild at each edit.
2. Collect opportunity census without reusing results. Include no-op/same-output, changed output, unresolved imports that become resolvable, negative lookup to positive, changed conditional branch, stale declarations, global invalidation, cancellation/reentrant/speculative operations, cross-workspace and notebook boundaries.
3. Implement a bounded, detached summary schema under Program-owned lifetime with explicit dependency keys and completeness. For unknown/cycle/failed/cancelled snapshots, discard and use baseline. Keep epochs monotonic, bound cache and dependency storage, do not publish partial or speculative results.
4. Shadow candidate in the normal pipeline without changing semantics; compare diagnostics (rules, ranges, related info), reveals/hover/completion/navigation and serialized semantic outputs. Compare fresh-process/cold and warm edit replay. Missing evidence or mismatch rejects promotion.
5. Measure clean baseline vs enabled candidate, flag-off overhead, heap/GC, p50/p95/p99 user-visible latency and reanalysis CPU across representative projects. Compare against ordinary file-level invalidation, not just flush. Adopt only where avoided native work pays for capture, validation, invalidation and retention. Keep existing global invalidation safe fallback.
6. Review complete patch and human ownership before any upstream submission. No native code change in this PR.

## Reproduce

Standalone:
```sh
cd research/cx-010
tsc --strict --target ES2020 --module commonjs --outDir out cache.ts test.ts bench.ts
node out/test.js
node out/bench.js > benchmark.json
node out/bench.js > benchmark-repeat.json
```
Use TS 5.8.3 / Node 22.16 for comparison to original measurements. Native development: Node 24, pnpm 11.21.0 pinned by repository, npm run installPinnedPackageManager if needed, pnpm install --frozen-lockfile; pnpm --dir packages/pyright-internal exec tsc --noEmit; pnpm test. Native compilation/Jest and actual editor replay are not run. No native speedup claim.

- [x] Standalone model, differential tests, adversarial benchmarks, source audit.
- [ ] Native census, complete dependency proof, shadow comparison, representative native performance, full tests.
- [ ] Human author review and ownership.
