# Manager Security — imagem de produção
ARG BASE=node:22-slim
FROM ${BASE}

ENV NODE_ENV=production \
    PORT=3600 \
    SECURITY_DADOS=/app/data

WORKDIR /app
COPY package.json package-lock.json ./
# @anthropic-ai/sdk é opcional: sem rede/sem chave, o painel usa o catálogo próprio em português.
RUN npm ci --omit=dev --no-optional && npm cache clean --force
COPY server ./server
COPY public ./public

# Banco e arquivos privados em /app/data (monte um volume persistente e inclua no backup).
RUN mkdir -p /app/data && chown -R node:node /app/data
USER node

EXPOSE 3600
HEALTHCHECK --interval=30s --timeout=5s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+process.env.PORT+(process.env.SECURITY_BASE_PATH||'')+'/api/saude').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "--disable-warning=ExperimentalWarning", "server/index.js"]
