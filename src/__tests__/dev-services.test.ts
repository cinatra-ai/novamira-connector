// The development site: what the manifest and compose.yml declare, and the shell
// parts of the image, run here with the outside commands replaced.

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { parse } from "yaml";

type Service = { image: string; container_name: string; ports?: string[]; environment: Record<string, string> };

const root = join(__dirname, "../..");
const read = (path: string) => readFileSync(join(root, path), "utf8");
const manifest = JSON.parse(read("package.json"));
const compose: { name: string; services: Record<string, Service> } = parse(read("cinatra/dev/services/compose.yml"));
const dockerfile = read("cinatra/dev/services/wordpress/Dockerfile");

/** A value with every `${NAME:-default}` replaced by its default. */
const byDefault = (value: string) => value.replace(/\$\{[A-Z_]+:-([^}]*)\}/g, "$1");

describe("the declaration", () => {
  it("names the compose file, and keeps the site out of the package", () => {
    expect(manifest.cinatra.devServices).toBe("./cinatra/dev/services/compose.yml");
    expect(manifest.files).toContain("!cinatra/dev");
  });

  it("brings up the site at the documented address, on this machine only", () => {
    const { novamira, "novamira-db": database } = compose.services;
    expect(byDefault(novamira.container_name)).toBe("cinatra-novamira-1");
    expect(byDefault(novamira.environment.NOVAMIRA_DEV_URL)).toBe("http://localhost:8090");
    expect(novamira.environment.NOVAMIRA_DEV_ADMIN_USER).toBe("admin");
    expect(novamira.ports?.map(byDefault)).toEqual(["127.0.0.1:8090:80"]);
    expect(database.ports).toBeUndefined();
  });

  it("uses no name and no port of the WordPress and Drupal development sites", () => {
    expect(compose.name).toBe("cinatra-novamira-dev");
    for (const service of Object.values(compose.services)) {
      expect(byDefault(service.container_name)).toMatch(/^cinatra-novamira-/);
      for (const port of service.ports ?? []) expect(byDefault(port)).not.toMatch(/:(8080|3307|8082|3308):/);
    }
  });

  it("binds both images to a digest", () => {
    expect(compose.services["novamira-db"].image).toMatch(/@sha256:[0-9a-f]{64}$/);
    expect(dockerfile.match(/^FROM .*/gm)).toEqual([expect.stringMatching(/@sha256:[0-9a-f]{64}$/)]);
  });
});

/** Does what `sha256sum -c -` does, on every system. */
const SHA256SUM = `[ "$*" = "-c -" ] || exit 2
exec ${JSON.stringify(process.execPath)} --input-type=commonjs -e '
const [expected, file] = require("fs").readFileSync(0, "utf8").trim().split(/ +/);
const found = require("crypto").createHash("sha256").update(require("fs").readFileSync(file)).digest("hex");
process.exit(found === expected ? 0 : 1);'`;

describe("the shell parts of the image", () => {
  let box: string;
  const at = (path: string) => join(box, path);

  /** Puts a command of this name in front of the real one. */
  const command = (name: string, script: string) => {
    writeFileSync(at(`bin/${name}`), `#!/bin/bash\n${script}\n`);
    chmodSync(at(`bin/${name}`), 0o755);
  };
  const shell = (script: string, env: Record<string, string>) =>
    spawnSync("bash", ["-c", script], {
      encoding: "utf8",
      env: { ...process.env, PATH: `${at("bin")}:${process.env.PATH}`, BOX: box, ...env },
    });

  beforeEach(() => {
    box = mkdtempSync(join(tmpdir(), "novamira-dev-"));
    mkdirSync(at("bin"));
  });
  afterEach(() => rmSync(box, { recursive: true, force: true }));

  describe.each([
    ["wp-cli", "WP_CLI_SHA256", "usr/local/bin/wp"],
    ["Novamira", "NOVAMIRA_SHA256", "opt/novamira/novamira.php"],
  ])("the build step that downloads %s", (_name, checksum, result) => {
    const step = dockerfile
      .replace(/\\\n/g, "")
      .split("\n")
      .find((line) => line.startsWith("RUN ") && line.includes(checksum))!;
    const build = (sha256: string) => {
      for (const folder of ["tmp", "opt", "usr/local/bin"]) mkdirSync(at(folder), { recursive: true });
      command("curl", 'printf download > "$2"');
      command("sha256sum", SHA256SUM);
      command("php", 'umask 0; mkdir "$BOX/opt/novamira" && touch "$BOX/opt/novamira/novamira.php"');
      const script = step.slice("RUN ".length).replace(/\/(?=(tmp|opt|usr\/local\/bin)\/)/g, `${box}/`);
      return shell(script, { WP_CLI_VERSION: "1", NOVAMIRA_VERSION: "1", [checksum]: sha256 });
    };

    it("goes on with the right checksum", () => {
      expect(build(createHash("sha256").update("download").digest("hex")).status).toBe(0);
      expect(existsSync(at(result))).toBe(true);
      // Root makes it, and only the owner may write.
      expect(statSync(at(result)).mode & 0o022).toBe(0);
      expect(statSync(join(at(result), "..")).mode & 0o022).toBe(0);
    });

    it("stops the build with a wrong checksum", () => {
      expect(build("0".repeat(64)).status).not.toBe(0);
      expect(existsSync(at(result))).toBe(false);
    });
  });

  it("leaves what a start uses to root, and runs as the user of the web server", () => {
    const instructions = dockerfile.replace(/^#.*\n/gm, "");
    // The build runs as root, and nothing it makes is given to another user.
    expect(instructions.match(/chown.*/g)).toEqual(["chown -R root:root /usr/src/wordpress"]);
    expect(instructions.match(/^(COPY|ADD) .*/gm)).toEqual(["COPY --chmod=755 start.sh /usr/local/bin/apache2-with-novamira"]);
    // The start does not, so the installed plugin belongs to the user who copies it.
    expect(instructions.match(/^USER .*/gm)).toEqual(["USER www-data"]);
    expect(instructions.trimEnd().endsWith("\nUSER www-data")).toBe(true);
    expect(compose.services.novamira).not.toHaveProperty("user");
  });

  describe("the start script", () => {
    const plugin = "site/wp-content/plugins/novamira/novamira.php";
    const start = () => {
      const script = read("cinatra/dev/services/wordpress/start.sh")
        .replace("SITE=/var/www/html", `SITE=${at("site")}`)
        .replace("cp -r /opt/novamira", `cp -r ${at("opt/novamira")}`);
      writeFileSync(at("calls"), "");
      const { status } = shell(script, {
        NOVAMIRA_DEV_URL: "http://localhost:8090",
        NOVAMIRA_DEV_ADMIN_USER: "admin",
        NOVAMIRA_DEV_ADMIN_PASSWORD: "admin",
      });
      return { status, calls: readFileSync(at("calls"), "utf8") };
    };

    beforeEach(() => {
      mkdirSync(at("site/wp-content/plugins"), { recursive: true });
      mkdirSync(at("opt/novamira"), { recursive: true });
      writeFileSync(at("opt/novamira/novamira.php"), "first");
      command("php", "exit 0");
      command("apache2-foreground", 'echo apache >> "$BOX/calls"');
      command(
        "wp",
        `shift; echo "$*" >> "$BOX/calls"
case "$*" in
  "core is-installed") [ -e "$BOX/installed" ] ;;
  "core install"*) [ ! -e "$BOX/installed" ] && touch "$BOX/installed" ;;
  "plugin activate novamira") [ -e "$BOX/${plugin}" ] ;;
  # PHP ends with an error only when the code passes the answer of the plugin on.
  "eval exit( novamira_enable_ai_abilities() ? 0 : 1 );") [ ! -e "$BOX/refused" ] ;;
esac`,
      );
    });

    it("installs WordPress, switches on the abilities and then starts Apache", () => {
      const { status, calls } = start();
      expect(status).toBe(0);
      expect(calls).toMatch(/core install [\s\S]*plugin activate novamira\neval [\s\S]*novamira_enable_ai_abilities\(\)[\s\S]*\napache\n$/);
    });

    it("can run again: the site stays, and gets the plugin of the image", () => {
      start();
      writeFileSync(at("opt/novamira/novamira.php"), "second");
      mkdirSync(at("site/wp-content/plugins/.novamira"));
      const { status, calls } = start();
      expect(status).toBe(0);
      expect(calls).not.toContain("core install");
      expect(calls).toContain("novamira_enable_ai_abilities()");
      expect(readFileSync(at(plugin), "utf8")).toBe("second");
      expect(existsSync(at("site/wp-content/plugins/.novamira"))).toBe(false);
    });

    it("does not start Apache when the plugin refuses to switch on its abilities", () => {
      writeFileSync(at("refused"), "");
      const { status, calls } = start();
      expect(status).not.toBe(0);
      expect(calls).toContain("novamira_enable_ai_abilities()");
      expect(calls).not.toContain("apache");
    });
  });
});
