#!/usr/bin/env bash
set -euo pipefail

# Prepares the development site and then starts Apache. It runs at every start of
# the container and does again only what does no harm: an installed site keeps its
# content, its users and their passwords. A step that fails ends the container.

SITE=/var/www/html
PLUGINS="$SITE/wp-content/plugins"

log() { printf '[novamira-dev] %s\n' "$*"; }

# As the user of the web server, so that WordPress can change every file made here.
site_wp() { runuser -u www-data -- wp --path="$SITE" "$@"; }

database_answers() {
  php -r 'mysqli_report(MYSQLI_REPORT_OFF);
    exit(@mysqli_connect(getenv("WORDPRESS_DB_HOST"), getenv("WORDPRESS_DB_USER"), getenv("WORDPRESS_DB_PASSWORD"), getenv("WORDPRESS_DB_NAME")) ? 0 : 1);'
}

# Compose waits for the database only at `up`, not at a restart.
tries=0
until database_answers; do
  tries=$((tries + 1))
  if [ "$tries" -ge 60 ]; then
    log "ERROR: the database does not answer"
    exit 1
  fi
  sleep 1
done

if ! site_wp core is-installed; then
  log "Installing WordPress"
  site_wp core install --skip-email \
    --url="$NOVAMIRA_DEV_URL" \
    --title="Novamira development site" \
    --admin_user="$NOVAMIRA_DEV_ADMIN_USER" \
    --admin_password="$NOVAMIRA_DEV_ADMIN_PASSWORD" \
    --admin_email=dev@example.com
fi

# Always the pinned plugin of the image. Its data is in the database. WordPress
# ignores the folder with the dot, which a stopped start can leave behind.
rm -rf "$PLUGINS/.novamira"
cp -a /opt/novamira "$PLUGINS/.novamira"
rm -rf "$PLUGINS/novamira"
mv "$PLUGINS/.novamira" "$PLUGINS/novamira"

# With plain permalinks there is no /wp-json/ address.
site_wp rewrite structure '/%postname%/'
site_wp plugin activate novamira

# The switch of the plugin itself. It also binds the abilities to this address.
log "Switching on the abilities of Novamira"
site_wp eval 'exit( novamira_enable_ai_abilities() ? 0 : 1 );'

log "Ready at $NOVAMIRA_DEV_URL"
exec apache2-foreground
