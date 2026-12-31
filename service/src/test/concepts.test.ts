import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { Preset, PRESET_GROUPS } from "../concepts.js";

const config = path.resolve(import.meta.dirname, "../../../config/concepts.json");

describe("concept presets", () => {
  it("fill in every text, keep words out of pictures, and name only one project", () => {
    const presets = Object.entries(JSON.parse(readFileSync(config, "utf8")) as Record<string, unknown>);
    expect(presets.length).toBeGreaterThan(5);
    expect([...new Set(presets.map(([, c]) => (c as { group: string }).group))]).toEqual([...PRESET_GROUPS]);
    for (const [id, raw] of presets) {
      const c = Preset.parse(raw);
      for (const [k, v] of Object.entries(c)) expect(v, `${id}.${k}`).not.toBe("");
      expect([c.image, c.models].every((t) => t.endsWith("no text, no logo")), id).toBe(true);
      if (id !== "forge-and-fender") expect(JSON.stringify(c), id).not.toMatch(/forge|fender/i);
    }
  });
});
