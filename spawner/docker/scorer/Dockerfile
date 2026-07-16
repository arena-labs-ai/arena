FROM python:3.12-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    ARENA_ECS_MODE=1

RUN apt-get update && apt-get install -y --no-install-recommends \
    git curl jq unzip zip ca-certificates \
    && curl -fsSL https://deb.nodesource.com/setup_22.x | bash - \
    && apt-get install -y --no-install-recommends nodejs \
    && curl "https://awscli.amazonaws.com/awscli-exe-linux-x86_64.zip" -o /tmp/awscliv2.zip \
    && unzip /tmp/awscliv2.zip -d /tmp \
    && /tmp/aws/install \
    && rm -rf /tmp/aws /tmp/awscliv2.zip \
    && apt-get clean && rm -rf /var/lib/apt/lists/*

RUN npm install -g @anthropic-ai/claude-code --prefix /usr/local

RUN useradd -m -u 1000 -s /bin/bash arena \
    && mkdir -p /home/arena/.claude \
    && chown -R arena:arena /home/arena

WORKDIR /arena

COPY spawner/pyproject.toml ./
COPY spawner/arena/ ./arena/
COPY spawner/skills/score-report/ ./.claude/skills/score-report/

RUN pip install --no-cache-dir -e '.[local]' \
    && chown -R arena:arena /arena

USER arena

CMD ["python", "-m", "arena.scorer"]
