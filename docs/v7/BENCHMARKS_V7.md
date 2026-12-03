# ShellGPT V7 Performance Benchmarks

All numbers below were genuinely measured on Linux x64 (`Node.js v24.22.2`) using `perf_hooks` inside isolated temporary directories. Desktop, VS Code, Web Dashboard, and Local Service packages remain excluded from the CLI's fast-path startup loader.

## Core CLI & Tool Benchmarks (`./bin/shellgpt benchmark --json`)

| Metric | Category | Iterations | Avg (ms) | Min (ms) | Max (ms) | Notes |
| --- | --- | --- | --- | --- | --- | --- |
| `cli_subprocess_version` | startup | 3 | `140.274` | `138.336` | `143.113` | Lazy CLI imports preserved (`~739ms` pre-V6 baseline) |
| `orchestrator_warm_init` | startup | 3 | `66.625` | `65.331` | `67.415` | Full SQLite + config + orchestrator initialization |
| `model_router_select_500` | routing | 5 | `11.499` | `3.061` | `26.965` | 500 router evaluations per sample |
| `orchestrator_resolve_route` | routing | 3 | `666.967` | `599.733` | `799.773` | Live runtime binary/env health checks |
| `sqlite_session_message_batch_25` | tools | 5 | `91.065` | `81.921` | `100.278` | 25 persisted writes + read query |
| `toolkit_write_read_edit_cycle` | tools | 10 | `6.473` | `4.813` | `10.297` | Permission-checked file I/O + checkpoint edit |
| `context_engine_build_envelope` | tools | 10 | `12.739` | `9.844` | `16.367` | Bounded repo/task context assembly |

## V7 Unified Experience Benchmarks

| Operation Measured | Wall-Clock (ms) | Conditions |
| --- | --- | --- |
| `repo_index_incremental_build` (15 TypeScript files) | `26.984` | Symbol/import parsing + `.shellgpt/index.json` atomic write |
| `large_diff_render_500_lines` | `0.45` | Token-colored Markdown/diff terminal formatter |
| `event_stream_500_sse_roundtrip` | `18.787` | 500 canonical events emit + SSE frame serialize + Zod parse (`~0.038 ms/event`) |
| `local_service_start` | `11.011` | Token generation + `127.0.0.1` HTTP+SSE server listen |
| `desktop_ipc_and_shell_init` | `0.28` | `DesktopIpcBridge` + CSS variable shell render |
| `vscode_extension_activation` | `1431.901` | Initial authenticated `getStatus()` round-trip over local service |
| `tui_dashboard_frame_init` | `692.541` | Full `ShellGPTTerminalUI` constructor + live status frame render |
