# ShellGPT V5 Performance Benchmarks

**Measured Timestamp**: `2026-12-03T13:16:29.428Z`  
**Environment**: `linux` (`x64`), Node `v24.22.2` (sandboxed container workspace)  
**Harness**: `runBenchmarks()` via `./bin/shellgpt benchmark --json` (`packages/core/src/benchmark.ts`) using `perf_hooks` wall-clock timers in isolated temporary workspaces.

| Metric | Category | Iterations | Avg (ms) | Min (ms) | Max (ms) | Total (ms) | Notes |
| --- | --- | ---: | ---: | ---: | ---: | ---: | --- |
| `cli_subprocess_version` | `startup` | 3 | 674.003 | 619.051 | 744.408 | 2022.008 | Full `./apps/cli/src/index.ts --version` process startup under Node v24 native TS stripping |
| `orchestrator_warm_init` | `startup` | 3 | 62.502 | 59.689 | 66.862 | 187.506 | Warm `new ShellGPTOrchestrator()` + SQLite + config + registries initialization |
| `model_router_select_500` | `routing` | 5 | 11.127 | 4.747 | 23.752 | 55.636 | 500 `ModelRouter.select()` policy evaluations per iteration (~22.3 µs/selection) |
| `orchestrator_resolve_route` | `routing` | 3 | 908.819 | 613.402 | 1416.639 | 2726.457 | Full `resolveRoute()` including live external CLI runtime probes |
| `sqlite_session_message_batch_25` | `tools` | 5 | 91.975 | 86.521 | 105.235 | 459.874 | 25 transactional SQLite message appends + query in `MemoryManager` |
| `toolkit_write_read_edit_cycle` | `tools` | 10 | 6.347 | 5.194 | 8.957 | 63.473 | Permission-checked `writeFile` -> `readFile` -> `editFile` cycle via `CodingToolkit` |
| `context_engine_build_envelope` | `tools` | 10 | 13.086 | 10.188 | 16.714 | 130.859 | `CanonicalContextEngine.buildEnvelope()` ranking & budget fitting |

## Reproduction

```bash
./bin/shellgpt benchmark --json
./bin/shellgpt benchmark startup --json
./bin/shellgpt benchmark routing --json
./bin/shellgpt benchmark tools --json
```
