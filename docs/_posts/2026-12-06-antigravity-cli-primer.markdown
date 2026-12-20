---
layout: post
title:  "A Primer on Agent Harnesses and the Antigravity CLI"
date:   2026-12-06 17:00:00 -0800
tags: [ai, llm, antigravity, agents, cli]
description: "An introduction to AI agent harnesses, context windows, sandboxing, auditing, and practical configuration tips for Google Antigravity CLI (agy)."
mermaid: false
asciinema: true
---

The usefulness of agentic development cannot be overstated. From 18-year old vulnerabilities in [network boot code](https://thehackernews.com/2026/12/google-and-anthropic-ai-found-18-year.html) to mathematical [conjectures (potentially) turned proof](https://www.scientificamerican.com/article/anthropic-mathematician-claims-to-prove-riemann-hypothesis-most-famous-problem-in-all-of-math/), AI agents are proving their worth in a wide range of applications.

The relative ease of interacting with an LLM model belies the complexity of the tooling required to develop them and make them useful. This post discusses the latter.

<details class="transcript-details"><summary>Text summary of terminal recording</summary><p>An Antigravity CLI 1.5.25 session in plan mode. The user enters <code>/plan</code> asking for usability improvements to a local token-watcher project. The agent thinks, spawns a subagent, explores the repository files (README, plugin configuration, main Go sources) and reports the structure it found before drafting an implementation plan.</p></details>

## 1. The 50,000 foot view of a harness

In AI systems, a harness is the runtime wrapper and control plane that surrounds a model to turn raw inference into reliable execution. Rather than letting a model operate in isolation, the harness manages context assembly, tool routing, memory state, guardrails, retries, and sandboxing across each turn or loop. It acts as the operational boundary between probabilistic model outputs and deterministic software behavior, making complex workflows observable, testable, and safe to run in production.

Harnesses are distinct from base models in several key ways: they are responsible for *orchestration* rather than *inference*, they enforce *consistency* rather than generating free-form text, and they introduce *engineering controls* (like guardrails, retries, and validation) that are absent from the raw model weights. While a model answers a prompt, a harness executes a reliable workflow.

In agentic development, a running harness process inherits permissions from the user who invokes it. These include host networking privileges, filesystem access, and the ability to execute arbitrary commands. Some harnesses, such as `agy`, are designed to enforce guardrails on subprocesses, and attempt to operate using a subset of the invoking user's permissions. The LLMs (large language models) themselves typically are not immediately aware of these guardrails, nor do LLM servers usually have the ability to invoke arbitrary commands. Cyberattacks by so-called [rogue AI agents](https://en.wikipedia.org/wiki/2026_cyberattacks_by_rogue_OpenAI_agents) are less chance occurrences, and more a result of human decisions that lead to unmonitored agent autonomy.

## 2. Making the harness work for you

### Context windows

A [context window](https://platform.claude.com/docs/en/build-with-claude/context-windows) is the fixed token budget a model can attend to in a single request. It holds everything the model "knows" at that moment: the system prompt, tool schemas, the conversation so far, file contents the agent reads, command output, and the tokens the model is about to generate. When the window fills, the harness must truncate or summarize older turns, and the agent starts to forget earlier instructions and decisions. Large windows are not free either: longer prompts mean slower prefill and more KV-cache memory on the GPU. Keeping tasks scoped, reading only the files that matter, and starting fresh conversations for unrelated work keeps the agent sharp.

<details class="transcript-details"><summary>Text summary of terminal recording</summary><p>An Antigravity CLI session in plan mode. The user asks for an Ansible playbook with a role that configures a DGX Spark to host an OpenAI-compatible server for the CLI. The agent inspects the homelab repository, spawns a subagent and explores existing Ansible conventions; the recording demonstrates how the context window fills as files are read.</p></details>

Two solutions to a growing context window are *segmentation* or *compaction*, where segmentation reduces a large problem into smaller subproblems, and compaction reframes the existing context into a more concise form. Segmentation is achieved by spawning subagents for smaller concise problems like file edits, or code generation. Compaction is automatically triggered at around *256k* tokens by antigravity, but can be explicitly initiated as well.

![Antigravity CLI terminal showing /compact summarizing 197 steps and shrinking context from 266.1k to about 18.1k tokens in 35 seconds](/assets/img/2026-12-05_21-31.png)

The monetary value of compaction can be estimated by comparing the one-time cost of compaction versus the incremental cost of running the LLM with a progressively larger context window.

### How Antigravity is sandboxed

`agy` exposes a [few internal tools](https://antigravity.google/docs/hooks/#supported-tools) for its LLMs to use. Among these are `read_file`, `search_web`, `run_command`, and `invoke_subagent`.

Since LLMs do not have the ability to invoke arbitrary commands on their own, the harness -- `agy` -- is the process that ultimately executes these commands. When an LLM is used in conjunction with `agy`, the LLM can only invoke tools through tool definitions that `agy` exposes, and only after `agy`'s decision tree (based on a human's configuration) determines whether the tool call should be denied, escalated to user, or approved.

Some filesystem paths are explicitly denied, some commands are explicitly allowed, and execution mode can be relaxed for directories deemed as "safe" by the user (part of the workspace). For more information, you can take a look at the example `agy` settings configuration below.

### Where sandboxing falls short

The sandbox limits *where* a command can act, not *whether the action is a good idea*:

* **Everything inside the workspace is fair game.** An agent can overwrite, rename, or delete any file in the repository, including uncommitted work.
* **Secrets in the workspace are readable.** `.env` files, tokens, and SSH keys stored in the project directory are visible to the model and to anything it prints into its context.
* **Approved escapes are real escapes.** Once a user approves an unsandboxed command, it runs with the user's full permissions.
* **External tools have side effects.** MCP servers, cloud CLIs, and API calls can mutate remote state that no local sandbox can roll back.
* **Model output is untrusted input.** A prompt-injected web page or file can steer the agent toward harmful but technically permitted actions.

### Auditing agent decision making

Treat the agent like a fast but fallible junior engineer, and check its work:

* Read every tool call and command before approving it, and read the output afterward.
* Review conversation transcripts and logs to see *why* the agent chose an action, not just what it did.
* Run `git status` and `git diff` between steps, and commit known-good states as checkpoints.
* Verify subagent summaries against the actual diff; a report of `ok` is a claim, not proof.
* Re-run the tests or verification commands yourself.

### Why too much freedom loses work

Autonomy compounds. A small misreading in turn two becomes the foundation for turns three through thirty, and each step builds on the last. An agent allowed to edit broadly without checkpoints can rewrite or delete many files before anyone notices, leaving no clean commit to return to. Actions outside the repository (force-pushes, database migrations, deleted cloud resources) cannot be undone by `git checkout`. The practical rule: commit before every agent session, keep agents on narrow scopes, prefer sandboxed execution, and approve escalations one at a time.

## 3. Practical Antigravity CLI tips

A few built-in `agy` habits and configuration defaults make day-to-day sessions faster and safer:

* **Mention specific files with `@`.** Type `@path/to/file` in your prompt to point `agy` directly at the file you want it to inspect or edit. This keeps the agent from guessing paths or spending context window tokens searching the repository.
* **Cycle modes with `Shift+Tab`.** Press `Shift+Tab` to switch between `plan` (read-only research and planning before any edits), `default` (standard approval prompts for edits and commands), and `accept-edit` (auto-accepting file edits while keeping command controls in place). Start larger tasks in `plan` mode and switch only when the plan looks right.

For additional reading on `agy`, you might find it helpful to consult:
1. `agy`'s [asynchronous execution model](https://antigravity.google/docs/subagents/?tab=cli)
2. The [`/agents`](https://antigravity.google/docs/cli/commands/agents/) command
3. [How AI agents work](https://antigravity.google/docs/learn/how-agents-work/)
4. `agy`'s built-in [`Orchestrator`](https://antigravity.google/docs/models/#orchestrator) model (available on Google AI Pro and AI Ultra plans)

### Sample `~/.gemini/antigravity-cli/settings.json`

`agy` stores global CLI preferences, model defaults, and permission rules in `~/.gemini/antigravity-cli/settings.json`. With `enableTerminalSandbox: true` and `toolPermission: "proceed-in-sandbox"`, read-only inspection commands in `permissions.allow` run without extra prompts, sensitive directories and destructive commands in `permissions.deny` are blocked outright, and higher-impact commands in `permissions.ask` always prompt for confirmation:

```json
{
  "enableTerminalSandbox": true,
  "model": "Orchestrator (Neon)",
  "orchestrator": {
    "planner": "Gemini 4 Neon (Low)",
    "executor": "Gemini 4 Hydrogen (Medium)"
  },
  "permissions": {
    "allow": [
      "command(ps)",
      "command(echo)",
      "command(head)",
      "command(grep)",
      "command(cut)",
      "command(w)",
      "command(cat)",
      "command(ls)",
      "command(sort)",
      "command(which)",
      "command(ansible-lint)",
      "command(ansible-playbook --syntax-check)",
      "command(git status)",
      "command(git log)",
      "command(tail)"
    ],
    "deny": [
      "read_file(/home/user/.ssh)",
      "read_file(/home/user/.gnupg)",
      "read_file(/home/user/.aws)",
      "read_file(/home/user/.config)",
      "read_file(/run/user/1000/podman)",
      "command(rm -rf)",
      "command(rm -fr)",
      "command(curl)",
      "command(wget)"
    ],
    "ask": [
      "command(ssh)",
      "command(podman)",
      "command(systemctl)",
      "command(ansible-playbook)",
      "command(git push)"
    ]
  },
  "statusLine": {
    "type": "",
    "command": "",
    "enabled": false
  },
  "toolPermission": "proceed-in-sandbox",
  "trustedWorkspaces": [
    "/srv/workspaces/my-project",
    "/srv/workspaces/homelab",
    "/srv/workspaces/homelab/spark",
    "/srv/workspaces/homelab/fedora"
  ]
}
```

---

Ready to run `agy` against your own hardware instead of cloud quotas? Continue to [Self-hosted agents using Antigravity, vLLM (qwen4), llama.cpp (qwen3.5), and LiteLLM]({% post_url 2026-12-06-running-agy-with-local-models %}).
