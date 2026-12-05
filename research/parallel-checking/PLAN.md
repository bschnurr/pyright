# CPU-bound parallel type checking — Phase 2 research plan

> AI-assisted research plan for the personal fork; not an upstream proposal or an approved implementation. Human review and ownership required. No native speedup claimed.

## Goal and scope

Reduce elapsed time spent in the check phase, particularly the long tail where one expensive file keeps a core busy while other workers are idle. Prefer eliminating computation and preserving cache locality over duplicating evaluator work. Coroutines can overlap I/O but do not make CPU-bound JavaScript parallel on one thread. Defer I/O pipelining and adaptive worker-count tuning until measurements demonstrate a material opportunity.

Baseline: `0806db94aedd3f1218d0138115bad263d3e8c578` (fork main identical to microsoft:main at branch creation). This branch is the research integration/plan branch, not a stack of earlier experimental patches. Keep each implementation independently reviewable, and update this plan with evidence before advancing a gate.

## Prior work

- CX-002–005: native candidates / solvers / censuses, PRs #28–31. Native validation remains a separate responsibility.
- CX-006–010: pure Boolean DAG, adaptive evaluation, packed compatibility matrices, structural interning, incremental semantic output versions, PRs #32–36.
- CX-011–016: shared summaries, initial dependency grouping, bounded stealing, adaptive library affinity, cost-aware replication, worker history, PRs #37–42.

Those experiments establish model opportunities and negative controls, not measured native gains. In particular, cheap grouping is a strong comparator for sophisticated schedulers; cross-worker summary sharing requires complete dependency and lifetime contracts. Do not merge the experimental solvers into this branch simply to combine benchmarks.

## Architecture evidence and external inspiration

The existing CLI parallel implementation uses child processes, initial directory-affinity queues, circular stealing and deterministic file diagnostic ordering. See [pyright.ts](https://github.com/bschnurr/pyright/blob/0806db94aedd3f1218d0138115bad263d3e8c578/packages/pyright-internal/src/pyright.ts#L594-L797). The language server's background-analysis worker is a distinct architecture; CLI experiments must not be presented as measured editor gains.

[program.ts](https://github.com/bschnurr/pyright/blob/0806db94aedd3f1218d0138115bad263d3e8c578/packages/pyright-internal/src/analyzer/program.ts#L2451-L2525) binds the file, handles chained dependencies and invokes SourceFile.check. [checker.ts](https://github.com/bschnurr/pyright/blob/0806db94aedd3f1218d0138115bad263d3e8c578/packages/pyright-internal/src/analyzer/checker.ts#L256-L315) walks statements, records scope/symbol usage and validates unused symbols/imports after traversal. Function bodies are walked in [visitFunction](https://github.com/bschnurr/pyright/blob/0806db94aedd3f1218d0138115bad263d3e8c578/packages/pyright-internal/src/analyzer/checker.ts#L690-L755), alongside return, TypeVar, TypeGuard, generator and signature validation. This is not an existing independent per-function task interface. The existing optional walk operation hook deserves investigation as a measurement seam, not an assumed safe parallelization seam.

Inspiration from the preceding comparison (verify exact upstream revisions before porting): TypeScript's multiple checker instances and deterministic file partitioning; rustc's query model and parallel body checking; Roslyn's centrally tracked fork/join work; ty's largest-file-first scheduling and Salsa incremental computation; Pyrefly's module-oriented binding/solving; mypy's dependency-aware workers; Pyre/Flow's experience with shared state and module interfaces. These are architecture references, not claims that Python has the same dependency or concurrency guarantees.

## Roadmap and status

| ID | Experiment | Initial scope | Status |
|---|---|---|---|
| CX-017 | Expensive-files-first scheduling | Native CLI dispatch order; keep worker lifecycle and stealing | Ready: baseline and census |
| CX-018 | Declaration/body separation | Read-only function-body timing, dependency/effect census; no split | Planned |
| CX-019 | Parallel function-body checking | Isolated evaluator replay or detached eligible inputs; exact file result assembly | Gated by CX-018 |
| CX-020 | Shared immutable query results | Detached, versioned, context-qualified pure results; bounded batches | Gated by eligibility and reuse census |
| CX-021 | Parallel query dependency scheduler | Single-flight, dependency jobs, cancellation/cycle handling, bounded work | Gated by CX-020 |
| CX-022 | Stable library semantic summaries | Versioned immutable summary candidates, edit/restart shadowing | Planned; depends on CX-010/020 contracts |

Adaptive worker count and asynchronous I/O are deferred experiments, not removed from the backlog. Do not reuse CX-017 for I/O after this revision.

## CX-017 — first native experiment

Question: can a cheap estimate of analysis cost reduce the final expensive-file tail without sacrificing directory locality and repeating costly library computation?

1. Establish a frozen baseline checkout with official package-manager pins. Measure existing serial and --threads 2/4/8 runs. Record total process-tree wall time, aggregate CPU, peak aggregate RSS, worker busy/idle time and final tail. Confirm actual check-phase share; inclusive checker time can include lazy binding/import lookup and I/O.
2. Add optional low-overhead worker/dispatch measurement: stable run ID, worker ID, file key, dispatch/start/finish, check duration, status, and (separately) safe existing file/dependency hints. Avoid exposing paths in public artifacts; sanitize traces. Do not change normal JSON output or existing diagnostic ordering. Use measurement-off runs for performance comparisons and quantify measurement overhead.
3. Compare unchanged directory queues + circular stealing with:
   - largest-file-first within each original affinity queue (size is a heuristic, not actual type complexity);
   - global estimated-cost ordering, and longest-processing-time assignment to queues, keeping the same stealing behavior;
   - dependency-signature grouping with expensive-file priority within groups (CX-012/013);
   - optional previous measured check time on repeated identical snapshots, never use oracle timings for cold results.
4. Prefer metadata already available at discovery. If obtaining size requires additional stat calls, include their complete cost; do not perform an eager parse or binder pass solely for a scheduling hint. Missing/unreliable hints retain baseline order. Use stable tie-breaks based on original order. Guard small batches and bound planning overhead; keep the candidate disabled by default until evidence justifies promotion.
5. Test empty inputs, fewer files than workers, duplicate identities, equal sizes, missing hints, single very expensive file, many cheap files, all large files in one directory, scattered expensive libraries, and skewed root costs. Verify exact-once dispatch, no lost work, deterministic output, same exit status and complete diagnostics. Compare actual existing dynamic stealing, not static queues alone. Single giant-file negative control should show the limitation of any whole-file scheduling.

Deliverables: baseline measurements, focused scheduler unit tests, native CLI parity fixtures, independent timing runs and a short recommendation to adopt, revise or reject. Avoid adding public flags until a compelling native result. A scheduling-only optimization must not alter type evaluation semantics.

## CX-018 — map the check-phase critical path

Begin with a measurement-only branch/commit using checker/evaluator instrumentation. Attribute exclusive and inclusive work separately; nested function/body timers otherwise double count. Capture time distributions by function body, class, module-level work and finalization; count lazy evaluator work triggered from each. Track actual cross-body reads, shared type-cache hits/misses, contextual inference, recursion, speculative evaluation and symbol-access/diagnostic effects. Distinguish observations from proof of read completeness. Compare instrumentation on/off and quantify overhead. Identify functions large enough to amortize worker dispatch and duplicated setup, and estimate critical path using conservative dependency edges.

Potential blockers: inferred returns (including generators), decorators/defaults/annotations, closures/nonlocal/global names, class fields inferred from methods, overloaded definitions, TypeVars and flow state, class construction and override validation, recursive functions, module execution ordering, unused-symbol diagnostics, cancellation and notebooks. A declared return annotation alone is not sufficient to prove a body independent. Do not hoist all declarations eagerly or suppress diagnostics just to obtain a partition.

Output: source map, anonymized census, eligibility/decline reasons, dependency/effect inventory, and an upper bound on obtainable speedup after serial setup/merge. If most work sits in one body or depends on shared lazy inference, reconsider task granularity.

## CX-019 — parallel function-body checking

Start with a restricted experimental path, not arbitrary shared evaluator calls. First prototype isolated evaluator instances replaying a fixed file snapshot and selected independent body groups, measuring duplicated setup and dependency evaluation. Compare against serial whole-file checking, full independent checkers, and file-level parallelism. If isolation overhead dominates, test detached immutable inputs only for a closed proved subset. Avoid nested worker oversubscription; use one global bounded worker budget.

Separate declaration/context preparation, body-local analysis and deterministic module finalization. Preserve symbol-access facts and diagnostics, including ranges/related information and suppression context. Reducers require explicit semantics; sorting or deduplicating diagnostics is not sufficient to prove equivalence. Do not run speculative work concurrently on one mutable evaluator. On unsupported conditions, mismatch, cancellation, stale revision or worker failure, decline and use baseline with no partially published diagnostics.

Measure one expensive file with independent bodies, one giant function, many tiny functions, class-heavy and inferred-return-heavy cases, with shared library reuse and memory controls. Require native parity across whole files and editor queries before activation. If extraction/IPC exceeds savings, reject rather than broaden eligibility.

## CX-020 — immutable query result sharing

Follow CX-006–010 and CX-011 evidence. Select only a measured repeated expensive query whose value is immutable and detached and whose full semantic context is captured. Define directed keys (operation, type/snapshot identity, relevant flags/options, recursion semantics, configuration/environment, dependency versions). No live Type, Symbol, Declaration, ParseNode, constraint tracker or evaluator closure transferred. Unknown, incomplete, provisional recursive and speculative results are not completed facts. Compare per-worker cache, repeated computation, batched lookup, local interning, and shared detached result. Count serialization, copying, contention, memory and avoided native work. Use shadow comparison and bound capacity. Begin with pure conservative filters rather than general assignType caching; preserve native candidate order and diagnostics.

## CX-021 — dependency-aware query execution

Only after a complete query contract exists. Model a bounded ready queue and single-flight keyed in-progress queries with no wait while holding a resource needed by the producer. Distinguish dependency suspension from CPU preemption. Prevent fixed-pool starvation, deadlocks and cycles; cancellation and worker failure must resolve all waiters. Model graph SCCs explicitly or decline to serial when recursive semantics are not proven. A cycle is not automatically false. Preserve ordered overload selection, constraints, diagnostics, recursion cutoffs and contextual inference; never treat asynchronous completion order as semantic order. Test adversarial wait graphs, crash/restart, cancellation, duplicate requests, budgets and deterministic outputs. Compare task batching and no-dispatch baseline; fine-grained async operations may be slower.

## CX-022 — stable library semantic summaries

Start with detached, narrow, immutable module/declaration summary fragments. Separate cost history from actual cache residency and conservative file semantic versions from proven output equivalence. Record positive and negative lookup dependencies, resolver and configuration changes, import aliases, stubs, package/environment identities, wildcard exports, conditional declarations, symlinks and notebook context. Existing native invalidation remains authoritative. Version and compare exact complete outputs; decline unknowns and never reuse stale objects or suppress reanalysis based on historical library affinity. Test edits, deletes, renames, dependency/package changes, cancellation and fresh evaluator rebuilds. Only then assess sharing across workers and sessions.

## Common validation gates and workflow

- **G0 Reproduce:** pinned baseline and candidate SHA, Node/pnpm versions, OS/CPU quota and RAM, environment, Python version, config, immutable corpus manifest. Record failures/unavailable tools; do not claim native measurements without native runs.
- **G1 Opportunity:** profiles/census identify meaningful native cost surviving existing caches; include cost of acquiring hints or snapshots. Explicitly measure scheduler overhead and duplication.
- **G2 Correctness:** standalone adversarial tests where applicable, focused native baseline/head comparison of full diagnostic objects (rule, severity, message, range, related data), exact revealed types, exit status, ordering and unchanged controls. Compare cold and warm; fresh rebuild at each editor revision. No weakening expected diagnostics.
- **G3 Performance:** clean paired/interleaved trials with multiple independent processes, report raw samples, median and spread, CPU, memory, p95/p99 if sample count supports it. Compare single-thread, existing multithread, best simpler policy; same worker count and total budget. Include expensive, tiny, library-heavy, broad, skewed, incremental and regression workloads. Example proposed promotion target: >=10% median gain in a representative target workload beyond run-to-run noise, no unexplained >5% regression elsewhere, and bounded aggregate memory/CPU tradeoff. Thresholds provisional, not results. No claims based solely on synthetic arithmetic or counters.
- **G4 Native review:** focused Jest, complete suite, conformance and mypy_primer where applicable, style/typecheck, human review and ownership. Feature off by default until all gates met; independent fallback and revert.
- **G5 Handoff:** separate experiment branch/draft only with user authorization; preserve baseline/results/negative findings in report. No upstream submission or merge without explicit approval.

Setup on a supported native environment: read AGENTS.md, .github/copilot-instructions.md, AI_POLICY.md, test policy and package-manager pins. Use the repository's pinned Node/pnpm (at baseline Node 24/pnpm 11.21.0); npm run installPinnedPackageManager if needed; pnpm install --frozen-lockfile; pnpm --dir packages/pyright-internal exec tsc --noEmit; pnpm run build:cli:dev; pnpm test; pnpm run check. CLI measurement should use the built CLI, --outputjson and explicit --threads counts, not --stats combined with --threads (see option compatibility checks). Store raw timings and sanitized parity summaries outside production output. Check native commands and fixture availability before reporting them as run.

## Branch organization and progress

- research/parallel-checking: plan and shared research scaffolding.
- proposed independent branches cx-017-expensive-files-first, cx-018-body-census, cx-019-parallel-bodies, cx-020-query-sharing, cx-021-query-scheduler, cx-022-library-summaries. Create only when starting the corresponding experiment; do not stack unvalidated changes.
- First milestone: CX-017 baseline/dispatch census, then gated ordering candidate. CX-018 census may proceed independently after baseline reproducibility.
- Current state: source boundary audit and research plan only. No native code modified, builds, benchmark runs or PR opened on this branch. Existing draft branches untouched.
