// The development site: what the manifest and compose.yml declare, and the shell
// parts of the image, run here with the outside commands replaced.

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { parse } from "yaml";
import { LOCAL_SITE } from "../dev-setup";

type Service = { image: string; container_name: string; ports?: string[]; environment: Record<string, string> };

const root = join(__dirname, "../..");
const read = (path: string) => readFileSync(join(root, path), "utf8");
const manifest = JSON.parse(read("package.json"));
const compose: { name: string; services: Record<string, Service> } = parse(read("cinatra/dev/services/compose.yml"));
const dockerfile = read("cinatra/dev/services/wordpress/Dockerfile");

/** A value with every `${NAME:-default}` replaced by its default. */
const byDefault = (value: string) => value.replace(/\$\{[A-Z_]+:-([^}]*)\}/g, "$1");

describe("the declaration", () => {
  it("names the compose file and the hook, and keeps the site out of the package", () => {
    expect(manifest.cinatra.devServices).toBe("./cinatra/dev/services/compose.yml");
    expect(manifest.cinatra.devSetup).toBe("./src/dev-setup");
    expect(manifest.exports["./src/dev-setup"]).toBe("./src/dev-setup.ts");
    expect(manifest.files).toContain("!cinatra/dev");
  });

  it("brings up the site the hook looks for, on this machine only", () => {
    const { novamira, "novamira-db": database } = compose.services;
    expect(byDefault(novamira.container_name)).toBe(LOCAL_SITE.containerName);
    expect(byDefault(novamira.environment.NOVAMIRA_DEV_URL)).toBe(LOCAL_SITE.siteUrl);
    expect(novamira.environment.NOVAMIRA_DEV_ADMIN_USER).toBe(LOCAL_SITE.userName);
    expect(novamira.ports?.map(byDefault)).toEqual([`127.0.0.1:${new URL(LOCAL_SITE.siteUrl).port}:80`]);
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
      command("php", 'mkdir "$BOX/opt/novamira" && touch "$BOX/opt/novamira/novamira.php"');
      command("chown", "");
      const script = step.slice("RUN ".length).replace(/\/(?=(tmp|opt|usr\/local\/bin)\/)/g, `${box}/`);
      return shell(script, { WP_CLI_VERSION: "1", NOVAMIRA_VERSION: "1", [checksum]: sha256 });
    };

    it("goes on with the right checksum", () => {
      expect(build(createHash("sha256").update("download").digest("hex")).status).toBe(0);
      expect(existsSync(at(result))).toBe(true);
    });

    it("stops the build with a wrong checksum", () => {
      expect(build("0".repeat(64)).status).not.toBe(0);
      expect(existsSync(at(result))).toBe(false);
    });
  });

  describe("the start script", () => {
    const plugin = "site/wp-content/plugins/novamira/novamira.php";
    const start = () => {
      const script = read("cinatra/dev/services/wordpress/start.sh")
        .replace("SITE=/var/www/html", `SITE=${at("site")}`)
        .replace("cp -a /opt/novamira", `cp -a ${at("opt/novamira")}`);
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
      command("runuser", 'shift 3; exec "$@"');
      command("apache2-foreground", 'echo apache >> "$BOX/calls"');
      command(
        "wp",
        `shift; echo "$*" >> "$BOX/calls"
case "$*" in
  "core is-installed") [ -e "$BOX/installed" ] ;;
  "core install"*) [ ! -e "$BOX/installed" ] && touch "$BOX/installed" ;;
  "plugin activate novamira") [ -e "$BOX/${plugin}" ] ;;
esac`,
      );
    });

    it("installs WordPress, switches on the abilities and then starts Apache", () => {
      const { status, calls } = start();
      expect(status).toBe(0);
      expect(calls).toMatch(/core install .*plugin activate novamira\neval .*novamira_enable_ai_abilities\(\).*\napache\n$/s);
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

    it("does not start Apache when the abilities stay off", () => {
      command("wp", 'case "$*" in *" eval "*) exit 1 ;; esac');
      const { status, calls } = start();
      expect(status).not.toBe(0);
      expect(calls).not.toContain("apache");
    });
  });
});
