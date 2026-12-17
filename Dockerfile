FROM node:24-slim

WORKDIR /app
COPY package*.json ./
RUN npm ci
COPY tsconfig.json ./
COPY src ./src
RUN npm run build && npm prune --omit=dev

RUN mkdir -p /app/data
ENV DB_PATH=/app/data/agent-runtime.db

CMD ["node", "dist/demo.js"]
