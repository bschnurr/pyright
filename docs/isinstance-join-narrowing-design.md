# Design: preserve `isinstance` narrowing across a branch join

**Status:** Opt-in prototype. Default Pyright behavior is unchanged.

## Problem and scope

Pyright can narrow a value to a synthetic subclass of two classes, but it can
lose the negative class test needed to select that intersection after control
flow rejoins. This experiment asks whether Pyright can recover that fact from
the existing control-flow graph without adding intersection or negation types
to its type representation.

```python
from typing import reveal_type

class Remote: ...

class S3(Remote):
    bucket: str

class Cached:
    path: str

def show_offline(asset: object) -> None:
    if isinstance(asset, Remote) and not isinstance(asset, Cached):
        raise ValueError("Not available offline")

    reveal_type(asset)
    if isinstance(asset, S3):
        reveal_type(asset)
        print(asset.bucket, asset.path)
```

Under ordinary, stable nominal instance checks, falling through the first
guard means either `asset` is not a `Remote`, or it is both `Remote` and
`Cached`. Because `S3` derives from `Remote`, only the second path can enter
the final block. There, both `bucket` and `path` should be available. The
[typing specification](https://typing.python.org/en/latest/spec/narrowing.html)
leaves this degree of `isinstance` narrowing unspecified; it is a precision
improvement, not a conformance fix.

## How Pyright works today

1. **Binding builds the graph.** In [`binder.ts`](../packages/pyright-internal/src/analyzer/binder.ts),
   `visitIf` and `_bindConditional` create the condition edges. `and` short-circuits:
   one fall-through path records a false `Remote` check; the other records
   a true `Remote` check followed by a true `Cached` check. The `raise` path
   does not reach the join. An `if` without an `else` can also add synthetic
   `TrueNeverCondition` and `FalseNeverCondition` gates for reachability.
2. **Flow analysis computes a type for the reference.** In
   [`codeFlowEngine.ts`](../packages/pyright-internal/src/analyzer/codeFlowEngine.ts),
   `getTypeFromCodeFlow` walks backward from the read, applying guard callbacks
   to antecedent types. `getTypeFromBranchFlowNode` evaluates the incoming
   arms and caches their combined type. The false `Remote` check leaves
   `object`: removing the set of `Remote` instances from `object` cannot be
   expressed as an ordinary type here. The other arm narrows to a synthetic
   subclass. The combined type **retains both arms** as
   `object | <subclass of Remote and Cached>`, but it no longer says which
   test was false on the `object` arm.
3. **The later guard narrows the merged type.**
   [`typeGuards.ts`](../packages/pyright-internal/src/analyzer/typeGuards.ts)
   recognizes the built-in call and creates the narrowing callback.
   [`typeGuardNarrowing.ts`](../packages/pyright-internal/src/analyzer/typeEvaluator/typeGuardNarrowing.ts)
   first tries `narrowTypeForInstanceOrSubclass` without synthesizing intersections.
   That pass narrows `object` to `S3`. Because the pass returned a non-`Never`
   result, it does not retry with intersections enabled. The checker sees
   `S3` and reports `reportAttributeAccessIssue` for `asset.path`.

The lost information is the association between **one incoming arm** and
its negative test, not the synthetic intersection itself. Saving an exclusion
on the entire merged value would be wrong: the other arm can contain `Remote`
instances.

## Prototype design

The prototype requires `"enableExperimentalFeatures": true`. It changes only
how a qualifying positive guard selects its input. It does not change binding,
the cached type of the join, ordinary union combination, or member lookup.

| Component | Change |
| --- | --- |
| `typeGuards.ts` | A qualifying built-in `isinstance` callback carries optional `nominalInstanceClass` metadata. It describes the filter class, not a fact about the value. The callback still performs the same narrowing when invoked. |
| `codeFlowEngine.ts` | When a positive guard receives a complete union, `getTypeFromNominalInstanceJoin` looks for an immediately preceding two-arm branch join. It can discard one arm whose direct negative test contradicts the positive guard. |
| Existing narrowing | The original callback narrows the remaining arm. For the example, the first pass now finds no match, so the existing second pass synthesizes the intersection with `S3`. |

### Recognizing and using the exclusion

1. Use the existing guard matcher to resolve the actual built-in `isinstance`
   and match the test to the same name being narrowed. Only direct positional
   name arguments qualify. Require one resolved class filter that does not
   stand for an unknown subclass, has built-in `type` as its effective
   metaclass, and is neither a protocol nor a `TypedDict`. Incomplete and
   forwarded conditions provide no metadata.
2. Look through the positive condition's own call node to the preceding
   two-arm join. The binder can put an outer join with two synthetic never
   gates around the inner join. Accept that wrapper only when both gates
   already pass through for the name being narrowed and share the same inner
   two-arm join. Do not walk across intervening assignments, other calls,
   loop joins, or context-manager edges.
3. Check direct false-condition arms with the same guard matcher. If the
   excluded class occurs in the positive filter's declared method resolution
   order (MRO), the two tests contradict each other under the nominal model.
   Evaluate the other arm with the existing flow evaluator. Use its result
   only if it has a type and is complete; otherwise use the original union.

For the example, the `Remote` exclusion eliminates the `object` arm.
Pyright narrows the other arm to
`<subclass of <subclass of Remote and Cached> and S3>`. This is the existing
synthetic-class representation, not a new spelling for `S3 & Cached`.
The reveal **before** the `S3` test still shows the original union.

### Cache and cost

The proof is local to the consuming positive condition. The join retains
its ordinary cache entry, so a different read does not inherit the exclusion.
The prototype uses the existing recursion guard and completeness checks; it
does not add a cache key or carry a new type through assignment or inference.
The extra graph inspection is bounded to the join, one wrapper level, and
two arms. A qualifying attempt can still perform additional guard matching,
MRO inspection, and evaluation of the surviving arm. No clean performance
benchmark has been run.

## Evidence and limits

On baseline `b08f05596` (Pyright 1.1.415), the final guard reveals `S3` and
`.path` is rejected. With the prototype enabled, it reveals the synthetic
intersection and both member accesses pass. The
[regression sample](../packages/pyright-internal/src/tests/samples/isinstanceJoin1.py)
checks that reassignment, an unrelated later filter, a custom metaclass, and
a varying `type[Remote]` filter still reject `.path`.

- `pnpm --dir packages/pyright-internal run build` passed.
- `pnpm --dir packages/pyright-internal exec jest typeEvaluator1.test typeEvaluator2.test --runInBand --forceExit`
  passed all 343 tests, including the flag-on and flag-off cases.
- Scoped evaluation traces of the baseline and working prototype agreed with
  their respective uninstrumented runs on diagnostics. The traces establish
  the observed behavior for this sample, not general cache or timing
  equivalence.

**Not ready for default enablement.** Even when the filter classes use
ordinary `type`, CPython can consult the tested object's `__class__` property.
A runtime probe showed that a proxy can return `object` during the `Remote`
check and `S3` during the next check, entering the final block without `path`.
Checking only the filter metaclasses does not establish that the receiver
has stable nominal membership. The experiment also does not generalize to
arbitrary join shapes, nested paths, or exclusions carried through assignments.

## Alternatives and next decision

- **Keep the bounded graph approach.** If the supported cases justify it,
  establish and document a policy for when nominal membership can be assumed.
  Then test equivalent branch forms, invalidation and rebinding boundaries,
  and measure analysis cost before broadening coverage. Merely applying the
  later guard to each arm's already-computed type is insufficient: the
  negative arm's type is still `object`.
- **Carry per-arm facts in flow results.** This could preserve exclusions
  through more graph shapes without treating them as public types. It would
  require explicit rules for joins, invalidation, cache identity, and limiting
  the number of alternatives. It would not by itself solve the runtime
  membership issue.
- **Introduce general intersection and negation types.** This would support
  broader composition but require changes to normalization, assignability,
  type equivalence, member lookup, and display. The example alone does not
  justify that scope, and public annotation syntax is outside this design.
