# execution

Thin OpenCode bridge over existing contracts, plus the native Claude Agent adapter and lazy worker (Stage 5).

The single main-owned execution owner. It sends no prompts. Semantics: `docs/kurisu/execution-contract.md`,
sections 12 (preparation) and 13 (observation).

| File | Responsibility |
|---|---|
| `execution.ts` | The owner: inspection, preparation, validation, restore and the read operations |
| `references.ts` | The stored run/session associations (versioned envelope, migration) |
| `observer.ts` | Event projection, snapshot reconciliation, activity pages and delivery to A and B |
| `stream.ts` | One event stream per tracked server: reconnection, stall and endpoint-change handling |
| `native.ts` | The public OpenCode boundary: wire schemas, connections, failure categories, association checks |
