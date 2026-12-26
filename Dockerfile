FROM node:24-alpine AS builder
WORKDIR /app

RUN apk add --no-cache openssl

COPY package.json package-lock.json tsconfig.base.json tsconfig.json ./
COPY packages/api-types/package.json packages/api-types/
COPY packages/shared/package.json packages/shared/
COPY apps/backend/package.json apps/backend/
COPY database/prisma/ database/prisma/

RUN npm ci

COPY packages/ packages/
COPY apps/backend/ apps/backend/

RUN npx --no-install prisma generate && npm run build && npm run build -w @toy-price/backend

FROM node:24-alpine AS runner
WORKDIR /app
ENV NODE_ENV=production

RUN apk add --no-cache openssl

COPY --chown=node:node package.json package-lock.json ./
COPY --chown=node:node packages/api-types/package.json packages/api-types/
COPY --chown=node:node packages/shared/package.json packages/shared/
COPY --chown=node:node apps/backend/package.json apps/backend/
COPY --chown=node:node database/prisma/ database/prisma/

RUN npm ci --omit=dev && npm cache clean --force

COPY --from=builder --chown=node:node /app/node_modules/.prisma node_modules/.prisma
COPY --from=builder --chown=node:node /app/packages/api-types/dist packages/api-types/dist
COPY --from=builder --chown=node:node /app/packages/shared/dist packages/shared/dist
COPY --from=builder --chown=node:node /app/apps/backend/dist apps/backend/dist
COPY --chown=node:node scripts/ scripts/
COPY --chown=node:node database/catalog/ database/catalog/

USER node

EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD node -e "const port=process.env.PORT||'3000';const prefix=process.env.API_PREFIX||'api';const version=process.env.API_VERSION||'v1';fetch('http://127.0.0.1:'+port+'/'+prefix+'/'+version+'/health/live').then((r)=>{if(!r.ok)process.exit(1);}).catch(()=>process.exit(1));"
CMD ["node", "apps/backend/dist/main.js"]
