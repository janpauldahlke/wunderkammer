#!/usr/bin/env python3
"""Rebuild-latency bench: run each test program N times through runner.py,
measure full wall-clock per run (process spawn -> GLB written), report medians.

Usage: python bench.py [--runs 5]
"""
import argparse
import json
import pathlib
import statistics
import subprocess
import sys
import time

HERE = pathlib.Path(__file__).resolve().parent
PY = HERE / "venv" / "bin" / "python"
RUNNER = HERE / "runner.py"
PROGRAMS = [HERE / "tests" / "simple.py", HERE / "tests" / "medium.py", HERE / "tests" / "multi.py"]


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--runs", type=int, default=5)
    args = ap.parse_args()

    results = []
    for prog in PROGRAMS:
        out = HERE / "tests" / f"{prog.stem}.bench.glb"
        times = []
        for i in range(args.runs):
            t0 = time.perf_counter()
            proc = subprocess.run(
                [str(PY), str(RUNNER), str(prog), "-o", str(out)],
                capture_output=True, text=True,
            )
            wall_ms = (time.perf_counter() - t0) * 1000
            if proc.returncode != 0:
                print(f"FAIL {prog.name} run {i}: rc={proc.returncode}\n{proc.stderr[-500:]}", file=sys.stderr)
                return 1
            times.append(wall_ms)
        med = statistics.median(times)
        results.append({
            "program": prog.name,
            "runs_ms": [round(t, 1) for t in times],
            "median_ms": round(med, 1),
            "min_ms": round(min(times), 1),
            "max_ms": round(max(times), 1),
        })
        print(f"{prog.name}: runs={results[-1]['runs_ms']} median={med:.1f} ms", file=sys.stderr)
    print(json.dumps({"runs": args.runs, "results": results}, indent=1))
    return 0


if __name__ == "__main__":
    sys.exit(main())