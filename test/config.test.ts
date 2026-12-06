import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { loadEnvFile } from "../src/config.js";

describe(".env loading", () => {
  const keys = ["ETHERATE_T_KEY", "ETHERATE_T_QUOTED", "ETHERATE_T_SHELL"];
  afterEach(() => {
    for (const k of keys) delete process.env[k];
  });

  it("skips blank values, so a leftover KEY= doesn't hide the real one", () => {
    const dir = mkdtempSync(join(tmpdir(), "etherate-env-"));
    const file = join(dir, ".env");
    writeFileSync(file, ["ETHERATE_T_KEY=", "# ETHERATE_T_KEY=commented", "ETHERATE_T_KEY=abc123", 'ETHERATE_T_QUOTED=" spaced "', "ETHERATE_T_SHELL=from-file"].join("\n"));
    process.env.ETHERATE_T_SHELL = "from-shell";
    try {
      loadEnvFile(file);
      expect(process.env.ETHERATE_T_KEY).toBe("abc123");
      expect(process.env.ETHERATE_T_QUOTED).toBe("spaced");
      expect(process.env.ETHERATE_T_SHELL).toBe("from-shell");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
