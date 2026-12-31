FROM node:22-slim
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund
COPY policy.mjs server.mjs ./
USER node
ENV NODE_ENV=production
CMD ["node", "server.mjs"]
