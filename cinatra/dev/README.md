# Development site

`cinatra/dev/services/compose.yml` starts WordPress 6.9 with Novamira 2.0.5 and a database, for local work on this connector. It needs Docker. Every login in the file is a fixed development value, and Novamira can run PHP, so never use it for production.

1. Start: `docker compose -f cinatra/dev/services/compose.yml up -d --wait`. The site answers on `http://localhost:8090`. The demo setup of Cinatra (`make setup-demo`) starts the same file once this connector is one of its development extensions, because `package.json` names it in `cinatra.devServices`.
2. Sign in at `http://localhost:8090/wp-admin/` as `admin` with the password `admin`. WordPress is installed, Novamira is active and its abilities are switched on.
3. Stop: `docker compose -f cinatra/dev/services/compose.yml down`. Add `-v` to delete the data too.

Each start puts the plugin of the image into the site and switches the abilities on again. Content, users and passwords stay.

| Variable | Default | Meaning |
|---|---|---|
| `NOVAMIRA_DEV_HTTP_PORT` | `8090` | Port of the site on this machine |
| `NOVAMIRA_DEV_CONTAINER_PREFIX` | `cinatra-novamira` | Start of both container names |

The project name, the container names and the port differ from those of the WordPress connector's development site, so both can run at the same time.

## Connect Cinatra

`src/dev-setup.ts` makes an application password on the site and saves the connection. It replaces no connection to another site. It needs a host that gives it the settings of an organization. Cinatra does not do so at a development start, so the hook then changes nothing, and you connect by hand:

1. `docker exec cinatra-novamira-1 runuser -u www-data -- wp --path=/var/www/html user application-password create admin cinatra --porcelain` prints a new application password.
2. Enter `http://localhost:8090`, `admin` and this password on the setup page of the connector.

## Move the pinned versions

The versions and checksums are in `cinatra/dev/services/wordpress/Dockerfile`, each version beside its SHA-256. The build stops when a download does not match. To move Novamira:

1. Find the latest release on `https://github.com/use-novamira/novamira/releases`. Download its `novamira-<version>.zip`, not the source code archive.
2. Compare the digest GitHub shows for this file with `shasum -a 256 novamira-<version>.zip`. Change `NOVAMIRA_VERSION` and `NOVAMIRA_SHA256` together, and the version named in this file and in the README of the repository.
3. Read `Requires at least` and `Requires PHP` in the `novamira.php` of the release. Move the base image when it is too old.
4. Run `npm test`, then start the site, once on the data of the old version and once after `down -v`.
5. Test on the site: it becomes healthy; the connector connects with an application password and refuses a wrong one; with the abilities switched off in WordPress the connector says so; the list of abilities still comes with its marks, and one ability that reads gives a result.

## Measured

On a shared Linux server with 62 GB of memory, on 2026-12-24, with Novamira 2.0.5:

| What | Value |
|---|---|
| Memory of WordPress | 71 MiB after the start, 115 MiB after use |
| Memory of the database | 90 MiB |
| First start, image built | 22 seconds until healthy |
| First start with the image build, base images already there | 50 seconds |
| Start on existing data, with a new container for WordPress | 13 seconds |
| Image size | 1.1 GB, almost all of it the WordPress base image |
