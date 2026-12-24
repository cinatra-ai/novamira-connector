# Novamira

Connects Cinatra to a WordPress site through the Novamira plugin. Novamira offers the functions of the site as abilities.

**Status**: this version saves the connection to a site. It has no tools yet; the ones that read through the abilities of the site come next.

**Install**: add the connector from the Cinatra marketplace on your Extensions page. The WordPress site needs the Novamira plugin with its abilities switched on. The connector is built against Novamira 2.0.5.

**Configuration**: on the setup page, enter the site address, the user name of an administrator who may manage Novamira, and an application password of that user. The connection is saved only after the site has accepted the login. The password is stored encrypted and never shown again. An organization connects one site. The address must start with https, except for a site on the machine that Cinatra runs on. The permalinks of the site must not be set to Plain.

**When a connect fails**: the setup page names the reason, for example a refused password, an address without Novamira, abilities that are switched off, or a site that does not answer within 30 seconds.

**Development**: run `npm install` and then `npm test`. The tests do not use the network. `cinatra/dev/README.md` describes a local WordPress site with Novamira to try the connector on, how to move its pinned version and what to test then.

## Works with

- WordPress sites with the Novamira plugin

## Capabilities

- Connect one WordPress site for the organization, and check or remove the connection
- Name the reason when a site does not accept the connection
