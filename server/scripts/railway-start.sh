#!/bin/sh
# Start command for a host that gives the server ONE volume, mounted root-owned
# (Railway — docs/railway.md). docker-compose.yml mounts eight named volumes,
# each stamped with the ownership the image gave the directory under it; here
# there is one, at /data, and nothing stamps it, so the image's `USER node`
# could not write a byte to it. The service therefore runs this as root
# (RAILWAY_RUN_UID=0) under tini — node does not reap the zombies an orphaned
# chromium leaves, which is what compose's `init: true` is for — and it:
#
#   1. lays out the data directories with the SAME ownership the Dockerfile
#      gives them (/data/keys node-only, /data/llm setgid and shared with the
#      `llmjail` group, so the agent sandbox uid keeps its boundary),
#   2. creates the admin account the first time, printing its one-time
#      password to the deploy log (setup.sh prints it to the terminal),
#   3. drops to `node` (with its supplementary groups, so llmjail comes along)
#      and becomes the server.
set -eu

if [ "$(id -u)" = "0" ]; then
  mkdir -p /data/manuals /data/exports /data/captures /data/panels /data/videos /data/llm /data/keys
  chown node:node /data /data/manuals /data/exports /data/captures /data/panels /data/videos /data/keys
  chmod 700 /data/keys
  chown node:llmjail /data/llm
  chmod 2770 /data/llm
  export HOME=/home/node
  exec setpriv --reuid=node --regid=node --init-groups -- "$0" "$@"
fi

node scripts/create-admin.js
exec node src/index.js
