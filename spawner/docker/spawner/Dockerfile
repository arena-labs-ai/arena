FROM python:3.12-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1

RUN apt-get update && apt-get install -y --no-install-recommends \
    git curl jq unzip zip \
    && curl -fsSL https://deb.nodesource.com/setup_22.x | bash - \
    && apt-get install -y --no-install-recommends nodejs \
    && curl "https://awscli.amazonaws.com/awscli-exe-linux-x86_64.zip" -o /tmp/awscliv2.zip \
    && unzip /tmp/awscliv2.zip -d /tmp \
    && /tmp/aws/install \
    && rm -rf /tmp/aws /tmp/awscliv2.zip \
    && apt-get clean && rm -rf /var/lib/apt/lists/*

RUN npm install -g @anthropic-ai/claude-code --prefix /usr/local

# Headless browser for the sanity stage's UI verification. `agent-browser` is the
# CLI the sanity skill is written against; install the real binary so the
# documented commands work instead of failing with exit 127 and falling back to
# curl. Use the distro's Chromium (available on both amd64 and arm64, with no
# build-time Chrome-for-Testing download) and point agent-browser at it via
# AGENT_BROWSER_EXECUTABLE_PATH so the bare `agent-browser <cmd>` calls just work.
ENV AGENT_BROWSER_EXECUTABLE_PATH=/usr/bin/chromium
RUN apt-get update \
    && apt-get install -y --no-install-recommends chromium \
    && rm -rf /var/lib/apt/lists/* \
    && npm install -g agent-browser@0.27.0 --prefix /usr/local \
    && agent-browser --version

# Real Docker CLI — talks to the host daemon via the bind-mounted
# /var/run/docker.sock (docker-in-docker on the EC2 capacity provider).
ARG DOCKER_CLI_VERSION=27.3.1
RUN curl -fsSL "https://download.docker.com/linux/static/stable/x86_64/docker-${DOCKER_CLI_VERSION}.tgz" -o /tmp/docker.tgz \
    && tar -xzf /tmp/docker.tgz --strip-components=1 -C /usr/local/bin docker/docker \
    && rm /tmp/docker.tgz \
    && docker --version

# gosu — entrypoint runs as root to grant docker-socket access, then drops to `arena`.
ARG GOSU_VERSION=1.17
RUN curl -fsSL "https://github.com/tianon/gosu/releases/download/${GOSU_VERSION}/gosu-amd64" -o /usr/local/bin/gosu \
    && chmod +x /usr/local/bin/gosu \
    && gosu --version

RUN useradd -m -u 1000 -s /bin/bash arena \
    && mkdir -p /home/arena/.claude \
    && chown -R arena:arena /home/arena

WORKDIR /arena

COPY spawner/pyproject.toml ./
COPY spawner/arena/ ./arena/
# Staged-pipeline skills ship as the `arena-spawner` local plugin (plan, scaffold,
# add-feature, sanity). The stages enable them via skills=/plugins= so the
# agent invokes each through the Skill tool (see arena/spawn.py:_stage_options) —
# the plugin must live at /arena/plugin/. The remaining skills/ dir holds the
# score-report skill loaded by arena/scorer.py.
COPY spawner/plugin/ ./plugin/
COPY spawner/skills/ ./skills/
COPY spawner/templates/ ./templates/
# Capability taxonomy the planner browses + the feature loop resolves from
# (capabilities/<axis>/<capability>/<Ln>/*.yaml). See arena/capabilities.py.
COPY spawner/capabilities/ ./capabilities/
# Lab-wide sizing policy, read lazily by arena/lab_config.py (config/lab.yaml).
COPY spawner/config/ ./config/

RUN pip install --no-cache-dir -e '.[local]' \
    && chown -R arena:arena /arena

COPY spawner/docker/spawner/entrypoint.sh /usr/local/bin/entrypoint.sh
RUN chmod +x /usr/local/bin/entrypoint.sh

# Container starts as root (entrypoint grants socket access, then execs as `arena`).
ENTRYPOINT ["/usr/local/bin/entrypoint.sh"]
CMD ["python", "-m", "arena.runner"]
