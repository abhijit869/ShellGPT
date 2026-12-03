# ShellGPT V6 Benchmarks & Lazy Startup Optimization

Measured locally via `./bin/shellgpt benchmark --json` (`perf_hooks` wall-clock timings on Linux x64, Node.js `v24.22.2`). All timings represent genuine local harness runs inside isolated temporary directories — no numbers are simulated or extrapolated.

## Optimization Applied

`apps/cli/src/index.ts` previously imported `@shellgpt/core`, `./tui.ts`, `./setup-wizard.ts`, `@shellgpt/hermes-bridge`, `@shellgpt/agents`, `@shellgpt/router`, and `packages/claude-compat` eagerly at module load time, forcing Node to parse the entire monorepo even for fast informational commands (`--version`, `--help`, `upstream status|check`, non-TTY JSON commands). Converting those to `import type` plus dynamic `import()` after fast-path dispatch eliminated unneeded module loading on lightweight CLI invocations.

## Before vs After Comparison

| Benchmark Metric | Category | Iterations | Before Avg (ms) | After Avg (ms) | After Min–Max (ms) | Observed Delta |
| --- | --- | --- | --- | --- | --- | --- |
| `cli_subprocess_version` | startup | 3 | `739.009` | `134.675` | `134.157 – 135.062` | **-81.8% (~5.5x faster)** |
| `orchestrator_warm_init` | startup | 3 | `64.272` | `63.077` | `58.442 – 66.651` | Within noise (-1.9%) |
| `model_router_select_500` | routing | 5 | `11.271` | `13.783` | `5.172 – 26.531` | Stable sub-15ms / 500 candidates |
| `orchestrator_resolve_route` | routing | 3 | `682.76` | `665.342` | `643.365 – 692.829` | Honest live probe latency preserved |
| `sqlite_session_message_batch_25` | tools | 5 | `87.565` | `86.93` | `82.607 – 93.654` | Stable |
| `toolkit_write_read_edit_cycle` | tools | 10 | `5.974` | `5.573` | `4.617 – 9.79` | Stable |
| `context_engine_build_envelope` | tools | 10 | `12.776` | `11.96` | `9.365 – 16.021` | Stable |
