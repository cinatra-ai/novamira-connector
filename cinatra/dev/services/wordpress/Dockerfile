# WordPress with wp-cli and the Novamira plugin, for ../compose.yml.
#
# The base image is bound to a digest, and each download to a version and a
# sha256: a wrong checksum stops the build. WordPress 6.9 is the first version
# Novamira runs on. How to move the pins: ../../README.md
#
# At a change of the base image:
#   docker buildx imagetools inspect wordpress:6.9-php8.3-apache
FROM wordpress:6.9-php8.3-apache@sha256:5d2c212561c4b5442ebc4d98933a9cbadcf3dee8888ed3fd9ed44667c27cc905

ARG WP_CLI_VERSION=2.12.0
ARG WP_CLI_SHA256=ce34ddd838f7351d6759068d09793f26755463b4a4610a5a5c0a97b68220d85c
RUN set -eux; \
    curl -fsSLo /tmp/wp \
        "https://github.com/wp-cli/wp-cli/releases/download/v${WP_CLI_VERSION}/wp-cli-${WP_CLI_VERSION}.phar"; \
    echo "${WP_CLI_SHA256}  /tmp/wp" | sha256sum -c -; \
    install -m 755 /tmp/wp /usr/local/bin/wp; \
    rm /tmp/wp

# The plugin stays outside the web root: start.sh puts it into the site, so a
# site that is already installed gets a moved version too.
ARG NOVAMIRA_VERSION=2.0.5
ARG NOVAMIRA_SHA256=141edff5f785f819ce52b4b8991e8c5b16aead02d96478484f7b98cc40fb9f44
RUN set -eux; \
    curl -fsSLo /tmp/novamira.zip \
        "https://github.com/use-novamira/novamira/releases/download/v${NOVAMIRA_VERSION}/novamira-${NOVAMIRA_VERSION}.zip"; \
    echo "${NOVAMIRA_SHA256}  /tmp/novamira.zip" | sha256sum -c -; \
    php -r '$zip = new ZipArchive; exit($zip->open("/tmp/novamira.zip") === true && $zip->extractTo("/opt") ? 0 : 1);'; \
    test -f /opt/novamira/novamira.php; \
    chmod -R u=rwX,go=rX /opt/novamira; \
    rm /tmp/novamira.zip

# The entrypoint of the base image puts WordPress and wp-config.php in place and
# then runs the command. It does so only for a command whose name starts with
# `apache2`, hence the name.
COPY --chmod=755 start.sh /usr/local/bin/apache2-with-novamira
CMD ["apache2-with-novamira"]

# Novamira runs any PHP it is asked to run. So nothing in the container runs as
# root, and what a start uses belongs to root: the plugin above and the copy of
# WordPress in the base image. PHP code can change the site, but not these.
RUN chown -R root:root /usr/src/wordpress
USER www-data
