FROM nginxinc/nginx-unprivileged:1.27-alpine

COPY nginx.conf /etc/nginx/nginx.conf
COPY snippets/ /etc/nginx/snippets/
COPY realip.conf /etc/nginx/realip.conf
COPY --chmod=0755 docker-entrypoint.d/40-verify-realip.sh /docker-entrypoint.d/40-verify-realip.sh
COPY --chmod=0755 docker-entrypoint.d/45-verify-origin.sh /docker-entrypoint.d/45-verify-origin.sh

EXPOSE 8080
