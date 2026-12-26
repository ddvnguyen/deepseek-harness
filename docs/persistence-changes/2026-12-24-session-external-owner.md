---
description: "Records a persistence type transition and its compatibility acknowledgement."
kind: persistence-change
---

# 2026-12-24-session-external-owner

English | [中文](2026-12-24-session-external-owner.zh.md)

## Summary

Add optional externalOwner metadata to persisted session headers.

## Table of Contents

- [Declaration](#declaration)
- [Compatibility](#compatibility)
- [Verification](#verification)
- [Dev Note](#dev-note)

<a id="declaration"></a>
## Declaration

```yaml persistence-change
schemaVersion: 1
id: 2026-12-24-session-external-owner
baseline: false
changes:
  - root: "JsonlHeaderLine"
    previous: "2026-12-03-session-origin-rewind"
    after: "a1a11bf229e64271a733c15b7d70441426a4451eef5cf041b4fa3e9cfbb3ac4d"
    decision: same-version
  - root: "SessionHeader"
    previous: "2026-12-03-session-origin-rewind"
    after: "25d7a2fca70877edf45a550a369003a51d8fa37503db1705da4db56664ae80aa"
    decision: same-version
```

<a id="compatibility"></a>
## Compatibility

New readers accept old headers with externalOwner absent. Older readers reject the unknown header key during validation before opening or mutating a session, leaving the persisted log intact; this is a safe fail-closed result for an unsupported optional label. The value is presentation metadata only and does not grant write authority.

<a id="verification"></a>
## Verification

Focused session external-follow, composer, lease, and observation tests passed: 58 tests across 4 files. Reviewed the older header validator: it rejects unknown keys before session recovery or mutation.

<a id="dev-note"></a>
## Dev Note

None.
