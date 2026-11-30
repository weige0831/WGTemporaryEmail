# Multi-stage build: Next.js static export, served by nginx
FROM node:24-alpine AS build
WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci

COPY . .
# Same-origin API calls: nginx proxies /api/* to the api service
ENV NEXT_PUBLIC_API_URL=""
RUN npm run build

FROM nginx:1.29-alpine
# The self-signed placeholder certificate ships in the image, so the build needs
# no package download (the public Alpine CDN is slow on some networks).
COPY placeholder/ /usr/share/nginx/placeholder/
COPY --from=build /app/out /usr/share/nginx/html
# Served with HTTP 503 for every page while maintenance mode is on.
COPY maintenance.html /usr/share/nginx/html/maintenance.html
# nginx.conf is generated at container start from config.yaml by entrypoint.sh
COPY locations.conf /etc/nginx/locations.conf
COPY entrypoint.sh /entrypoint.sh
RUN chmod +x /entrypoint.sh
EXPOSE 80 443
ENTRYPOINT ["/bin/sh", "/entrypoint.sh"]
