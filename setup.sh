#!/bin/sh
# Writes .env for docker-compose.yml: ./setup.sh support.example.com you@example.com
set -eu
cd "$(dirname "$0")"

domain=${1:-}
email=${2:-}
case $domain in
  ''|*[!a-zA-Z0-9.-]*) echo 'Usage: ./setup.sh support.example.com you@example.com' >&2; exit 1 ;;
esac
case $email in
  *[!a-zA-Z0-9.@_+-]*|'') echo 'Give the email address you will sign in with.' >&2; exit 1 ;;
  ?*@?*.?*) ;;
  *) echo 'Give the email address you will sign in with.' >&2; exit 1 ;;
esac
if [ -e .env ]; then
  echo '.env already exists. It holds the keys to your data, so it was left as it is.' >&2
  exit 1
fi

# 32 random bytes as base64url.
key() { head -c 32 /dev/urandom | base64 | tr -d '\n=' | tr '+/' '-_'; }
password=$(key)

umask 077
awk -v domain="$domain" -v email="$email" -v password="$password" -v totp="$(key)" -v ai="$(key)" '
  /^DOMAIN=/ { print "DOMAIN=" domain; next }
  /^SUPPORT_USER_EMAIL=/ { print "SUPPORT_USER_EMAIL=" email; next }
  /^SUPPORT_PASSWORD=/ { print "SUPPORT_PASSWORD=" password; next }
  /^SUPPORT_TOTP_KEY=/ { print "SUPPORT_TOTP_KEY=" totp; next }
  /^SUPPORT_AI_SECRET_KEY=/ { print "SUPPORT_AI_SECRET_KEY=" ai; next }
  { print }
' .env.example > .env

echo "Wrote .env. Start PlentyChat with: docker compose up -d"
echo
echo "Then open https://$domain and sign in:"
echo "  Email:    $email"
echo "  Password: $password"
