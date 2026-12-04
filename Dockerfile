# Build stage. Dev dependencies are needed for tsc only.
FROM node:22-alpine AS build
WORKDIR /app
COPY package*.json ./
RUN npm ci
COPY tsconfig.json tsconfig.build.json ./
COPY src ./src
COPY scripts ./scripts
RUN npm run build

# Runtime: production dependencies, compiled code and the page. Nothing else.
FROM node:22-alpine AS runtime
WORKDIR /app
ENV NODE_ENV=production
COPY package*.json ./
RUN npm ci --omit=dev && npm cache clean --force
COPY --from=build /app/dist ./dist
COPY public ./public
# Jobs, contacts and passkeys live on a volume mounted here. Created and
# owned before dropping root so the volume starts with the right owner.
RUN mkdir -p /app/data/jobs && chown -R node:node /app/data
USER node
EXPOSE 8787
CMD ["node", "dist/src/server.js"]
