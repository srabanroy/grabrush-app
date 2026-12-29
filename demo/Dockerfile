# The hosted demo: the app plus its own small database, all with sample data.
# Nothing is kept. Every start begins again with fresh sample stores.
FROM node:22-bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends mariadb-server && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY package.json package-lock.json ./
COPY api/package.json api/
COPY web/package.json web/
RUN npm ci --omit=dev
COPY --chown=node:node . .
# The sample stores are in Austin.
ENV TZ=America/Chicago
USER node
# An empty database is prepared now so the demo starts faster.
RUN sh demo/start.sh prepare
CMD ["sh", "demo/start.sh"]
