#!/usr/bin/env bash
set -euo pipefail

ACTION="${1:-}"
EXTENSION="${2:-}"
VALUE="${3:-}"
EXTRA="${4:-}"
MODE="${5:-listen}"

if ! [[ "$EXTENSION" =~ ^[0-9]{2,8}$ ]]; then
  echo "Ramal invalido." >&2
  exit 2
fi

channel_belongs_to_extension() {
  local channel="$1"
  local channels owned requested_linked owned_linked
  channels="$(/usr/sbin/asterisk -rx "core show channels concise")" || return 1
  if ! awk -F'!' -v channel="$channel" '$1 == channel { found = 1 } END { exit !found }' <<< "$channels"; then
    return 1
  fi
  # The concise output ends with UniqueID, not the shared LinkedID.
  requested_linked="$(/usr/sbin/asterisk -rx "core show channel ${channel}" | awk '$1 == "LinkedID:" { print $2 }')" || return 1
  [[ -n "$requested_linked" ]] || return 1
  while IFS= read -r owned; do
    [[ -n "$owned" ]] || continue
    [[ "$owned" == "$channel" ]] && return 0
    owned_linked="$(/usr/sbin/asterisk -rx "core show channel ${owned}" | awk '$1 == "LinkedID:" { print $2 }')" || continue
    [[ -n "$owned_linked" && "$owned_linked" == "$requested_linked" ]] && return 0
  done < <(awk -F'!' -v ext="$EXTENSION" '$1 ~ ("^(PJSIP/(web-)?" ext "[-/]|Local/" ext "@)") { print $1 }' <<< "$channels")
  return 1
}

case "$ACTION" in
  crm-busy|crm-free)
    if [[ "$ACTION" == crm-busy ]]; then
      /usr/sbin/asterisk -rx "database put UAI_DESK ${EXTENSION} 1"
    else
      /usr/sbin/asterisk -rx "database del UAI_DESK ${EXTENSION}"
    fi
    ;;
  crm-delivered)
    [[ "$VALUE" =~ ^(dlr|wa)-[0-9a-f-]{12,50}$ ]] || exit 2
    if [[ "$(/usr/sbin/asterisk -rx "database get UAI_WRAP ${EXTENSION}")" == "Value: $VALUE" ]]; then
      /usr/sbin/asterisk -rx "database del UAI_WRAP ${EXTENSION}"
    fi
    ;;
  crm-ack)
    [[ "$VALUE" =~ ^UAI_(CONNECT|END)$ && "$EXTRA" =~ ^(dlr|wa)-[0-9a-f-]{12,50}$ ]] || exit 2
    /usr/sbin/asterisk -rx "database del ${VALUE} ${EXTRA}"
    ;;
  queue-pause)
    /usr/sbin/asterisk -rx "database put UAI_PAUSED ${EXTENSION} 1"
    /usr/sbin/asterisk -rx "queue pause member Local/${EXTENSION}@queue-member/n"
    /usr/sbin/asterisk -rx "queue pause member PJSIP/${EXTENSION}" >/dev/null 2>&1 || true
    /usr/sbin/asterisk -rx "queue pause member PJSIP/web-${EXTENSION}" >/dev/null 2>&1 || true
    ;;
  queue-unpause)
    /usr/sbin/asterisk -rx "database del UAI_PAUSED ${EXTENSION}"
    /usr/sbin/asterisk -rx "queue unpause member Local/${EXTENSION}@queue-member/n"
    /usr/sbin/asterisk -rx "queue unpause member PJSIP/${EXTENSION}" >/dev/null 2>&1 || true
    /usr/sbin/asterisk -rx "queue unpause member PJSIP/web-${EXTENSION}" >/dev/null 2>&1 || true
    ;;
  hangup)
    CHANNEL="${VALUE:-}"
    if [[ -z "$CHANNEL" ]]; then
      /usr/sbin/asterisk -rx "core show channels concise" \
        | awk -F'!' -v ext="$EXTENSION" '$1 ~ ("^(PJSIP/(web-)?" ext "[-/]|Local/" ext "@)") { print $1 }' \
        | while IFS= read -r MATCHED_CHANNEL; do
            [[ -n "$MATCHED_CHANNEL" ]] && /usr/sbin/asterisk -rx "channel request hangup ${MATCHED_CHANNEL//\"/}"
          done
      exit 0
    fi
    if ! channel_belongs_to_extension "$CHANNEL"; then
      if ! /usr/sbin/asterisk -rx "core show channels concise" | awk -F'!' -v channel="$CHANNEL" '$1 == channel { found = 1 } END { exit !found }'; then
        echo "Chamada ja encerrada."
        exit 0
      fi
      echo "Canal invalido para este ramal." >&2
      exit 2
    fi
    /usr/sbin/asterisk -rx "channel request hangup ${CHANNEL//\"/}"
    ;;
  hangup-admin)
    CHANNEL="${VALUE:-}"
    if [[ -z "$CHANNEL" || "$CHANNEL" == *'"'* || "$CHANNEL" == *';'* || "$CHANNEL" == *'`'* ]]; then
      echo "Canal invalido." >&2
      exit 2
    fi
    /usr/sbin/asterisk -rx "channel request hangup ${CHANNEL}"
    ;;
  redirect)
    CHANNEL="${VALUE:-}"
    TARGET="$(printf '%s' "${EXTRA:-}" | tr -cd '[:digit:]#*')"
    if [[ -z "$CHANNEL" || "$CHANNEL" == *'"'* || "$CHANNEL" == *';'* || "$CHANNEL" == *'`'* || ! "$TARGET" =~ ^[0-9#*]{2,20}$ ]]; then
      echo "Canal ou destino invalido." >&2
      exit 2
    fi
    if [[ "$EXTENSION" != "00" ]] && ! channel_belongs_to_extension "$CHANNEL"; then
      echo "Canal invalido para este ramal." >&2
      exit 2
    fi
    /usr/sbin/asterisk -rx "channel redirect ${CHANNEL} internal,${TARGET},1"
    ;;
  spy)
    TARGET="$(printf '%s' "${VALUE:-}" | tr -cd '[:alnum:]_-')"
    if [[ -z "$TARGET" || ! "$TARGET" =~ ^(web-)?[0-9]{2,8}$ ]]; then
      echo "Ramal monitorado invalido." >&2
      exit 2
    fi
    /usr/sbin/asterisk -rx "channel originate Local/${EXTENSION}@internal application ChanSpy PJSIP/${TARGET},q"
    ;;
  spy-browser)
    CONTACT="${6:-}"
    if ! [[ "$CONTACT" =~ ^[a-zA-Z0-9]{8,32}$ ]]; then
      echo "Contato do monitor invalido." >&2
      exit 2
    fi
    TARGET="$(printf '%s' "${VALUE:-}" | tr -cd '[:alnum:]_-')"
    LISTENER="$(printf '%s' "${EXTRA:-}" | tr -cd '[:alnum:]_-')"
    MODE="$(printf '%s' "${MODE:-listen}" | tr '[:upper:]' '[:lower:]' | tr -cd '[:alpha:]-')"
    if [[ -z "$TARGET" || ! "$TARGET" =~ ^(web-)?[0-9]{2,8}-[a-fA-F0-9]+$ || -z "$LISTENER" || ! "$LISTENER" =~ ^[a-zA-Z0-9_-]{3,40}$ ]]; then
      echo "Escuta do navegador invalida." >&2
      exit 2
    fi
    case "$MODE" in
      listen) SPY_OPTIONS="qubES" ;;
      whisper) SPY_OPTIONS="quwbES" ;;
      barge) SPY_OPTIONS="quBbES" ;;
      *)
        echo "Modo de monitoramento invalido." >&2
        exit 2
        ;;
    esac
    if ! /usr/sbin/asterisk -rx "core show application ChanSpy" | grep 'ChanSpy(' >/dev/null; then
      /usr/sbin/asterisk -rx "module load app_chanspy.so" >/dev/null
    fi
    if ! /usr/sbin/asterisk -rx "core show application ChanSpy" | grep 'ChanSpy(' >/dev/null; then
      echo "Modulo ChanSpy indisponivel." >&2
      exit 3
    fi
    CONTACT_URI="$(/usr/sbin/asterisk -rx "pjsip show aor ${LISTENER}" | awk -v prefix="sip:${CONTACT}@" '$1 == "contact" && $2 == ":" && index($3, prefix) == 1 && !found { print $3; found = 1 }')"
    if [[ -z "$CONTACT_URI" || "$CONTACT_URI" == *[[:space:]\"\']* ]]; then
      echo "Navegador do monitor nao registrado." >&2
      exit 3
    fi
    RECORDING="$(/usr/sbin/asterisk -rx "core show channel PJSIP/${TARGET}" | sed -nE 's/^[[:space:]]*_?_*RECORDING_FILE=([0-9A-Za-z_.-]+)$/\1/p' | head -n 1)"
    if [[ -n "$RECORDING" && ! "$RECORDING" =~ ^[0-9]{8}-[0-9]{6}-[0-9A-Za-z_]+\.(wav|gsm|mp3)$ ]]; then
      echo "Referencia de gravacao invalida." >&2
      exit 3
    fi
    TOKEN="$(tr -d '-' < /proc/sys/kernel/random/uuid)"
    /usr/sbin/asterisk -rx "database put UAI_SUPERVISION ${TOKEN} ${TARGET}|${SPY_OPTIONS}|${RECORDING}" >/dev/null
    /usr/sbin/asterisk -rx "channel originate PJSIP/${LISTENER}/${CONTACT_URI} extension ${TOKEN}@pbx-supervision"
    ;;
  originate)
    TARGET="$(printf '%s' "${VALUE:-}" | tr -cd '[:digit:]#*')"
    if [[ -z "$TARGET" || ! "$TARGET" =~ ^[0-9#*]{2,20}$ ]]; then
      echo "Numero de destino invalido." >&2
      exit 2
    fi
    /usr/sbin/asterisk -rx "channel originate PJSIP/web-${EXTENSION} extension ${TARGET}@from-${EXTENSION}"
    ;;
  dialer-call)
    APP_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd -P)"
    BASE_DIR="$(realpath -m "${APP_DIR}/data/dialer-outgoing")"
    CALLFILE="$(realpath -m "${VALUE:-}")"
    if [[ -z "$APP_DIR" || ! -f "$CALLFILE" || "$CALLFILE" != "$BASE_DIR"/*.call ]]; then
      echo "Arquivo de discador invalido." >&2
      exit 2
    fi
    DEST="/var/spool/asterisk/outgoing/$(basename "$CALLFILE")"
    if [[ "$(basename "$CALLFILE")" =~ ^(wa|crm)-[0-9a-f-]{36}\.call$ ]]; then
      # One-use marker survives spool consumption and web process restarts.
      # A crash during delivery fails this attempt safely instead of ringing twice.
      install -d -o root -g root -m 0700 "$BASE_DIR/.whatsapp-delivered"
      if ! mkdir "$BASE_DIR/.whatsapp-delivered/$(basename "$CALLFILE")" 2>/dev/null; then
        rm -f "$CALLFILE"
        exit 0
      fi
    fi
    install -d -o root -g root -m 0700 /var/spool/asterisk/outgoing/.staging
    TMP="$(mktemp /var/spool/asterisk/outgoing/.staging/dialer.XXXXXX)"
    APP_USER="$(stat -c %U "$BASE_DIR")"
    install -o asterisk -g asterisk -m 0640 "$CALLFILE" "$TMP"
    if command -v setfacl >/dev/null 2>&1 && id "$APP_USER" >/dev/null 2>&1; then
      setfacl -m "u:${APP_USER}:r--" "$TMP"
    fi
    mv "$TMP" "$DEST"
    rm -f "$CALLFILE"
    ;;
  *)
    echo "Acao invalida." >&2
    exit 2
    ;;
esac
