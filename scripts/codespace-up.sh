#!/usr/bin/env bash
# CloudPC: бесплатный персональный веб-десктоп в GitHub Codespaces.
# Запускает webtop (Ubuntu XFCE) внутри Docker-in-Docker Codespace.
# Порт 3000 (HTTP) проксируется Codespaces как HTTPS-ссылка вида
# https://<codespace>-3000.app.github.dev — её и нужно открыть в браузере.
set -euo pipefail

IMAGE="${CLOUDPC_IMAGE:-lscr.io/linuxserver/webtop:ubuntu-xfce}"
NAME="cloudpc-webtop"
USER_NAME="cloudpc"
PASS_FILE="$HOME/.cloudpc-webtop-password"
DATA_DIR="$PWD/.codespace-data"

echo "==> CloudPC: ждём Docker в Codespace..."
for _ in $(seq 1 45); do
  if docker info >/dev/null 2>&1; then break; fi
  sleep 2
done
if ! docker info >/dev/null 2>&1; then
  echo "Docker не запустился. Проверьте, что feature docker-in-docker доступен в этом Codespace." >&2
  exit 1
fi

if [ ! -s "$PASS_FILE" ]; then
  umask 077
  PASSWORD="$(head -c 18 /dev/urandom | base64 | tr -dc 'A-Za-z0-9' | cut -c1-14)"
  printf '%s' "$PASSWORD" > "$PASS_FILE"
fi
PASSWORD="$(cat "$PASS_FILE")"

mkdir -p "$DATA_DIR"
printf '%s\n' "$PASSWORD" > "$DATA_DIR/webtop-password.txt"
chmod 600 "$DATA_DIR/webtop-password.txt" 2>/dev/null || true
docker rm -f "$NAME" >/dev/null 2>&1 || true

echo "==> Запускаем webtop (в первый раз образ скачивается несколько минут)..."
docker run -d --name "$NAME" \
  --shm-size=2g \
  -p 3000:3000 \
  -p 3001:3001 \
  -e PUID=1000 -e PGID=1000 \
  -e TZ=Europe/Moscow \
  -e LC_ALL=ru_RU.UTF-8 \
  -e CUSTOM_USER="$USER_NAME" \
  -e PASSWORD="$PASSWORD" \
  -v "$DATA_DIR:/config" \
  --restart unless-stopped \
  "$IMAGE" >/dev/null

echo
echo "======================================================================"
echo " CloudPC готов."
echo " 1) Откройте вкладку Ports (рядом с Terminal)."
echo " 2) Нажмите на значок браузера у порта 3000."
echo "    Получится ссылка https://<имя-codespace>-3000.app.github.dev"
echo " 3) Войдите: логин $USER_NAME , пароль $PASSWORD"
echo "    (пароль также в .codespace-data/webtop-password.txt — виден в Проводнике VS Code)"
echo
echo " Доступ к порту держите приватным (не переключайте на Public):"
echo " у webtop есть терминал с root внутри контейнера."
echo " GPU в бесплатных Codespaces нет — это CPU-рабочий стол."
echo "======================================================================"
