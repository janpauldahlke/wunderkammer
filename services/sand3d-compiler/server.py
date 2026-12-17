#!/usr/bin/env python3
"""
Standalone sand3d-compiler HTTP daemon (ADR-001).

Implements the CompilerBackend HTTP wire contract on 127.0.0.1:8083:
  GET  /health        -> { ok, versions, sandbox }
  POST /compile       -> { ok, receipt, glbBase64? }
  POST /render-views  -> { ok, views: [{ name, pngBase64 }] }
  POST /export-mesh   -> { ok, meshBase64, bytes }

Zero external Python dependencies beyond stdlib; delegates actual Blender/sand3d
execution to isolated per-request subprocesses (runner.py, render-views.py,
export-mesh.py) inside fresh temp directories, with optional Linux `bwrap`
OS sandboxing (COMPILER_SANDBOX=bwrap) or hardened container isolation.
"""
from __future__ import annotations

import base64
import json
import os
import platform
import shutil
import subprocess
import sys
import tempfile
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any

HOST = os.environ.get("HOST", "127.0.0.1")
PORT = int(os.environ.get("PORT", "8083"))
API_KEY = os.environ.get("COMPILER_API_KEY", "").strip()
SANDBOX = os.environ.get("COMPILER_SANDBOX", "subprocess").strip().lower()
MAX_BODY_BYTES = int(os.environ.get("COMPILER_MAX_BODY_BYTES", str(64 * 1024 * 1024)))
DEFAULT_TIMEOUT_S = int(os.environ.get("COMPILER_TIMEOUT_S", "60"))

REPO_ROOT = Path(__file__).resolve().parents[2]
DEFAULT_SCRIPTS_DIR = REPO_ROOT / "packages" / "dsh-sprue" / "sidecar"
SCRIPTS_DIR = Path(os.environ.get("COMPILER_SCRIPTS_DIR", str(DEFAULT_SCRIPTS_DIR))).resolve()
PYTHON_BIN = os.environ.get("COMPILER_PYTHON", sys.executable)


def _wrap_command(cmd: list[str], work_dir: Path) -> list[str]:
    """Optionally wrap the worker subprocess in Linux bubblewrap (bwrap)."""
    if SANDBOX != "bwrap":
        return cmd
    bwrap = shutil.which("bwrap")
    if not bwrap:
        raise RuntimeError("COMPILER_SANDBOX=bwrap requested, but `bwrap` binary not found in PATH")
    return [
        bwrap,
        "--unshare-all",
        "--die-with-parent",
        "--ro-bind", "/", "/",
        "--dev", "/dev",
        "--proc", "/proc",
        "--bind", str(work_dir), str(work_dir),
        "--tmpfs", "/tmp",
        "--chdir", str(work_dir),
        "--",
        *cmd,
    ]


def _run_worker(script_name: str, args: list[str], work_dir: Path, timeout_s: int) -> tuple[int, str, str]:
    script_path = SCRIPTS_DIR / script_name
    if not script_path.is_file():
        raise FileNotFoundError(f"missing compiler worker script: {script_path}")
    cmd = _wrap_command([PYTHON_BIN, str(script_path), *args], work_dir)
    proc = subprocess.run(
        cmd,
        cwd=str(work_dir),
        capture_output=True,
        text=True,
        timeout=timeout_s,
    )
    return proc.returncode, proc.stdout, proc.stderr


def _parse_json_tail(text: str) -> dict[str, Any] | None:
    for line in reversed(text.splitlines()):
        line = line.strip()
        if line.startswith("{") and line.endswith("}"):
            try:
                val = json.loads(line)
                if isinstance(val, dict):
                    return val
            except json.JSONDecodeError:
                continue
    return None


class CompilerHandler(BaseHTTPRequestHandler):
    server_version = "sand3d-compiler/0.1"

    def log_message(self, fmt: str, *args: Any) -> None:
        if os.environ.get("COMPILER_QUIET") == "1":
            return
        sys.stderr.write(f"[sand3d-compiler] {self.address_string()} - {fmt % args}\n")

    def _send_json(self, status: int, payload: dict[str, Any]) -> None:
        raw = json.dumps(payload).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(len(raw)))
        self.end_headers()
        self.wfile.write(raw)

    def _check_auth(self) -> bool:
        if not API_KEY:
            return True
        auth = self.headers.get("Authorization", "")
        if auth == f"Bearer {API_KEY}":
            return True
        self._send_json(HTTPStatus.UNAUTHORIZED, {"ok": False, "error": "unauthorized"})
        return False

    def _read_json(self) -> dict[str, Any] | None:
        raw_len = self.headers.get("Content-Length")
        if raw_len is None:
            self._send_json(HTTPStatus.LENGTH_REQUIRED, {"ok": False, "error": "Content-Length required"})
            return None
        try:
            length = int(raw_len)
        except ValueError:
            self._send_json(HTTPStatus.BAD_REQUEST, {"ok": False, "error": "invalid Content-Length"})
            return None
        if length < 0 or length > MAX_BODY_BYTES:
            self._send_json(HTTPStatus.REQUEST_ENTITY_TOO_LARGE, {"ok": False, "error": f"body exceeds {MAX_BODY_BYTES} bytes"})
            return None
        body = self.rfile.read(length)
        try:
            parsed = json.loads(body.decode("utf-8"))
        except Exception:
            self._send_json(HTTPStatus.BAD_REQUEST, {"ok": False, "error": "invalid JSON body"})
            return None
        if not isinstance(parsed, dict):
            self._send_json(HTTPStatus.BAD_REQUEST, {"ok": False, "error": "JSON object expected"})
            return None
        return parsed

    def do_GET(self) -> None:
        if self.path.split("?", 1)[0] != "/health":
            self._send_json(HTTPStatus.NOT_FOUND, {"ok": False, "error": "not found"})
            return
        if not self._check_auth():
            return
        versions: dict[str, str] = {"python": platform.python_version()}
        self._send_json(
            HTTPStatus.OK,
            {
                "ok": True,
                "service": "sand3d-compiler",
                "sandbox": SANDBOX,
                "scriptsDir": str(SCRIPTS_DIR),
                "versions": versions,
            },
        )

    def do_POST(self) -> None:
        if not self._check_auth():
            return
        route = self.path.split("?", 1)[0]
        if route == "/compile":
            self._handle_compile()
        elif route == "/render-views":
            self._handle_render_views()
        elif route == "/export-mesh":
            self._handle_export_mesh()
        else:
            self._send_json(HTTPStatus.NOT_FOUND, {"ok": False, "error": "not found"})

    def _handle_compile(self) -> None:
        body = self._read_json()
        if body is None:
            return
        source = body.get("source")
        if not isinstance(source, str) or not source.strip():
            self._send_json(HTTPStatus.BAD_REQUEST, {"ok": False, "stage": "compile", "error": "source string is required"})
            return
        seed = body.get("seed", 0)
        try:
            seed_int = int(seed)
        except (TypeError, ValueError):
            seed_int = 0
        with tempfile.TemporaryDirectory(prefix="sand3d-compile-") as tmp:
            work = Path(tmp)
            prog = work / "program.py"
            out_glb = work / "asset.glb"
            prog.write_text(source, encoding="utf-8")
            try:
                rc, stdout, stderr = _run_worker(
                    "runner.py",
                    [str(prog), "--out", str(out_glb), "--seed", str(seed_int)],
                    work,
                    DEFAULT_TIMEOUT_S,
                )
            except subprocess.TimeoutExpired:
                self._send_json(
                    HTTPStatus.GATEWAY_TIMEOUT,
                    {"ok": False, "receipt": {"ok": False, "stage": "timeout", "error": f"compiler exceeded {DEFAULT_TIMEOUT_S}s"}},
                )
                return
            except Exception as exc:
                self._send_json(
                    HTTPStatus.INTERNAL_SERVER_ERROR,
                    {"ok": False, "receipt": {"ok": False, "stage": "spawn", "error": str(exc)}},
                )
                return
            receipt = _parse_json_tail(stdout)
            if receipt is None:
                self._send_json(
                    HTTPStatus.UNPROCESSABLE_ENTITY,
                    {
                        "ok": False,
                        "receipt": {
                            "ok": False,
                            "stage": "spawn",
                            "error": (stderr.strip() or stdout.strip() or f"runner exited with code {rc}")[:500],
                        },
                    },
                )
                return
            if not receipt.get("ok") or not out_glb.is_file():
                self._send_json(HTTPStatus.UNPROCESSABLE_ENTITY, {"ok": False, "receipt": receipt})
                return
            glb_b64 = base64.b64encode(out_glb.read_bytes()).decode("ascii")
            self._send_json(HTTPStatus.OK, {"ok": True, "receipt": receipt, "glbBase64": glb_b64})

    def _handle_render_views(self) -> None:
        body = self._read_json()
        if body is None:
            return
        asset_b64 = body.get("assetBase64")
        kind = "stl" if body.get("kind") == "stl" else "glb"
        size = int(body.get("size", 512))
        if not isinstance(asset_b64, str) or not asset_b64:
            self._send_json(HTTPStatus.BAD_REQUEST, {"ok": False, "stage": "render", "error": "assetBase64 is required"})
            return
        with tempfile.TemporaryDirectory(prefix="sand3d-render-") as tmp:
            work = Path(tmp)
            inp = work / f"asset.{kind}"
            out_dir = work / "stills"
            out_dir.mkdir(parents=True, exist_ok=True)
            inp.write_bytes(base64.b64decode(asset_b64))
            try:
                rc, stdout, stderr = _run_worker(
                    "render-views.py",
                    [str(inp), "--out-dir", str(out_dir), "--size", str(size)],
                    work,
                    max(DEFAULT_TIMEOUT_S, 120),
                )
            except subprocess.TimeoutExpired:
                self._send_json(HTTPStatus.GATEWAY_TIMEOUT, {"ok": False, "stage": "timeout", "error": "render timed out"})
                return
            except Exception as exc:
                self._send_json(HTTPStatus.INTERNAL_SERVER_ERROR, {"ok": False, "stage": "render", "error": str(exc)})
                return
            receipt = _parse_json_tail(stdout)
            if rc != 0 or (receipt is not None and not receipt.get("ok")):
                err = (receipt or {}).get("error") or stderr.strip() or f"render exited {rc}"
                self._send_json(HTTPStatus.UNPROCESSABLE_ENTITY, {"ok": False, "stage": "render", "error": str(err)[:500]})
                return
            views = []
            for p in sorted(out_dir.glob("*.png")):
                views.append({"name": p.name, "pngBase64": base64.b64encode(p.read_bytes()).decode("ascii")})
            self._send_json(HTTPStatus.OK, {"ok": True, "views": views})

    def _handle_export_mesh(self) -> None:
        body = self._read_json()
        if body is None:
            return
        asset_b64 = body.get("assetBase64")
        kind = "stl" if body.get("kind") == "stl" else "glb"
        fmt = str(body.get("format", "")).lower().strip()
        if not isinstance(asset_b64, str) or not asset_b64 or fmt not in ("stl", "obj"):
            self._send_json(HTTPStatus.BAD_REQUEST, {"ok": False, "stage": "export", "error": "assetBase64 and format (stl|obj) required"})
            return
        with tempfile.TemporaryDirectory(prefix="sand3d-export-") as tmp:
            work = Path(tmp)
            inp = work / f"asset.{kind}"
            out_path = work / f"out.{fmt}"
            inp.write_bytes(base64.b64decode(asset_b64))
            try:
                rc, stdout, stderr = _run_worker(
                    "export-mesh.py",
                    [str(inp), "--format", fmt, "--out", str(out_path)],
                    work,
                    DEFAULT_TIMEOUT_S,
                )
            except subprocess.TimeoutExpired:
                self._send_json(HTTPStatus.GATEWAY_TIMEOUT, {"ok": False, "stage": "timeout", "error": "export timed out"})
                return
            except Exception as exc:
                self._send_json(HTTPStatus.INTERNAL_SERVER_ERROR, {"ok": False, "stage": "export", "error": str(exc)})
                return
            if rc != 0 or not out_path.is_file():
                receipt = _parse_json_tail(stdout)
                err = (receipt or {}).get("error") or stderr.strip() or f"export exited {rc}"
                self._send_json(HTTPStatus.UNPROCESSABLE_ENTITY, {"ok": False, "stage": "export", "error": str(err)[:500]})
                return
            raw = out_path.read_bytes()
            self._send_json(
                HTTPStatus.OK,
                {"ok": True, "bytes": len(raw), "meshBase64": base64.b64encode(raw).decode("ascii")},
            )


def main() -> None:
    server = ThreadingHTTPServer((HOST, PORT), CompilerHandler)
    sys.stderr.write(
        f"[sand3d-compiler] listening on http://{HOST}:{PORT} (sandbox={SANDBOX}, scripts={SCRIPTS_DIR})\n"
    )
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
