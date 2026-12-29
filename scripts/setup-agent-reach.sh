#!/usr/bin/env bash
# Install/refresh Agent Reach and enable the six channels used by EMPIRIC's Trust Agent.
# Idempotent; safe to re-run. Does not log in to any platform or print credentials.
set -euo pipefail

if ! command -v uv >/dev/null 2>&1; then
  echo "uv is required. Install it from https://astral.sh/uv/install.sh and re-run." >&2
  exit 1
fi

export PATH="$HOME/.local/bin:${PATH}"

uv tool install --force \
  https://github.com/Panniantong/Agent-Reach/releases/latest/download/agent-reach.zip

if ! command -v agent-reach >/dev/null 2>&1; then
  echo "agent-reach was installed but is not on PATH. Add \$HOME/.local/bin to PATH and re-run." >&2
  exit 1
fi

agent-reach setup >/dev/null

for channel in xiaohongshu boss xueqiu xiaoyuzhou; do
  agent-reach add "$channel" >/dev/null
done

agent-reach channels xiaohongshu bilibili boss v2ex xueqiu xiaoyuzhou >/dev/null
echo "Agent Reach is ready for Trust Agent channels: xiaohongshu, bilibili, boss, v2ex, xueqiu, xiaoyuzhou."
echo "Some platform actions may still require user login or a Groq key; use 'agent-reach doctor --text' to review."
