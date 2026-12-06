---
layout: post
title:  "Self-hosted agents using Antigravity, vLLM (qwen4), llama.cpp (qwen3.5), and LiteLLM"
date:   2026-12-04 18:00:00 -0800
categories: ai llm antigravity vllm llamacpp litellm fedora homelab
description: "How to run Antigravity CLI v1.5.24 (agy) with a hybrid local-model architecture using vLLM (Qwen4) on DGX Spark, llama-server (Qwen3.5) on an AMD 7800 XT, and a LiteLLM + Caddy gateway on the agy client—plus TLS, /context, and subagent frontmatter gotchas."
mermaid: true
---

The usefulness of agentic development cannot be overstated. From 18-year old vulnerabilities in [network boot code](https://thehackernews.com/2026/12/google-and-anthropic-ai-found-18-year.html) to mathematical [conjectures (potentially) turned proof](https://www.scientificamerican.com/article/anthropic-mathematician-claims-to-prove-riemann-hypothesis-most-famous-problem-in-all-of-math/), AI agents are proving their worth in a wide range of applications.

The relative ease of interacting with an LLM model belies the complexity of the tooling required to develop them, and make them useful. In this post, we will discuss the latter.

## 0. Primer on harnesses and the antigravity CLI

Feel free to skip to [why self-hosted models](#why-self-hosted-models) if you're already familiar with harnesses or the [`Google Antigravity CLI`](https://antigravity.google/product/antigravity-cli) (`agy`).

For additional reading on `agy`, you might find it helpful to consult:
1. `agy`'s [asynchronous execution model](https://antigravity.google/docs/subagents/?tab=cli)
2. The [`/agents`](https://antigravity.google/docs/cli/commands/agents/) command
3. [How AI agents work](https://antigravity.google/docs/learn/how-agents-work/)
4. `agy`'s built-in [`Orchestrator`](https://antigravity.google/docs/models/#orchestrator) model (available on Google AI Pro and AI Ultra plans)

### 0.1 The 50,000 foot view of a harness

In AI systems, a harness is the runtime wrapper and control plane that surrounds a model to turn raw inference into reliable execution. Rather than letting a model operate in isolation, the harness manages context assembly, tool routing, memory state, guardrails, retries, and sandboxing across each turn or loop. It acts as the operational boundary between probabilistic model outputs and deterministic software behavior, making complex workflows observable, testable, and safe to run in production.

Harnesses are distinct from base models in several key ways: they are responsible for *orchestration* rather than *inference*, they enforce *consistency* rather than generating free-form text, and they introduce *engineering controls* (like guardrails, retries, and validation) that are absent from the raw model weights. While a model answers a prompt, a harness executes a reliable workflow.

In agentic development, a running harness process inherits permissions from the user who invokes it. These include host networking privileges, filesystem access, and the ability to execute arbitrary commands. Some harnesses, like the `agy`, are designed to enforce guardrails on subprocesses, intending to operate using a subset of the invoking user's permissions. The LLMs (large language models) themselves typically are not immediately aware of these guardrails, nor do LLM servers usually have the ability to invoke arbitrary commands. Cyberattacks by so-called [rogue AI agents](https://en.wikipedia.org/wiki/2026_cyberattacks_by_rogue_OpenAI_agents) are not chance occurrences, but rather a result of human decisions that resulted in harnesses having excessive autonomy.

### 0.2 Making the harness work for you



## Why self-hosted models?

Running coding agents like [Google Antigravity CLI](https://antigravity.google/product/antigravity-cli) (`agy`) against cloud APIs is convenient, but there are plenty of reasons to run a local stack instead: to keep homelab repos private on your own hardware, to avoid cloud quota limits during long refactoring sessions, or to simply have your local GPUs earn their keep.

For local development, a single model is rarely the answer: large MoE ([Mixture of Experts](https://huggingface.co/blog/moe)) or 30B+ (30 billion+) parameter models are great at planning, architecture, and reviewing diffs, but require large amounts of unified memory and have comparatively slower throughput. Smaller 9B parameter models running directly on a workstation GPU can chew through scoped file edits and shell commands at 50+ tokens/second, but are limited to smaller context windows. The solution is to use different models for different tasks.

In this post, I'll walk through how to run `agy` with a split orchestrator/executor local architecture spread over three machines:

* **[`vllm-server`](https://vllm.ai/) on a NVIDIA DGX Spark** (128GB unified memory) serving [**Qwen4**](https://vllm.ai/blog/2026-12-04-qwen4-35b-a3b) ([`Qwen/Qwen4-35B-A3B-FP8`](https://huggingface.co/Qwen/Qwen4-35B-A3B)) for planning and orchestration, listening directly on host port `8000` (no reverse proxy).
* **[`llama-server`](https://llama-cpp.com/) on the AMD 7800 XT machine** (16 GB VRAM) serving [**Qwen3.5**](https://qwen.ai/blog?id=qwen3.5&) ([`Qwen3.5-9B-UD-Q6_K_XL.gguf`](https://huggingface.co/unsloth/Qwen3.5-9B-GGUF)) for subagent execution, listening directly on host port `8080` (no reverse proxy).
* **[`litellm-router`](https://www.litellm.ai/) and [Caddy](https://caddyserver.com/) on the `agy` client machine** unifying both backends behind a single OpenAI-compatible gateway on `localhost:4000`. Caddy runs with TLS disabled by default; I'll show how to enable it.

Along the way, we'll cover some important adjustments you'll likely run into: **enabling TLS** on Caddy, why **`/context` shows a number that isn't your real context window**, a subtle **`model:` frontmatter parsing quirk** in `agy` subagent configs, and options to consider when available VRAM becomes a concern.

---

## 1. Architecture Overview

```mermaid
flowchart LR
    subgraph Client["agy Client Machine (localhost)"]
        direction TB
        ORCH["agy: local-orchestrator\n(--model qwen4-35b-a3b)"]
        EXEC["agy: local-executor\n(model: flash -> local-qwen3.5-9b)"]
        CADDY["caddy-proxy\n127.0.0.1:4000 (HTTP, TLS disabled)"]
        ROUTER["litellm-router\nlitellm-router:4000 (Bearer Auth)"]

        ORCH -- "invoke_subagent" --> EXEC
        ORCH -- "OpenAI API" --> CADDY
        EXEC -- "OpenAI API" --> CADDY
        CADDY -- "Internal Podman HTTP\n(llm_network)" --> ROUTER
    end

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
| **`litellm-router`** | `agy` client (`localhost`) | Podman Quadlet | Exposes both aliases | OpenAI-compatible gateway enforcing Bearer auth; reachable only through Caddy on the internal `llm_network` |
| **`caddy-proxy`** | `agy` client (`localhost`) | Podman Quadlet | — | Ingress for LiteLLM on `127.0.0.1:4000`; TLS disabled by default (see [Section 4.4](#44-enabling-tls-on-caddy)) |
| **`agy` + `agy-local`** | `agy` client (`localhost`) | Native CLI | `local-orchestrator` + `local-executor` | Plans on `qwen4-35b-a3b`, delegates scoped edits/commands to `local-qwen3.5-9b` |

---

## 2. DGX Spark: `vllm-server`

On the DGX Spark, `vllm-server` runs inside Docker and publishes host port `8000` directly. There is no TLS termination built-in out of the box.

### `vllm-server` (`docker-compose.yml`)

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
    ipc: host
    ulimits:
      memlock: -1
      stack: 67108864
    shm_size: "64g"
    env_file:
      - ./vllm.env
    ports:
      - "8000:8000"
    volumes:
      - "/var/lib/vllm-server/huggingface:/root/.cache/huggingface"
    command:
      - "--model"
      - "Qwen/Qwen4-35B-A3B-FP8"
      - "--served-model-name"
      - "qwen4-35b-a3b"
      - "--host"
      - "0.0.0.0"
      - "--port"
      - "8000"
      - "--trust-remote-code"
      - "--max-model-len"
      - "262144"
      - "--gpu-memory-utilization"
      - "0.75"
      - "--kv-cache-dtype"
      - "fp8"
      - "--dtype"
      - "auto"
      - "--disable-flashinfer-autotune"
      - "--max-num-seqs"
      - "2"
      - "--max-num-batched-tokens"
      - "8192"
      - "--enable-prefix-caching"
      - "--enable-chunked-prefill"
      - "--enable-auto-tool-choice"
      - "--tool-call-parser"
      - "qwen4"
      - "--reasoning-parser"
      - "qwen4"
      - "--tensor-parallel-size"
      - "1"
    healthcheck:
      test: ["CMD", "curl", "-f", "http://localhost:8000/health"]
      interval: 30s
      timeout: 10s
      retries: 10
      start_period: 180s
```

And the accompanying `vllm.env` (locked down with `chmod 600`):

```bash
VLLM_API_KEY=<YOUR_SPARK_API_KEY>
HF_TOKEN=<YOUR_HF_TOKEN>
VLLM_USE_RUST_FRONTEND=1
```

---

## 3. AMD 7800 XT: `llama-server` (Podman Quadlet)

On the machine with the AMD 7800 XT, `llama-server` is managed as a systemd service via a **Podman Quadlet** under `/etc/containers/systemd/`. Like `vllm-server`, it publishes its port (`8080`) directly on the host. There is no TLS termination built-in out of the box.

### `llama-server` Quadlet (`/etc/containers/systemd/llama-server.container`)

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
Exec=--host 0.0.0.0 --port 8080 --model /models/Qwen3.5-9B-UD-Q6_K_XL.gguf --alias local-qwen3.5-9b --ctx-size 262144 --parallel 4 --n-gpu-layers 99 --threads 6 --batch-size 2048 --ubatch-size 512 --cache-type-k q8_0 --cache-type-v q8_0 --cache-reuse 256 --flash-attn on --jinja --reasoning off --reasoning-budget 0 --temp 0.2 --top-p 0.8 --top-k 20 --min-p 0.0 --presence-penalty 0.0 --metrics

[Service]
Restart=always
TimeoutStartSec=300

[Install]
WantedBy=multi-user.target
```

Reload systemd and start the service:

```bash
sudo systemctl daemon-reload
sudo systemctl start llama-server.service
```

---

## 4. `agy` Client Machine: `litellm-router` + Caddy

`litellm-router` and `caddy-proxy` both run on the same machine as `agy`, as Podman Quadlets sharing an internal network (`llm_network`). Only Caddy publishes a host port, and only on loopback (`127.0.0.1:4000`). LiteLLM exposes both models under a single OpenAI-compatible endpoint and enforces a local `LITELLM_MASTER_KEY`.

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

### 4.3 Caddy (`caddy-proxy`), TLS Disabled

Caddy is the single ingress for `agy`. With TLS disabled it simply forwards plain HTTP from `127.0.0.1:4000` to LiteLLM.

#### `Caddyfile` (`/opt/caddy-proxy/Caddyfile`)

```caddyfile
{
    auto_https off
}

http://:4000 {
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
Image=docker.io/library/caddy:2-alpine
ContainerName=caddy-proxy
PublishPort=127.0.0.1:4000:4000/tcp
Volume=/opt/caddy-proxy/Caddyfile:/etc/caddy/Caddyfile:ro,Z
Network=llm_network.network

[Service]
Restart=always

[Install]
WantedBy=multi-user.target
```

Reload systemd and start both services:

```bash
sudo systemctl daemon-reload
sudo systemctl start litellm-router.service caddy-proxy.service
```

### 4.4 Enabling TLS on Caddy

Loopback HTTP is safe while Caddy only listens on `127.0.0.1`: traffic never leaves the host. Enable TLS if you expose Caddy on a LAN interface so other machines can share the gateway—otherwise your `Authorization: Bearer` master key and every code snippet in your prompts would cross the network in the clear.

1. **Switch to a TLS-capable Caddy build.** Use the Cloudflare DNS plugin image (`ghcr.io/caddybuilds/caddy-cloudflare:2.11-alpine`) to get real Let's Encrypt certificates for an internal hostname via DNS-01, without opening ports 80/443 to the internet. Put the token in `/opt/caddy-proxy/caddy.env` (`chmod 600`):

   ```bash
   CLOUDFLARE_API_TOKEN=<YOUR_CLOUDFLARE_API_TOKEN>
   ```

2. **Replace the `Caddyfile`**: remove `auto_https off` and give the site a real HTTPS address:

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

   (For a single-machine setup with no public DNS, `tls internal` on a `https://localhost:8443` site uses Caddy's local CA instead; you'll need to trust that CA on the client.)

3. **Update the Quadlet**: switch the image, load the token, and publish the TLS port instead of `4000`:

   ```ini
   Image=ghcr.io/caddybuilds/caddy-cloudflare:2.11-alpine
   EnvironmentFile=/opt/caddy-proxy/caddy.env
   PublishPort=0.0.0.0:8443:8443/tcp
   ```

4. **Point `agy` at the HTTPS endpoint** in `~/.config/antigravity-spark.env`:

   ```bash
   AGY_LLM_GATEWAY_URL=https://router.internal.example.com:8443
   ```

If you don't want to manage DNS-01 certificates, two clean alternatives are:
* **SSH local port forwarding**: `ssh -N -L 127.0.0.1:4000:127.0.0.1:4000 user@router-host`, keeping `AGY_LLM_GATEWAY_URL=http://127.0.0.1:4000`.
* **Mesh VPN (WireGuard / Tailscale)**: Bind Caddy to the VPN interface IP so all traffic is encrypted at the tunnel layer.

---

## 5. Configuring Antigravity CLI (`agy`)

Antigravity switches from cloud `agy` quota to a custom OpenAI-compatible gateway purely via `AGY_LLM_GATEWAY_*` environment variables. Global custom agents live in `~/.gemini/config/agents/*.md`.

### 5.1 Gateway Environment File (`~/.config/antigravity-spark.env`)

```bash
AGY_LLM_GATEWAY_URL=http://127.0.0.1:4000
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

Make it executable with `chmod +x ~/.local/bin/agy-local`.

---

## 6. Important Adjustments & Gotchas

### 6.1 TLS and Where LiteLLM Runs

In the architecture above, Caddy and `litellm-router` run on the **same machine** as `agy`, and Caddy binds strictly to `127.0.0.1:4000`. Loopback HTTP is safe here because traffic never leaves the host, which is why TLS is disabled by default.

The two LAN hops (`litellm-router` → `vllm-server` on `:8000`, and `litellm-router` → `llama-server` on `:8080`) are plain HTTP. Keep them on a trusted network segment or a VPN interface.

If you instead run LiteLLM and Caddy on a **different machine** from `agy` (for example, hosting them centrally on a homelab server so multiple laptops can share one gateway), **do not** publish Caddy over plaintext HTTP on a LAN interface. Follow [Section 4.4](#44-enabling-tls-on-caddy) to enable TLS, or use SSH port forwarding / a mesh VPN.

### 6.2 Handling `model:` Frontmatter Parsing in `local-executor`

This is the trickiest part of splitting models between a main agent and a subagent in `agy`.

At first glance, you might expect to write the gateway model ID directly in `~/.gemini/config/agents/local-executor.md`:

```yaml
# DO NOT DO THIS — agy will silently skip loading this agent!
model: local-qwen3.5-9b
```

**What actually happens:** `agy` validates the `model:` field in agent YAML frontmatter strictly against its built-in tier aliases: `inherit`, `flash`, `flash_lite`, and `pro`. If you put an arbitrary gateway model ID like `local-qwen3.5-9b` or `qwen4-35b-a3b`, `agy` **silently skips loading the entire agent file**—it won't show up in `agy agents`, and `local-orchestrator` won't see `local-executor` in its available subagents list.

Meanwhile, setting `model: inherit` on `local-executor.md` would cause the subagent to inherit `qwen4-35b-a3b` from `local-orchestrator`, defeating the purpose of offloading execution to the fast local GPU.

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

### 2. Verify the Caddy + LiteLLM Gateway on the `agy` Client

```bash
# Confirm loopback-only bind (Caddy)
ss -tlnp | grep 4000

# Unauthenticated request must return 401
curl -i -sS http://127.0.0.1:4000/v1/models

# Authenticated request lists both models
source ~/.config/antigravity-spark.env
curl -sS http://127.0.0.1:4000/v1/models \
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

Check the timestamps in the `litellm-router` and `caddy-proxy` logs on the `agy` client, and the `llama-server` log on the AMD 7800 XT machine, right after the smoke test:

```bash
# On the agy client
journalctl -u caddy-proxy.service -u litellm-router.service --since "2 minutes ago" --no-pager

# On the AMD 7800 XT machine
journalctl -u llama-server.service --since "2 minutes ago" --no-pager

# On the DGX Spark
docker logs --since 2m vllm-server
```

You should see `local-orchestrator`'s initial planning request routed to `qwen4-35b-a3b` on the DGX Spark, followed seconds later by `local-executor`'s request hitting `local-qwen3.5-9b` on the AMD 7800 XT `llama-server`.
