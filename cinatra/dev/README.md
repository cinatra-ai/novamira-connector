# Development site

`cinatra/dev/services/compose.yml` starts WordPress 6.9 with Novamira 2.0.5 and a database, for local work on this connector. It needs Docker. Every login in the file is a fixed development value, and Novamira can run PHP, so never use it for production.

1. Start: `docker compose -f cinatra/dev/services/compose.yml up -d --wait`. The site answers on `http://localhost:8090`. The demo setup of Cinatra (`make setup-demo`) starts the same file once this connector is one of its development extensions, because `package.json` names it in `cinatra.devServices`.
2. Sign in at `http://localhost:8090/wp-admin/` as `admin` with the password `admin`. WordPress is installed, Novamira is active and its abilities are switched on.
3. Stop: `docker compose -f cinatra/dev/services/compose.yml down`. Add `-v` to delete the data too.

Each start puts the plugin of the image into the site and switches the abilities on again. WordPress does not run as root, so PHP code cannot change the plugin in the image. Everything else in the site stays: content, users, passwords and every other file, also one that PHP code run through Novamira has left. For a clean site, delete the data.

| Variable | Default | Meaning |
|---|---|---|
| `NOVAMIRA_DEV_HTTP_PORT` | `8090` | Port of the site on this machine |
| `NOVAMIRA_DEV_CONTAINER_PREFIX` | `cinatra-novamira` | Start of both container names |

The project name, the container names and the port differ from those of the WordPress connector's development site, so both can run at the same time.

## Connect Cinatra

A development start of Cinatra connects this site by itself (`src/dev-setup.ts`, named in `cinatra.devSetup`). It needs the container `cinatra-novamira-1` and an owner of the Cinatra installation, so it works from the first start after the first administrator has signed up. It follows another `NOVAMIRA_DEV_HTTP_PORT`, but not another container prefix. It makes an application password for `admin` whose name starts with `cinatra-dev-setup-`, and makes a new one only when the site refuses the saved one, the saved one is gone or the port changed. It removes the old one, and one it could not save. It never replaces a connection that a person saved, also not one to this site. A connection saved or removed on the setup page leaves the password of the development setup in WordPress. After a disconnect on the setup page, the next start connects the site again while it runs.

By hand:

1. `docker exec cinatra-novamira-1 wp --path=/var/www/html user application-password create admin cinatra --porcelain` prints a new application password.
2. Enter `http://localhost:8090`, `admin` and this password on the setup page of the connector.

## Move the pinned versions

The versions and checksums are in `cinatra/dev/services/wordpress/Dockerfile`, each version beside its SHA-256. The build stops when a download does not match. To move Novamira:

1. Find the latest release on `https://github.com/use-novamira/novamira/releases`. Download its `novamira-<version>.zip`, not the source code archive.
2. Compare the digest GitHub shows for this file with `shasum -a 256 novamira-<version>.zip`. Change `NOVAMIRA_VERSION` and `NOVAMIRA_SHA256` together, and the version named in this file and in the README of the repository.
3. Read `Requires at least` and `Requires PHP` in the `novamira.php` of the release. Move the base image when it is too old.
4. Run `npm test`, then start the site, once on the data of the old version and once after `down -v`.
5. Test on the site: it becomes healthy; the connector connects with an application password and refuses a wrong one; a development start of Cinatra connects it, and the next one changes nothing; with the abilities switched off in WordPress the connector says so; the list of abilities still comes with its marks, and one ability that reads gives a result.

## Measured

On a shared Linux server with 62 GB of memory, on 2026-12-24, with Novamira 2.0.5:

| What | Value |
|---|---|
| Memory of WordPress | 71 MiB after the start, 115 MiB after use |
| Memory of the database | 90 MiB |
| First start, image built | 26 seconds until healthy |
| First start with the image build, base images already there | 48 seconds |
| Restart of the WordPress container | 10 seconds |
| Image size | 1.2 GB, almost all of it the WordPress base image |

On 2026-12-29 it ran at the same time as the development site of the WordPress connector: 73 MiB for WordPress and 121 MiB for the database right after the start, and 30 seconds until healthy, image build included, with the base images already there.
