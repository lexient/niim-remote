FROM node:22-bookworm-slim
RUN apt-get update \
 && apt-get install -y --no-install-recommends fonts-liberation2 fonts-liberation \
 && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY package.json package-lock.json ./
COPY stubs ./stubs
RUN npm ci --omit=dev --ignore-scripts && npm cache clean --force
COPY src ./src
COPY assets ./assets
COPY profile.json ./
ENV NODE_ENV=production PORT=8740
EXPOSE 8740
CMD ["node", "src/server.js"]
