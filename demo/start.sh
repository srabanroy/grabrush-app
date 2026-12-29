#!/bin/sh
# Starts the demo's database and then the app. Used by demo/Dockerfile.
set -e
DATA=${DEMO_DATA_DIR:-/tmp/grabrush-demo-db}
SOCKET=$DATA/mysql.sock

if [ ! -d "$DATA/mysql" ]; then
  mkdir -p "$DATA"
  mariadb-install-db --no-defaults --datadir="$DATA" --auth-root-authentication-method=normal --skip-test-db > /dev/null
fi
[ "$1" = prepare ] && exit 0

# Only the app in this container can reach the database.
mariadbd --no-defaults --datadir="$DATA" --socket="$SOCKET" --port=3306 --bind-address=127.0.0.1 \
  --innodb-buffer-pool-size=32M --innodb-log-file-size=16M --key-buffer-size=1M --max-connections=20 --performance-schema=OFF &

until mariadb-admin --no-defaults --socket="$SOCKET" -u root ping > /dev/null 2>&1; do
  kill -0 $! 2> /dev/null || { echo 'The demo database did not start.'; exit 1; }
  sleep 0.5
done
exec node api/scripts/demo.js --reset
