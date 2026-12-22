FROM node:24-bookworm-slim

WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force \
    && install -d -m 0700 -o node -g node /var/lib/bettercom

COPY *.mjs ./
COPY public/ ./public/
COPY marketing/ ./marketing/
COPY scripts/build-bundles.mjs ./scripts/
RUN node scripts/build-bundles.mjs public/.bundles

ENV NODE_ENV=production HOST=0.0.0.0 PORT=3000 SUPPORT_DB=/var/lib/bettercom/support.sqlite
USER node
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s \
  CMD node --input-type=module -e "try { if (!(await fetch('http://127.0.0.1:' + process.env.PORT + '/healthz')).ok) process.exit(1); } catch { process.exit(1); }"
CMD ["node", "server.mjs"]
