import { z } from "zod";
import type { PrintInfo } from "./library.js";

export const PrintHeight = z.coerce.number().min(10).max(1000).describe("Height of the print in millimetres, 10-1000");

const COMPONENT = { 5121: 1, 5123: 2, 5125: 4, 5126: 4 } as Record<number, number>;
interface Doc {
  scenes?: { nodes?: number[] }[]; scene?: number;
  nodes?: { mesh?: number; children?: number[]; matrix?: number[]; translation?: number[]; rotation?: number[]; scale?: number[] }[];
  meshes?: { primitives: { indices?: number; mode?: number; attributes: { POSITION: number } }[] }[];
  accessors?: { bufferView?: number; byteOffset?: number; componentType: number; count: number }[];
  bufferViews?: { byteOffset?: number; byteStride?: number }[];
}

/** Every triangle of a GLB we made, as nine numbers each. Our files hold plain, unmoved meshes; anything else is refused. */
export function glbTriangles(glb: Buffer): Float32Array {
  if (glb.toString("latin1", 0, 4) !== "glTF") throw new Error("not a GLB file");
  const jsonLength = glb.readUInt32LE(12);
  const doc = JSON.parse(glb.toString("utf8", 20, 20 + jsonLength)) as Doc;
  const binary = 20 + jsonLength + 8;
  if (doc.nodes?.some((n) => n.matrix || n.translation || n.rotation || n.scale)) throw new Error("the GLB moves or scales its parts");
  const at = (index: number, width: number) => {
    const a = doc.accessors![index]!, view = doc.bufferViews![a.bufferView!]!, size = COMPONENT[a.componentType]!;
    const start = binary + (view.byteOffset ?? 0) + (a.byteOffset ?? 0), stride = view.byteStride ?? size * width;
    return { count: a.count, read: (i: number, k: number) => {
      const p = start + i * stride + k * size;
      return a.componentType === 5126 ? glb.readFloatLE(p) : glb.readUIntLE(p, size);
    } };
  };
  const out: number[] = [];
  for (const p of (doc.meshes ?? []).flatMap((m) => m.primitives)) {
    if ((p.mode ?? 4) !== 4) throw new Error("the GLB is not made of triangles");
    const points = at(p.attributes.POSITION, 3), index = p.indices === undefined ? undefined : at(p.indices, 1);
    for (let i = 0; i < (index ?? points).count; i++) {
      const v = index ? index.read(i, 0) : i;
      out.push(points.read(v, 0), points.read(v, 1), points.read(v, 2));
    }
  }
  return Float32Array.from(out);
}

/**
 * Turns a model into a binary STL for a slicer: millimetres, Z up, standing on the plate, centred.
 * Reports whether the surface is closed and how many separate pieces it has.
 */
export function printFile(glb: Buffer, heightMm: number): { stl: Buffer; info: PrintInfo } {
  const t = glbTriangles(glb);
  if (!t.length) throw new Error("the model has no triangles");
  const low = [Infinity, Infinity, Infinity], high = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < t.length; i++) { low[i % 3] = Math.min(low[i % 3]!, t[i]!); high[i % 3] = Math.max(high[i % 3]!, t[i]!); }
  const scale = heightMm / (high[1]! - low[1]!);
  if (!Number.isFinite(scale)) throw new Error("the model is flat");
  const midX = (low[0]! + high[0]!) / 2, midZ = (low[2]! + high[2]!) / 2;

  // Corners are split where the texture has seams, so corners at the same place count as one.
  const ids = new Map<string, number>(), corners = new Int32Array(t.length / 3);
  const points: number[][] = [];
  for (let c = 0; c < corners.length; c++) {
    const [x, y, z] = [t[c * 3]!, t[c * 3 + 1]!, t[c * 3 + 2]!];
    const key = `${x},${y},${z}`;
    let id = ids.get(key);
    if (id === undefined) { id = points.length; ids.set(key, id); points.push([(x - midX) * scale, -(z - midZ) * scale, (y - low[1]!) * scale]); }
    corners[c] = id;
  }

  const piece = Int32Array.from(points, (_, i) => i);
  const root = (i: number) => { while (piece[i] !== i) { piece[i] = piece[piece[i]!]!; i = piece[i]!; } return i; };
  // On a closed surface every edge is used once in each direction.
  const edges = new Map<number, number>();
  const solid: [number, number, number][] = [];
  for (let c = 0; c < corners.length; c += 3) {
    const tri: [number, number, number] = [corners[c]!, corners[c + 1]!, corners[c + 2]!];
    if (tri[0] === tri[1] || tri[1] === tri[2] || tri[2] === tri[0]) continue;
    solid.push(tri);
    for (let k = 0; k < 3; k++) {
      const a = tri[k]!, b = tri[(k + 1) % 3]!, key = Math.min(a, b) * points.length + Math.max(a, b);
      edges.set(key, (edges.get(key) ?? 0) + (a < b ? 1 : -1));
      piece[root(a)] = root(b);
    }
  }
  const openEdges = [...edges.values()].filter((n) => n !== 0).length;
  // The surface around a hollow faces inwards, so its volume comes out negative.
  const volumes = new Map<number, number>();
  for (const tri of solid) {
    const [a, b, c] = tri.map((i) => points[i]!) as [number[], number[], number[]];
    const v = a[0]! * (b[1]! * c[2]! - b[2]! * c[1]!) + a[1]! * (b[2]! * c[0]! - b[0]! * c[2]!) + a[2]! * (b[0]! * c[1]! - b[1]! * c[0]!);
    volumes.set(root(tri[0]), (volumes.get(root(tri[0])) ?? 0) + v);
  }
  const hollows = openEdges ? 0 : [...volumes.values()].filter((v) => v < 0).length;

  const stl = Buffer.alloc(84 + solid.length * 50);
  stl.write("Forge Assets, millimetres, Z up", 0, "latin1");
  stl.writeUInt32LE(solid.length, 80);
  solid.forEach((tri, n) => {
    const [a, b, c] = tri.map((i) => points[i]!) as [number[], number[], number[]];
    const u = b.map((v, k) => v - a[k]!), w = c.map((v, k) => v - a[k]!);
    const normal = [u[1]! * w[2]! - u[2]! * w[1]!, u[2]! * w[0]! - u[0]! * w[2]!, u[0]! * w[1]! - u[1]! * w[0]!];
    const length = Math.hypot(...normal) || 1;
    [...normal.map((v) => v / length), ...a, ...b, ...c].forEach((v, k) => stl.writeFloatLE(v, 84 + n * 50 + k * 4));
  });
  const mm = (n: number) => Math.round(n * 10) / 10;
  return { stl, info: {
    widthMm: mm((high[0]! - low[0]!) * scale), depthMm: mm((high[2]! - low[2]!) * scale), heightMm: mm(heightMm),
    triangles: solid.length, closed: openEdges === 0, openEdges, pieces: volumes.size - hollows, hollows,
  } };
}
