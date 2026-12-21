FROM node:24-alpine AS builder
WORKDIR /app

COPY package.json package-lock.json tsconfig.base.json tsconfig.json ./
COPY packages/api-types/package.json packages/api-types/
COPY packages/shared/package.json packages/shared/
COPY apps/backend/package.json apps/backend/
COPY database/prisma/ database/prisma/

RUN npm ci

COPY packages/ packages/
COPY apps/backend/ apps/backend/

RUN npx prisma generate && npm run build && npm run build -w @toy-price/backend

FROM node:24-alpine AS runner
WORKDIR /app
ENV NODE_ENV=production

COPY package.json package-lock.json ./
COPY packages/api-types/package.json packages/api-types/
COPY packages/shared/package.json packages/shared/
COPY apps/backend/package.json apps/backend/
COPY database/prisma/ database/prisma/

RUN npm ci --omit=dev && npx prisma generate

COPY --from=builder /app/packages/api-types/dist packages/api-types/dist
COPY --from=builder /app/packages/shared/dist packages/shared/dist
COPY --from=builder /app/apps/backend/dist apps/backend/dist

EXPOSE 3000
CMD ["node", "apps/backend/dist/main.js"]
