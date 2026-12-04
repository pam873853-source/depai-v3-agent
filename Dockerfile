# DEPAI V3.0 all-in-one (backend + embedded sandbox executor) — for Railway, Render, Fly.io or a VPS.
# Use this instead of Vercel when you want Agent/Computer Mode without deploying a separate executor.
# bubblewrap sandbox needs --cap-add SYS_ADMIN (or unprivileged user namespaces); without it the executor
# falls back to sandbox=none (still allowlisted, no shell), so prefer a host that allows bwrap.
FROM node:20-bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends bubblewrap git python3 python3-pip php-cli ca-certificates util-linux \
 && rm -rf /var/lib/apt/lists/*
WORKDIR /srv
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY . .
RUN useradd -m -u 10001 runner && mkdir -p /data/workspaces && chown -R runner /data /srv
USER runner
ENV NODE_ENV=production PORT=3000 EXECUTOR_WORKSPACES=/data/workspaces
EXPOSE 3000
# server/index.js applies schema.sql, starts the executor on 127.0.0.1:4100 (EXECUTOR_URL must be empty) and the web app.
CMD ["node", "server/index.js"]
