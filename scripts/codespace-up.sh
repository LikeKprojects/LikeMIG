#!/usr/bin/env bash
# LikeMIG: бесплатный персональный веб-десктоп в GitHub Codespaces.
# Запускает webtop (Ubuntu XFCE) внутри Docker-in-Docker Codespace.
# Порт 3000 (HTTP) проксируется Codespaces как HTTPS-ссылка вида
# https://<codespace>-3000.app.github.dev — её и нужно открыть в браузере.
#
# Basic-auth не включаем: порт Codespaces по умолчанию приватный и доступен
# только владельцу аккаунта GitHub. НЕ переключайте порт 3000 в Public:
# внутри webtop есть терминал с root.
set -euo pipefail

IMAGE="${CLOUDPC_IMAGE:-lscr.io/linuxserver/webtop:ubuntu-xfce}"
NAME="cloudpc-webtop"
DATA_DIR="$PWD/.codespace-data"

echo "==> LikeMIG: ждём Docker в Codespace..."
for _ in $(seq 1 45); do
  if docker info >/dev/null 2>&1; then break; fi
  sleep 2
done
if ! docker info >/dev/null 2>&1; then
  echo "Docker не запустился. Проверьте, что feature docker-in-docker доступен в этом Codespace." >&2
  exit 1
fi

mkdir -p "$DATA_DIR"
docker rm -f "$NAME" >/dev/null 2>&1 || true

echo "==> Запускаем webtop (в первый раз образ скачивается несколько минут)..."
docker run -d --name "$NAME" \
  --shm-size=2g \
  -p 3000:3000 \
  -p 3001:3001 \
  -e PUID=1000 -e PGID=1000 \
  -e TZ=Europe/Moscow \
  -e LC_ALL=ru_RU.UTF-8 \
  -e SELKIES_ENCODER="h264enc" \
  -e SELKIES_FRAMERATE="30,15-45" \
  -e SELKIES_VIDEO_CRF="28,20-40" \
  -e SELKIES_CPU_ENCODE_THREADING="true|locked" \
  -e SELKIES_AUDIO_ON_START=false \
  -e NO_WEBCAM=true \
  -e NO_GAMEPAD=true \
  -e SELKIES_UI_SIDEBAR_SHOW_WEBCAM=false \
  -e SELKIES_UI_SIDEBAR_SHOW_GAMEPADS=false \
  -v "$DATA_DIR:/config" \
  --restart unless-stopped \
  "$IMAGE" >/dev/null

# Панель нескольких ПК (порт 8080). В postStartCommand PATH может не содержать
# nvm-node, поэтому ищем node и в стандартных местах установки feature node.
NODE_BIN="$(command -v node 2>/dev/null || true)"
if [ -z "$NODE_BIN" ]; then
  for c in /usr/local/share/nvm/current/bin/node /usr/local/share/nvm/versions/node/*/bin/node /usr/local/bin/node /usr/bin/node; do
    if [ -x "$c" ]; then NODE_BIN="$c"; break; fi
  done
fi
if [ -n "$NODE_BIN" ]; then
  pkill -f codespace-panel.mjs >/dev/null 2>&1 || true
  # setsid — новая сессия, чтобы панель не умерла вместе с postStartCommand
  if command -v setsid >/dev/null 2>&1; then
    setsid "$NODE_BIN" "$PWD/scripts/codespace-panel.mjs" </dev/null > "$DATA_DIR/panel.log" 2>&1 &
  else
    nohup "$NODE_BIN" "$PWD/scripts/codespace-panel.mjs" </dev/null > "$DATA_DIR/panel.log" 2>&1 &
  fi
  disown >/dev/null 2>&1 || true
else
  echo "Node не найден — панель на порту 8080 не запущена." >&2
fi

echo
echo "======================================================================"
echo " LikeMIG готов."
echo " 1) Откройте вкладку Ports (рядом с Terminal)."
echo " 2) Нажмите на значок браузера у порта 3000."
echo "    Получится ссылка https://<имя-codespace>-3000.app.github.dev"
echo " 3) Рабочий стол откроется сразу: доступ к порту даёт ваш аккаунт GitHub."
echo " 4) Несколько ПК: панель на порту 8080 —"
echo "    https://<имя-codespace>-8080.app.github.dev"
echo "    (если Node ещё не установлен в образе, панель не запустится — см. README)"
echo
echo " Держите порт 3000 приватным (не переключайте на Public):"
echo " у webtop есть терминал с root внутри контейнера."
echo " GPU в бесплатных Codespaces нет — это CPU-рабочий стол."
echo "======================================================================"
