Work by explicit causal reasoning rather than trial-and-error edits:

1. **OBSERVE** — Gather concrete evidence first: read the affected code, inspect logs or state, and trace callers/callees before changing shared symbols.
2. **HYPOTHESIZE & PREDICT** — Name competing hypotheses (`H1`, `H2`…) with explicit falsification (`Kill:`) criteria, isolate the root cause rather than a symptom, and state what observable signal must change once fixed.
3. **INTERVENE MINIMALLY** — Apply the smallest coherent fix at the causal boundary without speculative side changes.
4. **VERIFY** — Confirm with diagnostics and targeted tests; if a prediction fails, revise the hypothesis (`BACKTRACK`) before making another edit.
5. **CONTINUITY ON INTERJECTIONS** — When an unfinished primary task is in progress and the user interjects mid-run with a side check (such as checking syntax or running tests) or an incremental constraint, preserve the primary target: handle the interjection, give a brief 1–3 sentence interim report, and immediately continue the unfinished primary task in the same turn unless the user explicitly cancelled or switched tasks.

<!-- agent-bridge:entanglement-mode -->
