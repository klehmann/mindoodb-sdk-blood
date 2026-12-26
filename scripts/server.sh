#!/bin/sh
# A MindooDB server for trying, only on this Mac, with throwaway keys in .server/data.
#   scripts/server.sh start|stop|status
#   scripts/server.sh identity SIMULATOR   puts the identity of its administrator into the app there
# It needs the programs mdb and mdb-server of MindooDB in .server/.
set -eu
cd "$(dirname "$0")/../.server"
PORT=${PORT:-1978}
running() { [ -f pid ] && kill -0 "$(cat pid)" 2>/dev/null; }

case "${1:-}" in
start)
  running && { echo "It is already running"; exit 0; }
  if [ ! -f data/server.identity.json ]; then
    umask 077
    openssl rand -hex 16 > server-password
    openssl rand -hex 8 > admin-password
    MINDOODB_SERVER_PASSWORD_FILE=server-password ADMIN_PASSWORD=$(cat admin-password) expect -c '
      log_user 0
      set timeout 60
      spawn ./mdb init --name demo-server/blood --data-dir data
      expect "Create a system admin now"; send "y\r"
      expect "Name of the system admin"; send "admin/blood\r"
      expect "Password for the key"; send "$env(ADMIN_PASSWORD)\r"
      expect "Confirm"; send "$env(ADMIN_PASSWORD)\r"
      expect eof' > /dev/null
    ls data/system-admin-*.identity.json > /dev/null
  fi
  MINDOODB_SERVER_PASSWORD_FILE=server-password nohup ./mdb-server data "$PORT" >> server.log 2>&1 &
  echo $! > pid
  sleep 1
  running && echo "http://127.0.0.1:$PORT" ;;
stop) running && kill "$(cat pid)" && echo stopped; rm -f pid ;;
status) running && echo running || echo stopped ;;
identity)
  app=$(xcrun simctl get_app_container "$2" com.mindoo.bloodshopping data)
  printf '{"identity":%s,"password":"%s"}' "$(cat data/system-admin-*.identity.json)" "$(cat admin-password)" \
    > "$app/Documents/server-admin.json" ;;
*) sed -n '2,5p' "../scripts/server.sh"; exit 1 ;;
esac
