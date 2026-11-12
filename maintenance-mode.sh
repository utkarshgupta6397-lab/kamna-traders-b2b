#!/usr/bin/env bash
# ==============================================================================
# Kamna Traders ERP — One-Switch Maintenance Mode Controller
#
# Usage:
#   ./maintenance-mode.sh on      - Enable Maintenance Mode
#   ./maintenance-mode.sh off     - Disable Maintenance Mode (Restore normal site)
#   ./maintenance-mode.sh status  - Check live Maintenance Mode status
# ==============================================================================

set -euo pipefail

# 1. Resolve flag directory and path
# On Hostinger VPS, standard path is /var/www/kamna-maintenance
# On local development, falls back to .maintenance-data in the project root
if [ -d "/var/www" ] && [ -w "/var/www" ] || [ -d "/var/www/kamna-maintenance" ]; then
  MAINT_DIR="${MAINTENANCE_DIR:-/var/www/kamna-maintenance}"
else
  SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
  MAINT_DIR="${MAINTENANCE_DIR:-${SCRIPT_DIR}/.maintenance-data}"
fi

FLAG_FILE="${MAINTENANCE_FLAG_PATH:-${MAINT_DIR}/maintenance.flag}"

case "${1:-}" in
  on)
    echo "Processing Maintenance Mode Activation..."
    mkdir -p "$MAINT_DIR"

    if [ -f "$FLAG_FILE" ]; then
      echo "--------------------------------------------------------"
      echo "[ALREADY ACTIVE] Maintenance Mode is already ENABLED."
      echo "Flag file: $FLAG_FILE"
      echo "Active since: $(cat "$FLAG_FILE")"
      echo "--------------------------------------------------------"
      exit 0
    fi

    # Atomic creation with ISO timestamp
    TIMESTAMP=$(date -u +"%Y-%m-%dT%H:%M:%SZ")
    TMP_FLAG="${FLAG_FILE}.tmp.$$"
    echo "$TIMESTAMP" > "$TMP_FLAG"
    mv "$TMP_FLAG" "$FLAG_FILE"

    echo "========================================================"
    echo "✓ [MAINTENANCE MODE: ENABLED] Website is now inaccessible."
    echo "  Flag location : $FLAG_FILE"
    echo "  Timestamp     : $TIMESTAMP"
    echo "  Public traffic: Intercepted with HTTP 503 Maintenance Page"
    echo "  Background    : Cron jobs, PM2, and Zoho sync remain LIVE"
    echo "========================================================"
    ;;

  off)
    echo "Processing Maintenance Mode Deactivation..."

    if [ ! -f "$FLAG_FILE" ]; then
      echo "--------------------------------------------------------"
      echo "[ALREADY INACTIVE] Maintenance Mode is already DISABLED."
      echo "Flag file: $FLAG_FILE (does not exist)"
      echo "Website is currently operating normally."
      echo "--------------------------------------------------------"
      exit 0
    fi

    rm -f "$FLAG_FILE"

    echo "========================================================"
    echo "✓ [MAINTENANCE MODE: DISABLED] Website is now LIVE."
    echo "  Flag removed  : $FLAG_FILE"
    echo "  Public traffic: Normal routing restored immediately"
    echo "  Sessions      : Preserved (No re-login required)"
    echo "========================================================"
    ;;

  status)
    echo "========================================================"
    echo " KAMNA TRADERS ERP — LIVE MAINTENANCE STATUS"
    echo "========================================================"
    echo "Controller Script : $(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/$(basename "${BASH_SOURCE[0]}")"
    echo "Flag File Path    : $FLAG_FILE"
    
    if [ -f "$FLAG_FILE" ]; then
      echo "Maintenance State : [ENABLED] (UNDER MAINTENANCE 🔴)"
      echo "Activated At      : $(cat "$FLAG_FILE")"
    else
      echo "Maintenance State : [DISABLED] (WEBSITE LIVE 🟢)"
    fi

    echo "--------------------------------------------------------"
    echo "Component Diagnostics:"

    # 1. Nginx Snippet Check
    if [ -f "/etc/nginx/snippets/kamna-maintenance.conf" ]; then
      echo "  Nginx Snippet   : INSTALLED (/etc/nginx/snippets/kamna-maintenance.conf)"
    else
      echo "  Nginx Snippet   : LOCAL / NOT IN PRODUCTION NGINX PATH"
    fi

    # 2. PM2 Check
    if command -v pm2 >/dev/null 2>&1; then
      PM2_STATUS=$(pm2 jlist 2>/dev/null | grep -q '"name":"kamna"' && echo "ONLINE (kamna)" || echo "OFFLINE / NOT FOUND")
      echo "  PM2 Service     : $PM2_STATUS"
    else
      echo "  PM2 Service     : pm2 command not present in current environment"
    fi

    # 3. Localhost Next.js Health Check
    if command -v curl >/dev/null 2>&1; then
      APP_PORT="${PORT:-3000}"
      HTTP_CODE=$(curl -s -o /dev/null -w "%{http_code}" --connect-timeout 2 "http://127.0.0.1:${APP_PORT}/api/health" 2>/dev/null || true)
      
      # If default port 3000 refused, check 3002 (common local dev port)
      if [ "$HTTP_CODE" = "000" ] || [ -z "$HTTP_CODE" ]; then
        if [ "$APP_PORT" = "3000" ]; then
          DEV_CODE=$(curl -s -o /dev/null -w "%{http_code}" --connect-timeout 2 "http://127.0.0.1:3002/api/health" 2>/dev/null || true)
          if [ "$DEV_CODE" = "200" ]; then
            HTTP_CODE="$DEV_CODE"
            APP_PORT="3002"
          fi
        fi
      fi

      if [ "$HTTP_CODE" = "200" ]; then
        echo "  Internal Health : 200 OK (http://127.0.0.1:${APP_PORT}/api/health)"
      elif [ "$HTTP_CODE" = "000" ] || [ -z "$HTTP_CODE" ]; then
        echo "  Internal Health : OFFLINE (Connection refused on port ${APP_PORT})"
      else
        echo "  Internal Health : HTTP $HTTP_CODE (http://127.0.0.1:${APP_PORT}/api/health)"
      fi
    else
      echo "  Internal Health : curl not found to query health endpoint"
    fi

    # 4. Public/Edge HTTPS response check if on production
    if [ -f "/etc/nginx/snippets/kamna-maintenance.conf" ] && command -v curl >/dev/null 2>&1; then
      EDGE_CODE=$(curl -s -k -o /dev/null -w "%{http_code}" --connect-timeout 2 https://127.0.0.1/ 2>/dev/null || echo "UNAVAILABLE")
      echo "  Edge HTTP Code  : $EDGE_CODE"
    fi

    echo "========================================================"
    ;;

  *)
    echo "Usage: $0 {on|off|status}"
    echo ""
    echo "Commands:"
    echo "  on      Turn ON Maintenance Mode (shows maintenance page to public visitors)"
    echo "  off     Turn OFF Maintenance Mode (restores normal website access)"
    echo "  status  Show current maintenance status and component health"
    exit 1
    ;;
esac
