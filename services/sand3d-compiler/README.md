# `sand3d-compiler` — Standalone Sand3D HTTP Compiler Daemon (ADR-001)

Independent HTTP service implementing the `CompilerBackend` wire contract consumed by `dsh-sprue`'s pure-JS `HttpCompilerBackend` (`SPRUE_COMPILER_URL=http://127.0.0.1:8083`).

## Endpoints

| Method & Path | Payload | Response |
|---|---|---|
| `GET /health` | — | `{ ok, service, sandbox, versions }` |
| `POST /compile` | `{ source, seed? }` | `{ ok, receipt, glbBase64? }` |
| `POST /render-views` | `{ assetBase64, kind, size? }` | `{ ok, views: [{ name, pngBase64 }] }` |
| `POST /export-mesh` | `{ assetBase64, kind, format }` | `{ ok, meshBase64, bytes }` |

## Local Run (with optional Linux `bwrap` sandbox)

```sh
# Using your existing sidecar Python venv
COMPILER_PYTHON="$HOME/.dsh-wunderkammer/sprue/runtime/bin/python" \
  python3 services/sand3d-compiler/server.py

# With Linux bubblewrap OS isolation
COMPILER_SANDBOX=bwrap \
COMPILER_PYTHON="$HOME/.dsh-wunderkammer/sprue/runtime/bin/python" \
  python3 services/sand3d-compiler/server.py
```

Then point Wunderkammer Studio at it:

```sh
export SPRUE_COMPILER_URL=http://127.0.0.1:8083
```

## Hardened Container Run

```sh
docker build -f services/sand3d-compiler/Dockerfile -t sand3d-compiler:local .
docker run --rm --read-only --tmpfs /tmp:size=512m --memory=2g --cpus=2 \
  -p 127.0.0.1:8083:8083 sand3d-compiler:local
```
