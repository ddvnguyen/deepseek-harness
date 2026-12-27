---
description: "Records a persistence type transition and its compatibility acknowledgement."
kind: persistence-change
---

# 2026-12-21-bili-context-selected

English | [中文](2026-12-21-bili-context-selected.zh.md)

## Summary

Adds the ordinary `bili-context/selected` Session event that records one sticky per-Session billion-context on/off choice; the Session format version is unchanged (same-version).

## Table of Contents

- [Declaration](#declaration)
- [Compatibility](#compatibility)
- [Verification](#verification)
- [Dev Note](#dev-note)

<a id="declaration"></a>
## Declaration

```yaml persistence-change
schemaVersion: 1
id: 2026-12-21-bili-context-selected
baseline: false
changes:
  - root: "event:bili-context/selected"
    previous: null
    after: "71c445f1fff8e11b3ebcb1b33782ecee7b8cbff0ee89a1a48d4a9bf2a6321ed0"
    decision: same-version
```

<a id="compatibility"></a>
## Compatibility

Logs without the event remain valid and read as bili off, preserving the prior default behavior, so new readers preserve historical meaning by folding absence to the default-off selection. Older readers encounter a new ordinary event type with a small boolean payload; they retain the unknown record opaquely without executing any required feature, so no refusal signal is needed and interpretation of accepted data is unchanged. The event is dispensable: selecting bili off is always safe, and sessions that never select on behave exactly as before.

<a id="verification"></a>
## Verification

Recorded with `pnpm --silent run persistence-changes --record 2026-12-21-bili-context-selected --prose .artifacts/persistence-change.prose.json --json`; `pnpm run verify-persistence-changes --check` passes and the `gen-persistence-catalog` output is committed. Behavior specs: `packages/session/bili-session/tests/bili-session.spec.ts` (10 tests) pass.

<a id="dev-note"></a>
## Dev Note

None.
