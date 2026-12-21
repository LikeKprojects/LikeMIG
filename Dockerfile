FROM node:22-alpine

WORKDIR /app

COPY package.json server.mjs ./
COPY web ./web

ENV NODE_ENV=production \
    CLOUDPC_HOST=0.0.0.0 \
    CLOUDPC_PORT=8080

EXPOSE 8080

CMD ["node", "server.mjs"]
