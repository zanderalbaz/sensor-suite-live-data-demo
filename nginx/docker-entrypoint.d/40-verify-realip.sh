#!/bin/sh
set -eu

if [ "${RMBL_PROXY_MODE:-local}" != "production" ]; then
    exit 0
fi

REALIP_CONF="/etc/nginx/realip.conf"

if ! grep -Eq '^[[:space:]]*set_real_ip_from[[:space:]]+[^;]+;' "$REALIP_CONF"; then
    echo "ERROR: RMBL_PROXY_MODE=production requires at least one verified set_real_ip_from entry in $REALIP_CONF" >&2
    exit 1
fi

if grep -Eiq '^[[:space:]]*set_real_ip_from[[:space:]]+(0\.0\.0\.0/0|::/0)' "$REALIP_CONF"; then
    echo "ERROR: refusing a wildcard set_real_ip_from entry in production mode" >&2
    exit 1
fi

if ! grep -Eq '^[[:space:]]*real_ip_header[[:space:]]+X-Forwarded-For;' "$REALIP_CONF"; then
    echo "ERROR: production realip config must set real_ip_header X-Forwarded-For;" >&2
    exit 1
fi

if ! grep -Eq '^[[:space:]]*real_ip_recursive[[:space:]]+off;' "$REALIP_CONF"; then
    echo "ERROR: production realip config must set real_ip_recursive off;" >&2
    exit 1
fi
