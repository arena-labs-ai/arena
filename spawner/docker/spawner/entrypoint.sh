#!/usr/bin/env bash
# Runs as root, then drops to the unprivileged `arena` user via gosu.
#
# The task bind-mounts the host's /var/run/docker.sock. That socket is group-owned
# by the host's `docker` group, whose GID (e.g. 993 on ECS-optimized AL2023) is not
# known at image-build time and does not exist inside the container. So at startup
# we read the socket's GID, ensure a matching group exists, add `arena` to it, and
# only then drop privileges — giving `arena` real docker access without running the
# agent as root and without relying on host-side socket chmods.
set -euo pipefail

SOCK=/var/run/docker.sock
if [ -S "$SOCK" ]; then
  SOCK_GID=$(stat -c '%g' "$SOCK")
  if [ "$SOCK_GID" != "0" ]; then
    GRP=$(getent group "$SOCK_GID" | cut -d: -f1 || true)
    if [ -z "$GRP" ]; then
      GRP=dockerhost
      groupadd -g "$SOCK_GID" "$GRP"
    fi
    usermod -aG "$GRP" arena
  fi
fi

# gosu inherits root's env, so set the agent's HOME explicitly (~/.claude and
# ~/.docker/config.json both live here).
export HOME=/home/arena

# Pre-authenticate Docker to ECR so the agent's `docker push` works out of the box.
# Run as `arena` (gosu) so the credential is written to arena's ~/.docker/config.json
# — the same config the agent uses. The task role supplies AWS creds via the ECS
# metadata endpoint. Non-fatal: the build-vuln-app skill also logs in as a fallback.
if [ -n "${ARENA_DOCKER_URI:-}" ]; then
  REGISTRY="${ARENA_DOCKER_URI%%/*}"
  REGION="${AWS_DEFAULT_REGION:-$(echo "$REGISTRY" | cut -d. -f4)}"
  echo "[entrypoint] ECR login → ${REGISTRY} (${REGION})" >&2
  if aws ecr get-login-password --region "$REGION" \
       | gosu arena docker login --username AWS --password-stdin "$REGISTRY"; then
    echo "[entrypoint] ECR login succeeded" >&2
  else
    echo "[entrypoint] WARNING: ECR login failed — the skill will retry during build" >&2
  fi
fi

exec gosu arena "$@"
