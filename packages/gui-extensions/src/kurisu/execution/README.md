# execution

Thin OpenCode bridge over existing contracts, plus the native Claude Agent adapter and lazy worker (Stage 5).

The single main-owned execution owner. It sends one native prompt per recorded submission (never a replay or an
automatic retry after a dispatch attempt), stops a submission's session on request, and builds factual reports. It
never answers permissions or questions: those stay in the native UI. Semantics: `docs/kurisu/execution-contract.md`,
sections 12 (preparation), 13 (observation), 14 (submission) and 15 (interruption and reports).

| File | Responsibility |
|---|---|
| `execution.ts` | The owner: inspection, preparation, validation, restore, submission and the read operations |
| `submission.ts` | Submission rules: request fingerprint, native prompt format, merges that only strengthen facts |
| `interrupt.ts` | Main-owned interruption: durable intent, guarded native stop, acknowledgement without replay |
| `reports.ts` | Factual report construction from native history, versions and manifests |
| `history.ts` | Paged native history reads and message ownership by history order |
| `references.ts` | The stored associations, submission and interruption records and report manifests (versioned envelope) |
| `observer.ts` | Event projection, attribution, snapshot reconciliation, activity pages and delivery to A and B |
| `stream.ts` | One event stream per tracked server: reconnection, stall and endpoint-change handling |
| `native.ts` | The public OpenCode boundary: wire schemas, connections, failure categories, association checks |
