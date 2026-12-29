#!/usr/bin/env bash
# Install/refresh Agent Reach and enable only the channels allowed for EMPIRIC's
# Trust Agent: github, youtube, web, reddit, linkedin, twitter, facebook, instagram.
# The six excluded channels are removed and hard-blocked in API code and schema.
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

# Trust Agent must never invoke these six channels, so remove them from the CLI state too.
for channel in xiaohongshu bilibili boss v2ex xueqiu xiaoyuzhou; do
  agent-reach remove "$channel" >/dev/null
done

# Add the remaining allowed channels (browser-based ones use public-web until login).
for channel in reddit linkedin twitter facebook instagram; do
  agent-reach add "$channel" >/dev/null
done

agent-reach channels >/dev/null
echo "Agent Reach is ready for Trust Agent channels: github, youtube, web, reddit, linkedin, twitter, facebook, instagram."
echo "Disabled channels: xiaohongshu, bilibili, boss, v2ex, xueqiu, xiaoyuzhou."
echo "Some platform actions may still require user login or a Groq key; use 'agent-reach doctor --text' to review."
