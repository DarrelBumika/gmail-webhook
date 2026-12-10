# syntax=docker/dockerfile:1
FROM node:24-alpine AS dashboard
WORKDIR /app
COPY dashboard/package.json dashboard/package-lock.json ./
RUN npm ci
COPY dashboard ./
RUN npm run build

FROM node:24-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY tsconfig.json tsconfig.build.json ./
COPY src ./src
RUN npm run build

FROM node:24-alpine
WORKDIR /app
ENV NODE_ENV=production
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force
COPY --from=build /app/dist ./dist
COPY --from=dashboard /app/dist ./dashboard-dist
COPY migrations ./migrations
ENV DASHBOARD_DIST=/app/dashboard-dist
USER node
EXPOSE 3000
CMD ["node", "dist/server.js"]
