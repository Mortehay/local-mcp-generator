import fs from "node:fs/promises";
import path from "node:path";
import { sha256 } from "./hashes.js";

export type Graph = Record<string, { class_type: string; inputs: Record<string, unknown>; _meta?: unknown }>;

export interface LoadedWorkflow { file: string; sha256: string; graph: Graph }

/** Reads a saved API-format workflow. The service never accepts a workflow from a caller. */
export async function loadWorkflow(dir: string, file: string): Promise<LoadedWorkflow> {
  const raw = await fs.readFile(path.join(dir, file), "utf8");
  return { file, sha256: sha256(raw), graph: JSON.parse(raw) as Graph };
}

/** Sets named values; a missing node or input is a bug in the workflow file, so it throws. */
export function fill(graph: Graph, values: Record<string, unknown>): Graph {
  for (const [key, value] of Object.entries(values)) {
    const [node, input] = key.split(".") as [string, string];
    const n = graph[node];
    if (!n || !(input in n.inputs)) throw new Error(`workflow has no input ${key}`);
    n.inputs[input] = value;
  }
  return graph;
}

/**
 * Adds one copy of the reference fragment per image, chaining the guider's
 * positive and negative conditioning through each ReferenceLatent pair.
 */
export function addReferences(graph: Graph, fragment: Graph, uploadedNames: string[]): Graph {
  let positive: unknown = graph.guider!.inputs.positive;
  let negative: unknown = graph.guider!.inputs.negative;
  uploadedNames.forEach((name, k) => {
    const prefix = `ref${k + 1}_`;
    for (const [id, node] of Object.entries(structuredClone(fragment))) {
      for (const [inp, v] of Object.entries(node.inputs)) {
        if (v === "@positive") node.inputs[inp] = positive;
        else if (v === "@negative") node.inputs[inp] = negative;
        else if (Array.isArray(v) && typeof v[0] === "string" && v[0] in fragment) node.inputs[inp] = [prefix + v[0], v[1]];
      }
      graph[prefix + id] = node;
    }
    graph[`${prefix}load`]!.inputs.image = name;
    positive = [`${prefix}positive`, 0];
    negative = [`${prefix}negative`, 0];
  });
  graph.guider!.inputs.positive = positive;
  graph.guider!.inputs.negative = negative;
  return graph;
}

/**
 * Adds the background removal to a graph that draws a picture, so both run as one: ComfyUI drops the models
 * a run doesn't use, and separate runs would read the drawing models from the disk again for every picture.
 */
export function addCutout(graph: Graph, fragment: Graph): Graph {
  const { load: _picture, ...nodes } = structuredClone(fragment);
  for (const [id, node] of Object.entries(nodes)) {
    for (const [input, v] of Object.entries(node.inputs)) {
      if (Array.isArray(v)) node.inputs[input] = v[0] === "load" ? graph.save!.inputs.images : [`cut_${v[0]}`, v[1]];
    }
    graph[`cut_${id}`] = node;
  }
  return graph;
}

/** Lists model files a graph loads, as paths under the models folder. */
export function modelFiles(graph: Graph): string[] {
  const where: Record<string, [string, string]> = {
    UNETLoader: ["unet_name", "diffusion_models"],
    CLIPLoader: ["clip_name", "text_encoders"],
    VAELoader: ["vae_name", "vae"],
    LoraLoaderModelOnly: ["lora_name", "loras"],
    CheckpointLoaderSimple: ["ckpt_name", "checkpoints"],
    CLIPVisionLoader: ["clip_name", "clip_vision"],
    LoadMoGeModel: ["model_name", "geometry_estimation"],
    LoadBackgroundRemovalModel: ["bg_removal_name", "background_removal"],
  };
  const out = new Set<string>();
  for (const n of Object.values(graph)) {
    const w = where[n.class_type];
    if (w) out.add(`${w[1]}/${String(n.inputs[w[0]])}`);
  }
  return [...out];
}
