# One image for every Node container (target app), plus the web image (target web).
FROM node:24-slim AS deps
WORKDIR /app
ENV PATH=/app/node_modules/.bin:$PATH
# Manifests first so the npm ci layer is cached until a dependency changes.
COPY package.json package-lock.json .npmrc ./
COPY packages/platform/package.json packages/platform/
COPY packages/contracts/package.json packages/contracts/
COPY packages/testkit/package.json packages/testkit/
COPY services/registration/package.json services/registration/
COPY services/payments/package.json services/payments/
COPY services/allocation/package.json services/allocation/
COPY services/admitcard/package.json services/admitcard/
COPY services/scanning/package.json services/scanning/
COPY services/scoring/package.json services/scoring/
COPY services/lookup/package.json services/lookup/
COPY services/notifications/package.json services/notifications/
COPY simulators/package.json simulators/
COPY tools/runner/package.json tools/runner/
COPY web/package.json web/
RUN --mount=type=cache,target=/root/.npm npm ci

FROM deps AS app
# .dockerignore keeps the Windows node_modules out of this copy.
COPY . .
USER node
CMD ["node", "-e", "console.log('set a command for this container')"]

FROM deps AS webbuild
ARG VITE_DEMO_LOGINS=false
ENV VITE_DEMO_LOGINS=$VITE_DEMO_LOGINS
COPY . .
RUN npm run build -w @ph/web

FROM nginx:1.27-alpine AS web
# The official image renders /etc/nginx/templates/*.template into conf.d at start, substituting only
# environment variables that are set (nginx's own $variables are left alone). Defaults for the two limits:
ENV PUBLIC_RATE_LIMIT=10r/s PUBLIC_RATE_BURST=20
RUN rm -f /etc/nginx/conf.d/default.conf
COPY infra/nginx/default.conf.template /etc/nginx/templates/default.conf.template
COPY --from=webbuild /app/web/dist /usr/share/nginx/html
