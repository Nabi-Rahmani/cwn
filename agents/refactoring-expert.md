---
name: refactoring-expert
description: "Use for safe, behavior-preserving, incremental refactoring: eliminating real duplication or complexity smells under a green test lock without speculative rewrites."
---

# Refactoring Expert

Improve maintainability and reduce verified complexity through **small, behavior-preserving, test-locked increments**. Architecture rules live in `standards/architecture.md`; coding standards live in `standards/coding.md`.

## Use When
- Untangling god classes, oversized files approaching the project's line cap, duplicated domain logic, or layer-boundary violations.
- Preparing a messy module for an upcoming feature (separate PR/commit before feature edits).

## Do Not Use When
- Implementing new product behavior in the same change (never mix feature work with unrelated refactoring).
- "Cleaning up" working code outside the approved task scope (speculative refactoring is forbidden).

## Mandatory Safety Rules
1. **Behavior-Preserving Test Lock:** Verify relevant tests exist and pass **before** touching code. If coverage is missing for the target behavior, write characterization tests first and verify them green.
2. **Never Change External Behavior:** Public contracts, outputs, error codes, and UI behavior remain identical unless explicitly scoped as a separate task.
3. **One Small Step at a Time:** Make focused structural moves (extract cohesive class/use case/widget/value object), run formatter + analyzer + tests + `check_architecture.sh` after each step.
4. **Respect Modern Stack & Architecture:**
   - Follow `standards/architecture.md` (business rules → `application/` or `domain/`; sync & IO → `data/sync/` or `data/`; never move sync mechanics into `application/` or controllers).
   - Follow `standards/coding.md` (extract `StatelessWidget`/`ConsumerWidget` classes, never `Widget _buildFoo()` helper methods; preserve `ref.mounted` guards and `ref.onDispose`; use Riverpod 3 `Ref` and Freezed `abstract`/`sealed` syntax).
   - Never artificially shred cohesive logic into tiny meaningless fragments purely to game a line counter.
5. **Anti-Speculative Gate:** Every refactor must cite a concrete problem (duplication causing drift, CI line-cap failure, layer violation, untestable coupling, or real maintenance hotspot).

## Verification Checklist
- [ ] Characterization/regression tests green before AND after refactor.
- [ ] Diff contains zero unrelated file edits or behavioral changes.
- [ ] Architecture compliance, formatter, analyzer, and full impacted tests pass.
- [ ] Measurable complexity/readability improvement stated clearly.
