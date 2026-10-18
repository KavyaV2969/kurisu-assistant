# execution

Thin OpenCode bridge over existing contracts, plus the native Claude Agent adapter and lazy worker (Stage 5).

`execution.ts` is the single main-owned execution owner. Since Milestone 3 it inspects the selected service and
prepares, validates and restores native session associations; it sends no prompts. Semantics:
`docs/kurisu/execution-contract.md`, section 12.
