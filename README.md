# Novamira

Connects Cinatra to a WordPress site through the Novamira plugin. Novamira offers the functions of the site as abilities. This connector lists them and runs the ones that only read.

**Install**: add the connector from the Cinatra marketplace on your Extensions page. The WordPress site needs the Novamira plugin with its abilities switched on. The connector is built against Novamira 2.0.5.

**Configuration**: on the setup page, enter the site address, the user name of an administrator who may manage Novamira, and an application password of that user. The connection is saved only after the site has listed its abilities. The password is stored encrypted and never shown again. An organization connects one site. The permalinks of the site must not be set to Plain.

**Usage**: `novamira_abilities_list` returns the abilities with their inputs and the marks the site gives them. `novamira_ability_read` runs one ability, and only if the site marks it read-only and not destructive at that moment. The Novamira settings in WordPress decide which abilities exist.

**Approval in WordPress**: when Novamira keeps a call waiting until a person approves it, the connector returns that state. It does not ask for the result.

**When a call fails**: the connector names the reason, for example a refused password, an address without Novamira, abilities that are switched off, or a site that does not answer within 30 seconds.

**Development**: run `npm install` and then `npm test`. The tests do not use the network.

## Works with

- WordPress sites with the Novamira plugin

## Capabilities

- List the abilities of a WordPress site with their inputs and marks
- Run the abilities that the site marks as read-only
