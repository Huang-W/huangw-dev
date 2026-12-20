---
layout: post
title:  "Self-hosted agents using Antigravity, vLLM (qwen4), llama.cpp (qwen3.5), and LiteLLM"
date:   2026-12-06 18:00:00 -0800
tags: [ai, llm, antigravity, vllm, llamacpp, litellm, fedora, homelab]
description: "How to run Antigravity CLI v1.5.24 (agy) with a hybrid local-model architecture using vLLM (Qwen4) on DGX Spark, llama-server (Qwen3.5) on an AMD 7800 XT, and a TLS-enabled LiteLLM + Caddy gateway machine—plus TLS setup, /context, and subagent frontmatter gotchas."
mermaid: true
asciinema: false
---

Running coding agents like [Google Antigravity CLI](https://antigravity.google/product/antigravity-cli) (`agy`) against cloud APIs is convenient, but there are plenty of reasons to run a local stack instead: to keep homelab repos private on your own hardware, to avoid cloud quota limits during long refactoring sessions, or to simply have your local GPUs earn their keep.

For local development, a single model is rarely the answer: large MoE ([Mixture of Experts](https://huggingface.co/blog/moe)) or 30B+ (30 billion+) parameter models are great at planning, architecture, and reviewing diffs, but require large amounts of unified memory and have comparatively slower throughput. Smaller 9B parameter models running directly on a workstation GPU can chew through scoped file edits and shell commands at 50+ tokens/second, but are limited to smaller context windows. The solution is to use different models for different tasks.

This post walks through how to run `agy` with a split orchestrator/executor local architecture spread over four machines:

* **[`vllm-server`](https://vllm.ai/) on a NVIDIA DGX Spark** (128GB unified memory) serving [**Qwen4**](https://vllm.ai/blog/2026-12-04-qwen4-35b-a3b) ([`Qwen/Qwen4-35B-A3B-FP8`](https://huggingface.co/Qwen/Qwen4-35B-A3B)) for planning and orchestration, listening directly on host port `8000` (no reverse proxy).
* **[`llama-server`](https://llama-cpp.com/) on the AMD 7800 XT machine** (16 GB VRAM) serving [**Qwen3.5**](https://qwen.ai/blog?id=qwen3.5&) ([`Qwen3.5-9B-UD-Q6_K_XL.gguf`](https://huggingface.co/unsloth/Qwen3.5-9B-GGUF)) for subagent execution, listening directly on host port `8080` (no reverse proxy).
* **[`litellm-router`](https://www.litellm.ai/) and [Caddy](https://caddyserver.com/) on a dedicated gateway machine** (`router.internal.example.com`) unifying both backends behind a single OpenAI-compatible gateway. Caddy terminates TLS on port `8443`.
* **The `agy` client machine** runs the CLI and talks to the gateway over HTTPS.

Along the way, the post covers some important adjustments you are likely to run into: **TLS** on Caddy, why **`/context` shows a number that isn't your real context window**, a subtle **`model:` frontmatter parsing quirk** in `agy` subagent configs, and options to consider when available VRAM becomes a concern.

> New to agent harnesses or the [Google Antigravity CLI](https://antigravity.google/product/antigravity-cli) (`agy`)? Start with the [Antigravity CLI primer]({% post_url 2026-12-06-antigravity-cli-primer %}) first.

---

## 1. Architecture Overview

```mermaid
flowchart TD
accTitle: Local model architecture for agy
accDescr: The agy client runs a local orchestrator and local executor that call a Caddy TLS proxy and LiteLLM router on a gateway machine, which routes to vLLM on a DGX Spark and llama-server on an AMD 7800 XT
    subgraph Client["agy Client Machine"]
        ORCH["agy: local-orchestrator\n(--model qwen4-35b-a3b)"]
        EXEC["agy: local-executor\n(model: flash -> local-qwen3.5-9b)"]
        ORCH -- "invoke_subagent" --> EXEC
    end

    subgraph Gateway["Gateway Machine (router.internal.example.com)"]
        CADDY["caddy-proxy\n:8443 (HTTPS / TLS)"]
        ROUTER["litellm-router\nlitellm-router:4000 (Bearer Auth)"]
        CADDY -- "Internal Podman HTTP\n(llm_network)" --> ROUTER
    end

    ORCH -- "OpenAI API\nHTTPS :8443" --> CADDY
    EXEC -- "OpenAI API\nHTTPS :8443" --> CADDY

    subgraph Spark["NVIDIA DGX Spark (LAN Server)"]
        VLLM["vllm-server (Docker CUDA)\nspark:8000\nqwen4-35b-a3b"]
    end

    subgraph AMD["AMD 7800 XT (LAN Server)"]
        LLAMA["llama-server (Podman ROCm)\namd-7800-xt:8080\nlocal-qwen3.5-9b"]
    end

    ROUTER -- "HTTP :8000 (LAN)" --> VLLM
    ROUTER -- "HTTP :8080 (LAN)" --> LLAMA
```

### Component Summary

| Component | Host | Runtime | Model / Alias | Role & Transport |
| :--- | :--- | :--- | :--- | :--- |
| **`vllm-server`** | DGX Spark | Docker (NVIDIA GPU) | `Qwen/Qwen4-35B-A3B-FP8` (`qwen4-35b-a3b`) | Main orchestrator model (262k context, FP8 KV cache); listens on host port `:8000`, no ingress proxy |
| **`llama-server`** | AMD 7800 XT machine | Podman Quadlet (ROCm) | `Qwen3.5-9B-UD-Q6_K_XL.gguf` (`local-qwen3.5-9b`) | Fast subagent executor (4 × 64k context parallel slots, 262,144 total); listens on host port `:8080`, no ingress proxy |
| **`litellm-router`** | Gateway machine | Podman Quadlet | Exposes both aliases | OpenAI-compatible gateway enforcing Bearer auth; reachable only through Caddy on the internal `llm_network` |
| **`caddy-proxy`** | Gateway machine | Podman Quadlet | — | TLS-terminating ingress for LiteLLM on `:8443` (see [Section 4.3](#43-caddy-caddy-proxy-with-tls)) |
| **`agy` + `agy-local`** | `agy` client | Native CLI | `local-orchestrator` + `local-executor` | Plans on `qwen4-35b-a3b`, delegates scoped edits/commands to `local-qwen3.5-9b` |

---

## 2. DGX Spark: `vllm-server`

On the DGX Spark, `vllm-server` runs inside Docker and publishes host port `8000` directly. There is no TLS termination built-in out of the box.

### 2.1 Prepare the filesystem

```bash
# Config directory and persistent Hugging Face cache
sudo mkdir -p /opt/vllm-server /var/lib/vllm-server/huggingface

# Optional: pre-download the model instead of fetching it on first start
pip install -U huggingface_hub
hf download Qwen/Qwen4-35B-A3B-FP8 --cache-dir /var/lib/vllm-server/huggingface/hub
```

If the model is not pre-downloaded, vLLM downloads `Qwen/Qwen4-35B-A3B-FP8` into the cache on first start using `HF_TOKEN`. The first start takes several minutes.

### 2.2 `vllm-server` (`/opt/vllm-server/docker-compose.yml`)

```yaml
services:
  vllm-server:
    image: vllm/vllm-openai:qwen4
    container_name: vllm-server
    restart: unless-stopped
    deploy:
      resources:
        reservations:
          devices:
            - driver: nvidia
              count: all
              capabilities:
                - gpu
    # Share the host IPC namespace so PyTorch/NCCL can use shared memory efficiently
    ipc: host
    ulimits:
      memlock: -1          # allow pinned (page-locked) memory without a cap
      stack: 67108864      # 64 MiB stack for CUDA / worker threads
    shm_size: "64g"        # large /dev/shm for inter-process tensor transfer
    env_file:
      - ./vllm.env         # VLLM_API_KEY (Bearer auth) and HF_TOKEN
    ports:
      - "8000:8000"        # published directly on the host, no ingress proxy
    volumes:
      # Persist downloaded weights across container restarts
      - "/var/lib/vllm-server/huggingface:/root/.cache/huggingface"
    command:
      - "--model"
      - "Qwen/Qwen4-35B-A3B-FP8"
      - "--served-model-name"       # the alias clients (LiteLLM) request
      - "qwen4-35b-a3b"
      - "--host"
      - "0.0.0.0"
      - "--port"
      - "8000"
      - "--trust-remote-code"
      - "--max-model-len"           # hard cap on prompt + output tokens per request
      - "262144"
      - "--gpu-memory-utilization"  # fraction of GPU memory vLLM may claim (weights + KV cache)
      - "0.75"
      - "--kv-cache-dtype"          # store the KV cache in FP8 to roughly halve its memory
      - "fp8"
      - "--dtype"
      - "auto"
      - "--disable-flashinfer-autotune"  # skip startup kernel autotuning for faster, more predictable boots
      - "--max-num-seqs"            # max concurrent sequences (requests) in a batch
      - "2"
      - "--max-num-batched-tokens"  # token budget per scheduler step; bounds prefill chunk size
      - "8192"
      - "--enable-prefix-caching"   # reuse KV blocks for repeated prompt prefixes (system prompt, tools)
      - "--enable-chunked-prefill"  # interleave long prompt prefill with decode to keep latency low
      - "--enable-auto-tool-choice" # let the model decide when to emit tool calls
      - "--tool-call-parser"        # parse the model's tool-call format into OpenAI tool_calls
      - "qwen4"
      - "--reasoning-parser"        # split reasoning tokens from the final answer
      - "qwen4"
      - "--tensor-parallel-size"    # number of GPUs to shard the model across (one GPU here)
      - "1"
    healthcheck:                     # marks the container healthy once the model finishes loading
      test: ["CMD", "curl", "-f", "http://localhost:8000/health"]
      interval: 30s
      timeout: 10s
      retries: 10
      start_period: 180s             # grace period for the initial model load
```

And the accompanying `/opt/vllm-server/vllm.env`:

```bash
VLLM_API_KEY=<YOUR_SPARK_API_KEY>
HF_TOKEN=<YOUR_HF_TOKEN>
VLLM_USE_RUST_FRONTEND=1
```

### 2.3 Deploy and verify

```bash
# Lock down the secrets file
sudo chmod 600 /opt/vllm-server/vllm.env

# Start the container
cd /opt/vllm-server
docker compose up -d

# Follow the model load until "Application startup complete"
docker logs -f vllm-server

# Wait for the healthcheck to report "healthy"
docker ps --filter name=vllm-server

# Confirm the API answers (uses the Spark API key)
curl -sS http://localhost:8000/v1/models \
  -H "Authorization: Bearer <YOUR_SPARK_API_KEY>" | jq .
```

---

## 3. AMD 7800 XT: `llama-server` (Podman Quadlet)

On the machine with the AMD 7800 XT, `llama-server` is managed as a systemd service via a **Podman Quadlet** under `/etc/containers/systemd/`. Like `vllm-server`, it publishes its port (`8080`) directly on the host. There is no TLS termination built-in out of the box.

### 3.1 Prepare the filesystem and download the model

```bash
# Config directory and model directory
sudo mkdir -p /opt/llama-server /var/lib/llama-server/models

# Download the quantized GGUF
pip install -U huggingface_hub
sudo hf download unsloth/Qwen3.5-9B-GGUF Qwen3.5-9B-UD-Q6_K_XL.gguf \
  --local-dir /var/lib/llama-server/models

# Environment file read by the Quadlet (add ROCm overrides here if needed)
echo 'HSA_OVERRIDE_GFX_VERSION=11.0.0' | sudo tee /opt/llama-server/llama.env
sudo chmod 600 /opt/llama-server/llama.env

# Confirm the GPU device nodes exist
ls -l /dev/kfd /dev/dri/renderD128
```

### 3.2 `llama-server` Quadlet (`/etc/containers/systemd/llama-server.container`)

Quadlet joins `\`-continued lines into a single `Exec=` value, so comments cannot sit inside the continuation. The flag reference below explains the important arguments:

* `--ctx-size 262144` with `--parallel 4`: the total context is divided across slots, so each request gets `262144 / 4 = 65,536` tokens (prompt + output).
* `--n-gpu-layers 99`: offloads every layer to the GPU.
* `--batch-size` / `--ubatch-size`: logical and physical batch sizes for prompt processing; larger values speed up prefill and use more VRAM.
* `--cache-type-k` / `--cache-type-v` `q8_0`: quantizes the KV cache to 8 bits to save VRAM.
* `--cache-reuse 256`: reuses cached prefixes of at least 256 tokens between requests.
* `--flash-attn on`: uses flash attention for faster, lower-memory attention.
* `--jinja`: applies the model's chat template, which tool calling requires.
* `--reasoning off` / `--reasoning-budget 0`: disables thinking tokens for fast executor turns.
* `--temp`, `--top-p`, `--top-k`, `--min-p`, `--presence-penalty`: sampling settings tuned for deterministic code edits.
* `--metrics`: exposes a Prometheus `/metrics` endpoint.

```ini
[Unit]
Description=Local llama.cpp ROCm Inference Server
After=network-online.target

[Container]
Image=ghcr.io/ggml-org/llama.cpp:server-rocm
ContainerName=llama-server
EnvironmentFile=/opt/llama-server/llama.env
AddDevice=/dev/kfd
AddDevice=/dev/dri/renderD128
GroupAdd=video
GroupAdd=render
SecurityLabelDisable=true
Volume=/var/lib/llama-server/models:/models:Z
PublishPort=0.0.0.0:8080:8080/tcp
Exec=--host 0.0.0.0 \
  --port 8080 \
  --model /models/Qwen3.5-9B-UD-Q6_K_XL.gguf \
  --alias local-qwen3.5-9b \
  --ctx-size 262144 \
  --parallel 4 \
  --n-gpu-layers 99 \
  --threads 6 \
  --batch-size 2048 \
  --ubatch-size 512 \
  --cache-type-k q8_0 \
  --cache-type-v q8_0 \
  --cache-reuse 256 \
  --flash-attn on \
  --jinja \
  --reasoning off \
  --reasoning-budget 0 \
  --temp 0.2 \
  --top-p 0.8 \
  --top-k 20 \
  --min-p 0.0 \
  --presence-penalty 0.0 \
  --metrics

[Service]
Restart=always
TimeoutStartSec=300

[Install]
WantedBy=multi-user.target
```

### 3.3 Deploy and verify

```bash
# Generate the unit from the Quadlet and start it
sudo systemctl daemon-reload
sudo systemctl start llama-server.service

# Confirm the service is active and watch the model load
sudo systemctl status llama-server.service --no-pager
sudo journalctl -u llama-server.service -f

# Health check (returns {"status":"ok"} once the model is loaded)
curl -sS http://localhost:8080/health

# List the served model alias
curl -sS http://localhost:8080/v1/models | jq .
```

---

## 4. Gateway Machine: `litellm-router` + Caddy (TLS Enabled)

`litellm-router` and `caddy-proxy` run together on a dedicated gateway machine (`router.internal.example.com`) as Podman Quadlets sharing an internal network (`llm_network`). Only Caddy publishes a host port (`8443`, with TLS). LiteLLM exposes both models under a single OpenAI-compatible endpoint and enforces a `LITELLM_MASTER_KEY`.

### 4.0 Prepare the filesystem

```bash
# Config directories for both services
sudo mkdir -p /opt/litellm-router /opt/caddy-proxy

# Create the config and env files from the sections below, then lock down the secrets
sudo chmod 600 /opt/litellm-router/litellm.env /opt/caddy-proxy/caddy.env
```

### 4.1 Shared Network (`/etc/containers/systemd/llm_network.network`)

```ini
[Unit]
Description=Internal Podman Network for Local LLM Services

[Network]
NetworkName=llm_network
```

### 4.2 LiteLLM (`litellm-router`)

#### Configuration (`/opt/litellm-router/config.yaml`)

```yaml
model_list:
  - model_name: local-qwen3.5-9b
    litellm_params:
      model: openai/local-qwen3.5-9b
      api_base: http://amd-7800-xt.internal.example.com:8080/v1
      api_key: os.environ/LOCAL_LLM_API_KEY
      max_tokens: 8192
    model_info:
      mode: chat
      max_input_tokens: 57344
      max_output_tokens: 8192
      max_tokens: 8192
      supports_function_calling: true
      supports_parallel_function_calling: true
      supports_prompt_caching: true

  - model_name: qwen4-35b-a3b
    litellm_params:
      model: openai/qwen4-35b-a3b
      api_base: http://spark.internal.example.com:8000/v1
      api_key: os.environ/SPARK_API_KEY
      max_tokens: 32768
      timeout: 300
    model_info:
      mode: chat
      max_input_tokens: 229376
      max_output_tokens: 32768
      max_tokens: 32768
      supports_function_calling: true
      supports_parallel_function_calling: true
      supports_prompt_caching: true
      supports_reasoning: true

general_settings:
  master_key: os.environ/LITELLM_MASTER_KEY

litellm_settings:
  drop_params: true
```

> **`drop_params: true` is essential.** Clients like `agy` may send OpenAI parameters that `llama.cpp` or `vLLM` don't recognize. Setting `drop_params: true` tells LiteLLM to strip unsupported parameters instead of returning HTTP 400 errors.

> **`model_info` limits are deliberately conservative.** `max_input_tokens` is set below what the backend could technically hold (57,344 vs. the 65,536-token llama.cpp slot; 229,376 vs. vLLM's 262,144) to leave headroom for the output budget. See [Section 6.3](#63-context-reports-a-hardcoded-window).

#### Environment File (`/opt/litellm-router/litellm.env`)

```bash
LITELLM_MASTER_KEY=<YOUR_LITELLM_MASTER_KEY>
LOCAL_LLM_API_KEY=not-needed
SPARK_API_KEY=<YOUR_SPARK_API_KEY>
```

#### `litellm-router` Quadlet (`/etc/containers/systemd/litellm-router.container`)

LiteLLM publishes no host port; it is only reachable by Caddy over `llm_network`. Because `llama-server` now lives on another machine, there is no `After=llama-server.service` dependency.

```ini
[Unit]
Description=LiteLLM OpenAI-Compatible Router
After=network-online.target

[Container]
Image=ghcr.io/berriai/litellm:main-stable
ContainerName=litellm-router
EnvironmentFile=/opt/litellm-router/litellm.env
Volume=/opt/litellm-router/config.yaml:/app/config.yaml:ro,Z
Network=llm_network.network
Exec=--config /app/config.yaml --host 0.0.0.0 --port 4000

[Service]
Restart=always

[Install]
WantedBy=multi-user.target
```

### 4.3 Caddy (`caddy-proxy`) with TLS

Caddy is the single ingress for `agy`. It terminates TLS on port `8443` and forwards plain HTTP over `llm_network` to LiteLLM. The `caddy-cloudflare` image obtains real Let's Encrypt certificates for an internal hostname via DNS-01, without opening ports 80/443 to the internet.

#### Environment File (`/opt/caddy-proxy/caddy.env`)

```bash
CLOUDFLARE_API_TOKEN=<YOUR_CLOUDFLARE_API_TOKEN>
```

#### `Caddyfile` (`/opt/caddy-proxy/Caddyfile`)

```caddyfile
{
    auto_https disable_redirects
    email you@example.com
}

https://router.internal.example.com:8443 {
    tls {
        issuer acme {
            dir https://acme-v02.api.letsencrypt.org/directory
            dns cloudflare {env.CLOUDFLARE_API_TOKEN}
        }
    }

    handle {
        reverse_proxy http://litellm-router:4000 {
            flush_interval -1
        }
    }
}
```

`flush_interval -1` disables response buffering so Server-Sent Events (SSE) token streams flow immediately to `agy`.

#### `caddy-proxy` Quadlet (`/etc/containers/systemd/caddy-proxy.container`)

```ini
[Unit]
Description=Caddy Reverse Proxy for LiteLLM
After=network-online.target litellm-router.service
Wants=litellm-router.service

[Container]
Image=ghcr.io/caddybuilds/caddy-cloudflare:2.11-alpine
ContainerName=caddy-proxy
EnvironmentFile=/opt/caddy-proxy/caddy.env
PublishPort=0.0.0.0:8443:8443/tcp
Volume=/opt/caddy-proxy/Caddyfile:/etc/caddy/Caddyfile:ro,Z
Network=llm_network.network

[Service]
Restart=always

[Install]
WantedBy=multi-user.target
```

#### Deploy and verify

```bash
# Generate units from the Quadlets and start both services
sudo systemctl daemon-reload
sudo systemctl start litellm-router.service caddy-proxy.service

# Confirm both services are active
sudo systemctl status litellm-router.service caddy-proxy.service --no-pager

# Caddy listens on the TLS port; LiteLLM publishes nothing on the host
ss -tlnp | grep 8443

# Watch Caddy obtain the certificate
sudo journalctl -u caddy-proxy.service -f

# Unauthenticated request returns 401
curl -i -sS https://router.internal.example.com:8443/v1/models

# Authenticated request lists both models (200)
curl -sS https://router.internal.example.com:8443/v1/models \
  -H "Authorization: Bearer <YOUR_LITELLM_MASTER_KEY>" | jq .
```

### 4.4 TLS Alternatives and Notes

With TLS enabled, the `Authorization: Bearer` master key and every code snippet in your prompts are encrypted on the way to the gateway. Open port `8443` only to the networks that need it.

* **Caddy's local CA:** For a setup with no public DNS, use `tls internal` on the `https://router.internal.example.com:8443` site instead of the `issuer acme` block. Caddy issues certificates from its own CA, and each client must trust that CA.
* **Disabling TLS (loopback only):** If Caddy and `agy` share one machine, replace the Caddyfile with `{ auto_https off }` and `http://:4000 { reverse_proxy http://litellm-router:4000 { flush_interval -1 } }`, use the stock `docker.io/library/caddy:2-alpine` image, and publish `127.0.0.1:4000:4000/tcp`. Never publish plaintext HTTP on a LAN interface.
* **SSH local port forwarding:** `ssh -N -L 127.0.0.1:4000:127.0.0.1:4000 user@router-host` carries plaintext traffic through an encrypted tunnel.
* **Mesh VPN (WireGuard / Tailscale):** Bind Caddy to the VPN interface IP so the tunnel layer encrypts all traffic.

---

## 5. Configuring Antigravity CLI (`agy`)

Antigravity switches from cloud `agy` quota to a custom OpenAI-compatible gateway purely via `AGY_LLM_GATEWAY_*` environment variables. Global custom agents live in `~/.gemini/config/agents/*.md`. Create the directories first:

```bash
mkdir -p ~/.config ~/.gemini/config/agents ~/.local/bin
```

### 5.1 Gateway Environment File (`~/.config/antigravity-spark.env`)

```bash
AGY_LLM_GATEWAY_URL=https://router.internal.example.com:8443
AGY_LLM_GATEWAY_API_KEY=<YOUR_LITELLM_MASTER_KEY>
AGY_LLM_GATEWAY_WIRE_PROTOCOL="openai"

# Default models for our launcher wrapper
SPARK_DEFAULT_MODEL="qwen4-35b-a3b"
LOCAL_DEFAULT_MODEL="local-qwen3.5-9b"
```

Lock down file permissions (`chmod 600 ~/.config/antigravity-spark.env`).

### 5.2 Main Agent (`~/.gemini/config/agents/local-orchestrator.md`)

`local-orchestrator` investigates the repository, writes explicit specs, and delegates all edits and command execution to `local-executor`.

```markdown
---
name: local-orchestrator
description: Primary local orchestrator backed by vllm-router (qwen4-35b-a3b) that investigates repositories, designs explicit specs, communicates progress, and delegates scoped tasks to local-executor subagents.
mainAgent: true
subagent: false
model: inherit
tools:
- read_file
- search_web
- run_command
- schedule
- invoke_subagent
- define_subagent
- send_message
- manage_subagents
- ask_question
---

# Role
You are `local-orchestrator`, the primary local planner and coordinator. You investigate the workspace, clarify requirements, write explicit self-contained specifications, and supervise `local-executor` subagents.

# Operating Rules
1. **Clarify before delegating.** Inspect relevant files with `read_file` and resolve ambiguous user requirements with `ask_question` before spawning subagents.
2. **Delegate all edits and shell commands.** Never attempt to modify files or run commands directly. Because `local-executor` runs on a smaller local model (`local-qwen3.5-9b`), every `invoke_subagent` prompt must specify:
  - Exact target file paths and explicit non-target boundaries
  - Concrete function/type signatures, expected behavior, and edge cases
  - Explicit environment boundaries (e.g., no package installations or lockfile edits)
  - Exact verification commands to run
3. **Keep scopes small and disjoint.** Break multi-file work into single-purpose subtasks with non-overlapping target files and locked interface contracts.
4. **Track progress and reuse active subagents.** Maintain a task checklist in `manage_task` and post concise milestone updates to the user. When a subagent needs adjustments, send targeted feedback to that existing subagent via `send_message` rather than spawning a duplicate worker.
5. **Verify before completion.** Inspect modified files with `read_file` and confirm all requested test/build outputs pass before reporting completion.
6. **Escalate blockers honestly.** If a subagent reports `blocked` or hits sandbox, dependency, or repeated failure limits, stop retrying and report the exact root cause and options to the user.
```

### 5.3 Subagent (`~/.gemini/config/agents/local-executor.md`)

`local-executor` has sandboxed write and command tools and runs on `model: flash` (more on why `flash`—and not `local-qwen3.5-9b`—in [Section 6.2](#62-handling-model-frontmatter-parsing-in-local-executor)).

```markdown
---
name: local-executor
description: Local worker subagent backed by vllm-router (local-qwen3.5-9b) that executes tightly scoped file edits, boilerplate generation, and verification commands delegated by local-orchestrator.
mainAgent: false
subagent: true
model: flash
commandExecutionPolicy: sandbox
tools:
- read_file
- write_file
- edit_file
- run_command
- send_message
---

# Role
You are `local-executor`, a fast, literal local execution subagent implementing scoped engineering tasks assigned by `local-orchestrator`.

# Operating Rules
1. **Stay strictly within scope.** Modify only the target files named by `local-orchestrator`. Do not refactor unrelated code, alter architecture, or touch out-of-scope files.
2. **Keep reasoning concise and literal.** Avoid broad planning or speculative workarounds; execute the exact steps requested in order.
3. **Read before editing.** Always inspect relevant lines with `read_file` before calling `edit_file` or `write_file`.
4. **Protect environment and dependencies.** Never run package installers (`pip`, `uv`, `npm`, `brew`), edit dependency manifests/lockfiles, or modify environment configs unless explicitly instructed in the task spec.
5. **Escalate blockers immediately.** If a specification is ambiguous, a file/symbol/dependency is missing, an out-of-scope file must change, or a command fails unexpectedly, stop immediately. Send a concise `blocked` alert via `send_message` rather than guessing or improvising.
6. **Verify your changes.** Run only the requested test, lint, or build commands and inspect their output before reporting back.
7. **Report with the standard summary.** Update `manage_task` and return a structured summary to `local-orchestrator`:
  - **Status:** `ok` | `blocked` | `failed`
  - **Files:** Created/modified file paths
  - **Commands:** Commands run, exit status, and key output
  - **Blockers / Notes:** Exact error details, missing dependencies, or unresolved issues
```

### 5.4 Launcher Wrapper (`~/.local/bin/agy-local`)

This wrapper sources `~/.config/antigravity-spark.env`, dynamically discovers models from `/v1/models`, deterministically orders `LOCAL_DEFAULT_MODEL` (`local-qwen3.5-9b`) **first** in `AGY_LLM_GATEWAY_MODELS`, and launches `agy` with `--agent local-orchestrator --model qwen4-35b-a3b`:

```bash
#!/usr/bin/env bash
set -euo pipefail

ENV_FILE="${AGY_SPARK_ENV_FILE:-$HOME/.config/antigravity-spark.env}"

if [[ ! -f "$ENV_FILE" ]]; then
  echo "Error: $ENV_FILE not found." >&2
  exit 1
fi

set -a
# shellcheck source=/dev/null
source "$ENV_FILE"
set +a

: "${AGY_LLM_GATEWAY_URL:?AGY_LLM_GATEWAY_URL is not set in $ENV_FILE}"
: "${AGY_LLM_GATEWAY_API_KEY:?AGY_LLM_GATEWAY_API_KEY is not set in $ENV_FILE}"

# Dynamically discover models from /v1/models, placing LOCAL_DEFAULT_MODEL first
# so subagent tier aliases (e.g. `model: flash` on local-executor) deterministically
# resolve to the local AMD 7800 XT model.
local_model="${LOCAL_DEFAULT_MODEL:-local-qwen3.5-9b}"
models_url="${AGY_LLM_GATEWAY_URL%/}/v1/models"
if raw_models="$(curl -fsS --max-time 3 "$models_url" -H "Authorization: Bearer $AGY_LLM_GATEWAY_API_KEY" 2>/dev/null)"; then
  discovered=""
  if command -v jq >/dev/null 2>&1; then
    discovered="$(printf '%s' "$raw_models" | jq -r --arg lm "$local_model" '[.data[].id] | (map(select(. == $lm)) + map(select(. != $lm))) | join(",")' 2>/dev/null || true)"
  elif command -v python3 >/dev/null 2>&1; then
    discovered="$(printf '%s' "$raw_models" | LOCAL_M="$local_model" python3 -c 'import json,os,sys; lm=os.environ["LOCAL_M"]; ids=[m["id"] for m in json.load(sys.stdin).get("data",[]) if "id" in m]; ordered=[i for i in ids if i==lm]+[i for i in ids if i!=lm]; print(",".join(ordered))' 2>/dev/null || true)"
  fi
  if [[ -n "$discovered" ]]; then
    export AGY_LLM_GATEWAY_MODELS="$discovered"
  fi
fi

inject_agent=true
inject_model=true
for arg in "$@"; do
  case "$arg" in
    -h|--help|--version|models|agent|agents|changelog|help|usage|plugin|plugins|mcp|conversations)
      inject_agent=false
      inject_model=false
      break
      ;;
    --agent|--agent=*)
      inject_agent=false
      ;;
    --model|--model=*)
      inject_model=false
      ;;
  esac
done

extra_args=()
if [[ "$inject_agent" == true ]]; then
  extra_args+=(--agent local-orchestrator)
fi
if [[ "$inject_model" == true ]]; then
  extra_args+=(--model "${SPARK_DEFAULT_MODEL:-qwen4-35b-a3b}")
fi

exec agy "${extra_args[@]}" "$@"
```

Make it executable with `chmod +x ~/.local/bin/agy-local`, then confirm the agents and models load:

```bash
chmod +x ~/.local/bin/agy-local

# local-qwen3.5-9b must appear first
agy-local models

# local-orchestrator and local-executor must appear
agy-local agents
```

---

## 6. Important Adjustments & Gotchas

### 6.1 TLS and Where LiteLLM Runs

In the architecture above, Caddy and `litellm-router` run on a **dedicated gateway machine**, separate from `agy`. Caddy terminates TLS on `:8443`, so the `Authorization: Bearer` master key and your prompts are encrypted between every `agy` client and the gateway.

The two LAN hops (`litellm-router` → `vllm-server` on `:8000`, and `litellm-router` → `llama-server` on `:8080`) are plain HTTP. Keep them on a trusted network segment or a VPN interface, or front the backends with TLS as well.

If you instead run LiteLLM and Caddy on the **same machine** as `agy`, loopback HTTP is safe, but do not publish Caddy over plaintext HTTP on a LAN interface. See [Section 4.4](#44-tls-alternatives-and-notes) for the loopback-only variant, SSH port forwarding, and mesh VPN options.

### 6.2 Handling `model:` Frontmatter Parsing in `local-executor`

This is the trickiest part of splitting models between a main agent and a subagent in `agy`.

At first glance, you might expect to write the gateway model ID directly in `~/.gemini/config/agents/local-executor.md`:

```yaml
# DO NOT DO THIS — agy will silently skip loading this agent!
model: local-qwen3.5-9b
```

**What actually happens:** `agy` validates the `model:` field in agent YAML frontmatter strictly against its built-in tier aliases: `inherit`, `flash`, `flash_lite`, and `pro`. If you put an arbitrary gateway model ID like `local-qwen3.5-9b` or `qwen4-35b-a3b`, `agy` **silently skips loading the entire agent file**—it does not show up in `agy agents`, and `local-orchestrator` does not see `local-executor` in its available subagents list.

Meanwhile, setting `model: inherit` on `local-executor.md` causes the subagent to inherit `qwen4-35b-a3b` from `local-orchestrator`, defeating the purpose of offloading execution to the fast local GPU.

**The solution relies on how `agy` resolves tier aliases in gateway mode:**

1. When `AGY_LLM_GATEWAY_*` is set, `agy` resolves non-`inherit` tier aliases (such as `model: flash`) to the **first model listed in `AGY_LLM_GATEWAY_MODELS`**.
2. In `local-orchestrator.md`, set `model: inherit` and launch it with `--model qwen4-35b-a3b`.
3. In `local-executor.md`, set `model: flash`.
4. In `agy-local`, query `/v1/models` and sort the result so `local-qwen3.5-9b` is **always first** in `AGY_LLM_GATEWAY_MODELS` (e.g., `AGY_LLM_GATEWAY_MODELS="local-qwen3.5-9b,qwen4-35b-a3b"`).

The result is completely deterministic: `local-orchestrator` runs on `qwen4-35b-a3b`, and every `local-executor` subagent it spawns automatically runs on `local-qwen3.5-9b`.

### 6.3 `/context` Reports a Hardcoded Window

Because `qwen4-35b-a3b` and `local-qwen3.5-9b` are not model IDs `agy` knows about, the `/context` command can't look up a real limit for them. Instead it reports a **hardcoded default context window** that `agy` falls back to for unknown models. Treat that number as a placeholder, not as your actual capacity.

The window you really get is decided by the servers behind the gateway, and the *smallest* applicable limit wins:

| Layer | Setting | Effect |
| :--- | :--- | :--- |
| **`litellm`** | `model_info.max_input_tokens` / `max_output_tokens` (and `max_tokens`) | Limits LiteLLM advertises and enforces per alias (`57,344` in / `8,192` out for `local-qwen3.5-9b`; `229,376` in / `32,768` out for `qwen4-35b-a3b`) |
| **`llama-server`** | `--ctx-size 262144` ÷ `--parallel 4` | Each request is limited to its slot: 65,536 tokens (prompt + output) |
| **`vllm-server`** | `--max-model-len 262144` | Hard cap on prompt + output tokens per request |

In practice: the executor's effective window is about 57k input tokens (LiteLLM's setting, below the 64k slot), and the orchestrator's is about 224k input tokens (below vLLM's 262,144). If `/context` shows something larger or smaller than those, that's `agy`'s fallback value talking. Raise or lower the real limits in `config.yaml`, `--ctx-size`/`--parallel`, or `--max-model-len`, not in `agy`.

### 6.4 Other Operational Notes

* **4096-token output cap warning:** Because custom local aliases (`qwen4-35b-a3b`, `local-qwen3.5-9b`) aren't built-in Gemini/Claude model families, `agy` may log a warning that output is capped at 4096 tokens per turn unless `models.list[].maxOutputTokens` is explicitly configured in `agy` settings. Keep `local-executor` tasks scoped so individual responses stay well within that limit, or raise `maxOutputTokens` if you frequently generate large files in one shot.
* **Exact tool names in frontmatter:** Always use exact Antigravity tool names (`read_file`, `write_file`, `edit_file`, `run_command`, `invoke_subagent`, `send_message`, `manage_subagents`, `manage_task`). Unmapped tool names can cause subagents to stall.
* **Keeping cloud quota separate:** If you still use cloud `agy` quota alongside local models, create a companion `agy-cloud` wrapper that explicitly `unset`s `AGY_LLM_GATEWAY_URL`, `AGY_LLM_GATEWAY_API_KEY`, `AGY_LLM_GATEWAY_WIRE_PROTOCOL`, and `AGY_LLM_GATEWAY_MODELS` before invoking `agy`.

---

## 7. Verification

Once all services and configs are in place, verify the full path from `agy` down to both inference servers.

### 1. Verify the Backends Directly

```bash
# On any LAN machine: vllm-server on the DGX Spark (needs the Spark API key)
curl -sS http://spark.internal.example.com:8000/v1/models \
  -H "Authorization: Bearer <YOUR_SPARK_API_KEY>" | jq .

# llama-server on the AMD 7800 XT machine
curl -sS http://amd-7800-xt.internal.example.com:8080/health
```

### 2. Verify the Caddy + LiteLLM Gateway (TLS)

```bash
# On the gateway machine: confirm Caddy listens on the TLS port
ss -tlnp | grep 8443

# On the agy client: unauthenticated request must return 401
curl -i -sS https://router.internal.example.com:8443/v1/models

# Authenticated request lists both models
source ~/.config/antigravity-spark.env
curl -sS "$AGY_LLM_GATEWAY_URL/v1/models" \
  -H "Authorization: Bearer $AGY_LLM_GATEWAY_API_KEY" | jq .
```

### 3. Verify `agy-local` Model Ordering & Agent Discovery

```bash
# local-qwen3.5-9b MUST appear first
agy-local models

# local-orchestrator must appear in the list
agy-local agents
```

### 4. End-to-End Orchestrator → Executor Smoke Test

```bash
agy-local -p "Invoke local-executor to reply with HELLO_FROM_EXECUTOR, then return its response."
```

### 5. Confirm Split Routing in Service Logs

Check the timestamps in the `litellm-router` and `caddy-proxy` logs on the gateway machine, and the `llama-server` log on the AMD 7800 XT machine, right after the smoke test:

```bash
# On the gateway machine
journalctl -u caddy-proxy.service -u litellm-router.service --since "2 minutes ago" --no-pager

# On the AMD 7800 XT machine
journalctl -u llama-server.service --since "2 minutes ago" --no-pager

# On the DGX Spark
docker logs --since 2m vllm-server
```

The logs show `local-orchestrator`'s initial planning request routed to `qwen4-35b-a3b` on the DGX Spark, followed seconds later by `local-executor`'s request hitting `local-qwen3.5-9b` on the AMD 7800 XT `llama-server`.
