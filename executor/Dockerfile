# DEPAI Execution Service — deploy on a container host (Fly.io, Railway, Render, VPS).
# Container needs: --cap-add SYS_ADMIN or unprivileged user namespaces for bubblewrap.
FROM node:20-bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends bubblewrap git python3 python3-pip php-cli ca-certificates util-linux \
 && rm -rf /var/lib/apt/lists/*
WORKDIR /srv
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY executor ./executor
RUN useradd -m -u 10001 runner && mkdir -p /data/workspaces && chown -R runner /data
USER runner
ENV EXECUTOR_WORKSPACES=/data/workspaces EXECUTOR_PORT=4100 EXECUTOR_HOST=0.0.0.0 NODE_ENV=production
EXPOSE 4100
CMD ["node", "executor/server.js"]
