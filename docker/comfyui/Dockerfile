# syntax=docker/dockerfile:1
# ComfyUI for Forge Assets. The CUDA runtime ships inside the PyTorch wheels;
# the host only provides the driver through the NVIDIA container toolkit.
FROM python:3.13-slim-bookworm

ARG COMFY_REF=v0.49.0
ARG TORCH_INDEX=https://download.pytorch.org/whl/cu130
ARG UID=1000
ARG GID=1000

RUN apt-get update \
 && apt-get install -y --no-install-recommends git ca-certificates \
 && rm -rf /var/lib/apt/lists/*

RUN groupadd -g ${GID} forge && useradd -m -u ${UID} -g ${GID} forge

RUN git clone --depth 1 --branch ${COMFY_REF} https://github.com/Comfy-Org/ComfyUI.git /opt/ComfyUI \
 && git -C /opt/ComfyUI rev-parse HEAD > /opt/ComfyUI/.forge-commit

# uv downloads in parallel; the cache mount keeps wheels between builds.
COPY --from=ghcr.io/astral-sh/uv:latest /uv /usr/local/bin/uv
ENV VIRTUAL_ENV=/opt/venv PATH=/opt/venv/bin:$PATH \
    UV_LINK_MODE=copy UV_HTTP_TIMEOUT=300 UV_PYTHON_DOWNLOADS=never
RUN --mount=type=cache,target=/root/.cache/uv,sharing=locked \
    uv venv /opt/venv --python /usr/local/bin/python3 \
 && uv pip install torch torchvision torchaudio --index-url ${TORCH_INDEX} \
 && uv pip install -r /opt/ComfyUI/requirements.txt \
 && uv pip freeze > /opt/ComfyUI/.forge-pip-freeze.txt \
 && uv --version > /opt/ComfyUI/.forge-uv-version

# Triton, used by some PyTorch ops, compiles a small C module on first use.
RUN apt-get update \
 && apt-get install -y --no-install-recommends gcc libc6-dev \
 && rm -rf /var/lib/apt/lists/*

RUN chown -R forge:forge /opt/ComfyUI
USER forge
WORKDIR /opt/ComfyUI

ENV PYTORCH_CUDA_ALLOC_CONF=expandable_segments:True
EXPOSE 8188

HEALTHCHECK --interval=30s --timeout=5s --start-period=120s --retries=3 \
  CMD python -c "import urllib.request; urllib.request.urlopen('http://127.0.0.1:8188/system_stats', timeout=4)"

# Listens on all interfaces inside the container; compose publishes it to 127.0.0.1 only.
# --offline turns off paid cloud nodes and the web page's internet access.
CMD ["python", "main.py", "--listen", "0.0.0.0", "--port", "8188", "--disable-auto-launch", "--offline", \
     "--output-directory", "/data/output", "--input-directory", "/data/input", \
     "--user-directory", "/data/user", "--temp-directory", "/data/temp"]
