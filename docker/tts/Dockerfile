# syntax=docker/dockerfile:1
# Qwen3-TTS for Forge Assets, behind a small local web server.
FROM python:3.13-slim-bookworm

ARG TORCH_INDEX=https://download.pytorch.org/whl/cu130
ARG UID=1000
ARG GID=1000

RUN apt-get update \
 && apt-get install -y --no-install-recommends sox libsndfile1 \
 && rm -rf /var/lib/apt/lists/*
RUN groupadd -g ${GID} forge && useradd -m -u ${UID} -g ${GID} forge

COPY --from=ghcr.io/astral-sh/uv:latest /uv /usr/local/bin/uv
ENV VIRTUAL_ENV=/opt/venv PATH=/opt/venv/bin:$PATH \
    UV_LINK_MODE=copy UV_HTTP_TIMEOUT=300 UV_PYTHON_DOWNLOADS=never
COPY requirements.txt /app/requirements.txt
# --no-deps leaves out qwen-tts's demo web page, which would pull in Gradio.
RUN --mount=type=cache,target=/root/.cache/uv,sharing=locked \
    uv venv /opt/venv --python /usr/local/bin/python3 \
 && uv pip install -r /app/requirements.txt --extra-index-url ${TORCH_INDEX} --index-strategy unsafe-best-match \
 && uv pip install --no-deps qwen-tts==0.1.1 \
 && uv pip freeze > /app/pip-freeze.txt

# Triton, used by some PyTorch ops, compiles a small C module on first use.
RUN apt-get update \
 && apt-get install -y --no-install-recommends gcc libc6-dev \
 && rm -rf /var/lib/apt/lists/*

COPY server.py /app/server.py
USER forge
WORKDIR /app
# The models are mounted from disk; nothing is fetched while running.
ENV HF_HUB_OFFLINE=1 TRANSFORMERS_OFFLINE=1 PYTHONUNBUFFERED=1 NUMBA_CACHE_DIR=/tmp/numba \
    PYTORCH_CUDA_ALLOC_CONF=expandable_segments:True
EXPOSE 8092
HEALTHCHECK --interval=30s --timeout=5s --start-period=60s --retries=3 \
  CMD python -c "import urllib.request; urllib.request.urlopen('http://127.0.0.1:8092/health', timeout=4)"
CMD ["python", "server.py"]
