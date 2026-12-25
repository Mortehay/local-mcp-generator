import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Access } from "../access.js";
import { Firewall, type FirewallRequest } from "../firewall.js";

describe("firewall choices", () => {
  let tmp: string;
  let dataDir: string;
  let access: Access;
  let fw: Firewall;
  const read = async () => JSON.parse(await fs.readFile(path.join(dataDir, "firewall.json"), "utf8"));
  const req = (over: Partial<FirewallRequest> = {}): FirewallRequest =>
    ({ enabled: true, modes: { forge: "listed", cam: "listed", ssh: "network", vision: "none" }, ...over });

  beforeEach(async () => {
    tmp = await fs.mkdtemp(path.join(os.tmpdir(), "fw-"));
    dataDir = path.join(tmp, "data");
    access = new Access({ host: "192.168.0.217", receivers: ["192.168.0.247"], webReceivers: [], dataDir }, async () => []);
    await access.start();
    fw = new Firewall({ dataDir, host: "192.168.0.217", port: 8765 }, access);
    await fw.start();
  });
  afterEach(async () => {
    access.stop();
    await fs.rm(tmp, { recursive: true, force: true });
  });

  it("turns each switch into the addresses the helper opens the port to", async () => {
    await fw.set(req());
    const saved = await read();
    expect(saved.enabled).toBe(true);
    expect(saved.rules).toEqual({ forge: ["192.168.0.247"], cam: ["192.168.0.247"], ssh: ["192.168.0.0/24"], vision: [] });
  });

  it("follows the Access lists: a computer added there is let through the listed ports", async () => {
    await fw.set(req());
    await access.add("web", "192.168.0.30", "tablet");
    await new Promise((r) => setTimeout(r, 50));
    expect((await read()).rules.forge).toEqual(["192.168.0.247", "192.168.0.30"]);
    expect((await read()).rules.ssh).toEqual(["192.168.0.0/24"]);
  });

  it("asks before closing SSH to everyone while the firewall is on", async () => {
    await expect(fw.set(req({ modes: { forge: "listed", cam: "none", ssh: "none", vision: "none" } }))).rejects.toThrow(/Confirm/);
    await fw.set(req({ modes: { forge: "listed", cam: "none", ssh: "none", vision: "none" }, confirmNoSsh: true }));
    expect((await read()).rules.ssh).toEqual([]);
  });

  it("says when the helper isn't installed, and when it hasn't applied the last change yet", async () => {
    expect((await fw.view()).helper).toEqual({ installed: false });
    await fs.mkdir(dataDir, { recursive: true });
    const status = (at: string) => fs.writeFile(path.join(dataDir, "firewall-status.json"),
      JSON.stringify({ at, state: "applied", error: null, active: true, rules: [], ports: { forge: ["8765/tcp"] } }));
    await status("2000-01-01T00:00:00+00:00");
    await fw.set(req());
    expect((await fw.view()).helper).toMatchObject({ installed: true, pending: true });
    await status(new Date(Date.now() + 1000).toISOString().replace("Z", "+00:00"));
    expect((await fw.view()).helper).toMatchObject({ installed: true, pending: false, active: true });
  });
});
