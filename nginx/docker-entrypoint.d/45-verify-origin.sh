#!/bin/sh
set -eu

ORIGIN_CONF="/tmp/rmbl-origin-verify.conf"
SECRET_FILE="/etc/nginx/prod-config/origin-verify.prod.secret"
PLACEHOLDER_SENTINEL="REPLACE_WITH_64_HEX_CHARACTERS"

write_local_config() {
    umask 077
    cat > "$ORIGIN_CONF" <<'EOF'
# Generated at startup in local mode: origin verification is not enforced.
map $http_x_rmbl_origin_verify $rmbl_origin_verified {
    default 1;
}
EOF
    chmod 600 "$ORIGIN_CONF"
}

fail() {
    echo "ERROR: $1" >&2
    exit 1
}

if [ "${RMBL_PROXY_MODE:-local}" != "production" ]; then
    write_local_config
    exit 0
fi

if [ ! -f "$SECRET_FILE" ]; then
    fail "production origin verification secret file is missing"
fi

if [ ! -r "$SECRET_FILE" ]; then
    fail "production origin verification secret file is not readable"
fi

bytes="$(wc -c < "$SECRET_FILE" | tr -d '[:space:]')"
case "$bytes" in
    0) fail "production origin verification secret file is empty" ;;
    64|65|66) ;;
    *) fail "production origin verification secret must be exactly 64 hexadecimal characters" ;;
esac

secret="$(cat "$SECRET_FILE")"

case "$secret" in
    *[Rr][Ee][Pp][Ll][Aa][Cc][Ee]*|*[Pp][Ll][Aa][Cc][Ee][Hh][Oo][Ll][Dd][Ee][Rr]*|*[Cc][Hh][Aa][Nn][Gg][Ee][Mm][Ee]*)
        fail "production origin verification secret is a placeholder"
        ;;
esac

# Allow one optional trailing CR from CRLF files; the newline is stripped by
# command substitution above.
if [ "${#secret}" -eq 65 ]; then
    case "$secret" in
        *"$(printf '\r')") secret="${secret%?}" ;;
        *) fail "production origin verification secret must be exactly 64 hexadecimal characters" ;;
    esac
fi

if [ "${#secret}" -ne 64 ]; then
    fail "production origin verification secret must be exactly 64 hexadecimal characters"
fi

case "$secret" in
    *[!0-9a-fA-F]*)
        fail "production origin verification secret must be exactly 64 hexadecimal characters"
        ;;
esac

if [ "$secret" = "$PLACEHOLDER_SENTINEL" ] || \
   [ "$secret" = "0000000000000000000000000000000000000000000000000000000000000000" ] || \
   [ "$secret" = "ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff" ]; then
    fail "production origin verification secret is a placeholder"
fi

umask 077
{
    printf '%s\n' "# Generated at startup in production mode."
    printf '%s\n' 'map $http_x_rmbl_origin_verify $rmbl_origin_verified {'
    printf '%s\n' '    default 0;'
    printf '    "~^%s$" 1;\n' "$secret"
    printf '%s\n' '}'
} > "$ORIGIN_CONF"
chmod 600 "$ORIGIN_CONF"
