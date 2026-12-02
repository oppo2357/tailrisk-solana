FROM node:22-alpine AS builder
WORKDIR /app
COPY package.json package-lock.json tsconfig.json ./
RUN npm ci
COPY src ./src
COPY tests ./tests
RUN npm run build && node --test dist/tests/*.test.js

FROM node:22-alpine AS runtime
WORKDIR /app
ENV NODE_ENV=production
ENV PORT=8080
ENV HOST=0.0.0.0
COPY package.json ./
COPY --from=builder /app/dist ./dist
COPY public ./public
EXPOSE 8080
CMD ["node", "--enable-source-maps", "dist/src/server.js"]
