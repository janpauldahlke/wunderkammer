# Hardened standalone sand3d-compiler container (ADR-001).
# Build from monorepo root:
#   docker build -f services/sand3d-compiler/Dockerfile -t sand3d-compiler:local .
# Run hardened (no network egress, read-only rootfs, 2 GB memory cap):
#   docker run --rm --read-only --tmpfs /tmp:size=512m --memory=2g --cpus=2 \
#     -p 127.0.0.1:8083:8083 sand3d-compiler:local
FROM python:3.11-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    HOST=0.0.0.0 \
    PORT=8083 \
    COMPILER_SCRIPTS_DIR=/app/scripts \
    COMPILER_SANDBOX=subprocess

RUN apt-get update && apt-get install -y --no-install-recommends \
      libgl1 libxi6 libxrender1 libxxf86vm1 libxfixes3 libxkbcommon0 libsm6 \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY packages/dsh-sprue/sidecar/requirements.txt /app/requirements.txt
RUN pip install --no-cache-dir -r /app/requirements.txt

COPY packages/dsh-sprue/sidecar/runner.py /app/scripts/runner.py
COPY packages/dsh-sprue/sidecar/render-views.py /app/scripts/render-views.py
COPY packages/dsh-sprue/sidecar/export-mesh.py /app/scripts/export-mesh.py
COPY services/sand3d-compiler/server.py /app/server.py

RUN useradd --create-home --uid 10001 compiler
USER 10001

EXPOSE 8083
CMD ["python3", "/app/server.py"]
