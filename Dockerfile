# Imagen de la plataforma para Coolify. No tiene dependencias npm: solo Node.js.
FROM node:22-alpine

ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=8787 \
    PLATAFORMA_DB=/app/data/plataforma.db

WORKDIR /app
COPY package.json ./
COPY src ./src
COPY public ./public

# La base SQLite y las automatizaciones se guardan en /app/data: montar un volumen persistente en Coolify.
RUN mkdir -p /app/data && chown -R node:node /app
USER node

EXPOSE 8787
CMD ["node", "src/index.js"]
