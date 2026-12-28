import path from "node:path";
import { z } from "zod";

export const NAME_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
export const VERSION_RE = /^v\d{3}$/;
export const FILE_RE = /^[a-z0-9][a-z0-9_-]*(?:\.[a-z0-9]+)?$/;

export const Name = z.string().max(64).regex(NAME_RE, "use lower-case letters, digits and single dashes, like rivet-beetle");
export const Version = z.string().regex(VERSION_RE, "use a version like v001");

/** A reference: an uploaded reference name, or an existing image as name@v001. */
export const ReferenceId = z.string().max(70).regex(
  /^[a-z0-9]+(?:-[a-z0-9]+)*(?:@v\d{3})?$/,
  "use an uploaded reference name, or an image version like teo@v001",
);

/** Lets a program ask again after a restart or a lost answer without making a second job. */
export const clientRefField = {
  clientRef: z.string().min(1).max(128).regex(/^[\x21-\x7e]+$/, "use printable characters without spaces").optional()
    .describe("Your own id for this request. Sending the same request with the same id again returns the job it already made, even a failed or cancelled one; use a new id to try again"),
};

export const ASSET_TYPES = ["image", "map", "sound", "music", "speech", "mix", "show", "model"] as const;
export type AssetType = (typeof ASSET_TYPES)[number];
export const TYPE_DIRS: Record<AssetType, string> = { image: "images", map: "maps", sound: "sounds", music: "music", speech: "speech", mix: "mixes", show: "shows", model: "models" };

export function versionLabel(n: number): string {
  return `v${String(n).padStart(3, "0")}`;
}

/** Joins checked parts under root and refuses anything that resolves outside it. */
export function safeJoin(root: string, ...parts: string[]): string {
  const full = path.resolve(root, ...parts);
  const base = path.resolve(root);
  if (full !== base && !full.startsWith(base + path.sep)) throw new Error("path escapes the library");
  return full;
}
