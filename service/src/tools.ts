import { MixRequest } from "./mix.js";
import { ShowRequest } from "./show.js";
import { SpeechRequest } from "./speech.js";
import { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { ComfyJobError, ComfyUnavailable } from "./comfy.js";
import { ConceptChange, ConceptInput, ConceptRefused } from "./concepts.js";
import { type Forge, UserError } from "./forge.js";
import { KEYS, MusicRequest, SoundRequest } from "./audio-jobs.js";
import { GiverId, GiverInput, GiverNotFound } from "./givers.js";
import { IMAGE_KINDS, ImageRequest } from "./image.js";
import { ExpandRequest, LoreRequest, SchemaRefused, TextRequest } from "./imagine.js";
import { LlmUnavailable } from "./llm.js";
import { LoreEntryInput, LoreNotFound } from "./lore.js";
import { type Job, RefReused } from "./jobs.js";
import { SpriteAnimate, SpriteCreate, SpriteNotFound, SpriteRefused, SpriteReframe, SpriteReview, SpriteViews } from "./sprites.js";
import { MapRequest } from "./map.js";
import { MODEL_TIME, ModelRequest } from "./model.js";
import { PrintHeight } from "./print.js";
import { NameTaken, NotFound } from "./library.js";
import { log } from "./log.js";
import { ASSET_TYPES, Name, Version } from "./names.js";

type Content = { type: "text"; text: string } | { type: "image"; data: string; mimeType: string };

/** The part of a list to send; giving any of these also gives the total. */
const rowFields = {
  prefix: z.string().max(64).optional().describe("Only names that start with this, e.g. s2-"),
  limit: z.number().int().min(1).max(200).optional().describe("How many to send, 50 unless you say otherwise. Giving prefix, limit or offset changes the answer to { total, offset, limit, … }"),
  offset: z.number().int().min(0).optional().describe("How many to skip"),
};
const paged = (r: { prefix?: string; limit?: number; offset?: number }) => r.prefix !== undefined || r.limit !== undefined || r.offset !== undefined;

const text = (value: unknown): Content => ({ type: "text", text: typeof value === "string" ? value : JSON.stringify(value, null, 2) });

/** Runs a tool body; expected problems become a plain message instead of a crash. */
async function guard(tool: string, body: () => Promise<Content[]>) {
  try {
    return { content: await body() };
  } catch (e) {
    const known = e instanceof UserError || e instanceof ConceptRefused || e instanceof NotFound || e instanceof NameTaken || e instanceof ComfyUnavailable || e instanceof ComfyJobError ||
      e instanceof LlmUnavailable || e instanceof LoreNotFound || e instanceof RefReused || e instanceof SchemaRefused || e instanceof SpriteNotFound || e instanceof SpriteRefused || e instanceof GiverNotFound;
    if (!known) log("tool.error", { tool, error: e instanceof Error ? e.stack : String(e) });
    return { content: [text(known ? (e as Error).message : `Internal error in ${tool}: ${e instanceof Error ? e.message : String(e)}`)], isError: true };
  }
}

export function createMcpServer(forge: Forge): McpServer {
  const server = new McpServer({ name: "forge-assets", version: "0.1.0" }, {
    instructions:
      "Forge Assets makes pictures, 3D models, sound and speech for games and other projects on the owner's own GPU. " +
      `The active concept is ${forge.engine.concepts.active.id}: its style is added to pictures, maps and 3D models. The owner chooses it for everyone in the web page; ` +
      "when your project has its own concept, pass its id as concept in every request. concept_list lists them, and concept_create adds one. Generation is asynchronous: " +
      "generate_* returns a job id; poll job_get every 10-30 s until the state is done, failed or cancelled. " +
      "Download files from the links with the same Authorization header. Never approve assets on your own: only the owner decides. " +
      "For more varied results from a short idea, pass imagine: true to generate_* (a text model writes a different detailed prompt per version), " +
      "or call expand_prompt first to read and edit the long prompts. The project's lore lives in lore_*; useLore: true lets it shape prompts. " +
      "Animated sprites live in sprite_*: sprite_create a set from a picture, sprite_views for a direction, the owner approves it, sprite_animate an action. " +
      "Make only the actions and directions asked for; more can be added or redone at any time.",
  });

  const submitted = (job: Job) => {
    const v = forge.jobView(job);
    return text({
      jobId: job.id, state: job.state, seed: job.request.seed, queue: v.queue,
      ...(v.paused ? { paused: v.paused } : {}),
      next: v.paused ? `${v.paused.title} is paused by the owner. The job is kept and starts after it is resumed; don't send it again or wait for it now.` : `Call job_get with this jobId until it is done; checking about every ${v.checkAgainInSeconds ?? 5} s is enough.`,
    });
  };

  server.registerTool("service_status", {
    title: "Service status",
    description: "The active concept and the others to choose from, ComfyUI state, graphics card, free card memory and disk, which model files are present, and the job queue.",
    inputSchema: z.object({}),
    annotations: { readOnlyHint: true },
  }, async () => guard("service_status", async () => [text(await forge.status())]));

  server.registerTool("generate_image", {
    title: "Generate image",
    description:
      "Queue image generation with FLUX.2 klein 4B. Returns a job id at once; poll job_get. Each result becomes a new version " +
      "(name@v001, v002, …); old versions are never overwritten. Kinds: " + IMAGE_KINDS.join(", ") + ". " +
      "Typical time: about 10 s per 1024×1024 image once the model is loaded, about 60 s more when another kind of job or a transparent job ran before it. A transparent job makes all its versions first and removes backgrounds at the end, so ask for several versions in one job rather than separate jobs.",
    inputSchema: ImageRequest,
  }, async (args) => guard("generate_image", async () => {
    const job = await forge.submitImage(args);
    return [submitted(job)];
  }));

  server.registerTool("generate_map", {
    title: "Generate map",
    description:
      "Queue a map with no writing on it. Positions run from 0 to 1 from the top-left corner. Made in two passes with FLUX.2 klein: " +
      "first the areas and paths, from a guide picture used as a reference; then each place is painted into a small circle at its " +
      "position, so it cannot drift. Saves original.png, final.webp, guide.png, layout-pass.png, layout.json and overlay.png. " +
      "The overlay draws the layout over the art with a ring of 5% of the width around each place; asset_get's preview is the overlay. " +
      "Ellipse rx is a share of the width, ry a share of the height. The game draws names and markers itself. " +
      "Takes about 20 s plus 6 s per place once the model is loaded.",
    inputSchema: MapRequest,
  }, async (args) => guard("generate_map", async () => {
    const job = await forge.submitMap(args);
    return [submitted(job)];
  }));

  server.registerTool("generate_sound", {
    title: "Generate sound effect",
    description:
      "Queue a sound effect with Stable Audio 3 small-sfx. Returns a job id; poll job_get. Each version gets final.webm " +
      "(Opus, for the game), final.m4a (AAC fallback for old Safari), original.flac (untouched master) and waveform.png. " +
      "Mono, 48 kHz, peak at -1 dBFS, leading silence trimmed. With loop: true it is cut into a seamless loop and " +
      "loop-test.webm plays it three times. Typical time: 5-15 s each. You cannot hear the result: ask the owner to listen.",
    inputSchema: SoundRequest,
  }, async (args) => guard("generate_sound", async () => {
    const job = await forge.submitSound(args);
    return [submitted(job)];
  }));

  server.registerTool("generate_music", {
    title: "Generate music",
    description:
      "Queue an instrumental music track with ACE-Step 1.5 (singing is turned off). Returns a job id; poll job_get. " +
      "Files: final.webm (Opus stereo), final.m4a (AAC), original.flac, waveform.png; loops also get loop-test.webm. " +
      "Loudness is set to about -16 LUFS with peaks below -1 dBTP. Loops are cut to whole bars of the given bpm. " +
      "Keys: " + KEYS.join(", ") + ". Typical time: about 1 minute per 90 s track. You cannot hear the result: ask the owner to listen.",
    inputSchema: MusicRequest,
  }, async (args) => guard("generate_music", async () => {
    const job = await forge.submitMusic(args);
    return [submitted(job)];
  }));

  server.registerTool("generate_speech", {
    title: "Generate speech",
    description:
      "Queue an English voice reading your text aloud with Qwen3-TTS, for narration, stories and lines of dialogue. Returns a job id; poll job_get. " +
      "Describe a new voice with voice, or keep an earlier one with sameVoiceAs: name@v001. For a story, find a voice with a short text first and let the owner pick a version, " +
      "then read every part with sameVoiceAs, so the narrator stays the same. No concept is added, so put the mood in the voice description. " +
      "Files: final.webm (Opus mono, 48 kHz), final.m4a (AAC), original.flac, voice-sample.wav (what the voice is copied from), waveform.png. Loudness is about -16 LUFS. " +
      "Texts up to 5000 characters; long ones are read in pieces and joined. Voices are invented from a description; a recording of a real person can't be used. " +
      "You cannot hear the result: ask the owner to listen, also for skipped or wrong words.",
    inputSchema: SpeechRequest,
  }, async (args) => guard("generate_speech", async () => [submitted(await forge.submitSpeech(args))]));

  server.registerTool("audio_mix", {
    title: "Mix speech with music and sounds",
    description:
      "Put a speech version together with music and sounds from the library, as one new asset. The music goes down while the voice speaks. " +
      "Sounds play under the whole mix (throughout) or once at a paragraph of the text, moved by offset. asset_get on the speech gives speech.parts: the text and start of every piece. " +
      "Nothing is generated and no queue is used: it runs on the processor and answers when it is done, in about 10-30 s for a few minutes of speech, so allow a long timeout. " +
      "Keep stories short: at most 30 seconds a piece, about 60 words. Split a longer reading with paragraphs, one mix per part, with a short leadIn and leadOut. " +
      "The settings are kept in the record as mix; send them again with another speech to give a whole story the same atmosphere. " +
      "Files: final.webm (Opus stereo), final.m4a (AAC), original.flac. You cannot hear the result: ask the owner to listen.",
    inputSchema: MixRequest,
  }, async (args) => guard("audio_mix", async () => {
    const { name, version } = await forge.mix(args);
    const a = await forge.getAsset(name, version);
    return [text({ record: a.record, check: a.check, links: a.links })];
  }));

  server.registerTool("show_create", {
    title: "Make a story show",
    description:
      "Turn a mix or speech version and pictures from the library into a story show: a video where pictures change with the text, move slowly and melt into each other. Returns a job id; poll job_get. " +
      "Keep stories short: at most 30 seconds a piece, about 60 words. Tell a longer one as several shows, each from its own mix. " +
      "First make the audio (generate_speech, then audio_mix) and one picture for each paragraph or moment (generate_image, kind story-panel, 1344x768 for a wide show). " +
      "Keep people and things alike by drawing them once and passing that picture as a reference for every scene. Pictures are placed at paragraphs of the text and moved by offset. " +
      "Nothing is generated: it runs on the processor, beside the card's queue, in a little less time than the show lasts. " +
      "Files: final.mp4 (H.264 and AAC, 25 pictures a second, subtitles you can turn on), captions.vtt, poster.webp. The record's scenes give each picture's start and length, " +
      "for a game that shows the pictures itself. The settings are kept in the record as show; send them again to change something. You cannot see or hear the result: ask the owner to watch it.",
    inputSchema: ShowRequest,
  }, async (args) => guard("show_create", async () => [submitted(await forge.submitShow(args))]));

  server.registerTool("generate_model", {
    title: "Generate 3D model",
    description:
      "Queue a textured 3D model (GLB) from a prompt, or from a picture that is already in the library. Give exactly one of prompt and picture. " +
      "From a prompt, FLUX.2 draws the object first and that picture is turned into 3D. Returns a job id; poll job_get. Each version gets " +
      "model.glb (Y up, one mesh, one material with colour, metal, roughness and normal maps), picture.png it was made from, and views.webp: " +
      "the model from the front, one side, the back and the other side, which is asset_get's preview. " +
      "To reuse a good look, make the picture with generate_image, let the owner approve it, then pass it as picture. " +
      "The model has no skeleton and no animation. Sides the picture doesn't show are guessed. " + MODEL_TIME,
    inputSchema: ModelRequest,
  }, async (args) => guard("generate_model", async () => [submitted(await forge.submitModel(args))]));

  server.registerTool("model_print", {
    title: "3D model as a print file",
    description:
      "Get any 3D model version as an STL for a 3D printer, at the height you choose: millimetres, Z up, standing on the plate. " +
      "Returns its size, whether the surface is closed, how many separate pieces it has, warnings, and the download link. " +
      "STL has no colour. Best with models made with detail \"print\".",
    inputSchema: z.object({ name: Name, version: Version, heightMm: PrintHeight }),
    annotations: { readOnlyHint: true },
  }, async ({ name, version, heightMm }) => guard("model_print", async () => {
    const { info, warnings, url } = await forge.modelPrint(name, version, heightMm);
    return [text({ info, warnings, file: url })];
  }));

  server.registerTool("expand_prompt", {
    title: "Expand a short prompt",
    description:
      "Turn a short idea into 1-3 detailed prompts for generate_image, generate_map, generate_sound, generate_music or generate_model, each different. " +
      "Written by a local text model on the processor: about 30-60 s per prompt, longer if the model must load first. Nothing is queued " +
      "or saved; pass a prompt you like to generate_*. The concept's style is still added to images and maps.",
    inputSchema: ExpandRequest,
    annotations: { readOnlyHint: true },
  }, async (args) => guard("expand_prompt", async () => [text(await forge.expand(args))]));

  server.registerTool("text_generate", {
    title: "Text in your own JSON shape",
    description:
      "Have a local text model follow your instruction and answer as JSON that fits your schema: sorting things into fixed groups, pulling facts out of a text, writing prompts in a set form. " +
      "The schema fixes the shape, not whether the answer is right, so check it. No concept or lore is added. Runs on the processor, one request at a time: seconds for a short answer, " +
      "minutes for a long one or when the model must load, so allow a long timeout. Nothing is queued or saved.",
    inputSchema: TextRequest,
    annotations: { readOnlyHint: true },
  }, async (args) => guard("text_generate", async () => [text(await forge.answer(args))]));

  const { concepts } = forge.engine;
  server.registerTool("concept_list", {
    title: "List concepts",
    description: "Every concept (the style and world of a project): id, title, whether it is in use, whether it is a preset or the owner's own, and a preset's group, such as Painting.",
    inputSchema: z.object({}),
    annotations: { readOnlyHint: true },
  }, async () => guard("concept_list", async () => {
    const { active, concepts: all } = concepts.view();
    return [text(all.map(({ id, title, preset, group }) => ({ id, title, inUse: id === active, preset, group })))];
  }));

  server.registerTool("concept_get", {
    title: "Get concept",
    description: "One concept with all its texts.",
    inputSchema: z.object({ concept: Name.optional().describe("Leave out for the one in use") }),
    annotations: { readOnlyHint: true },
  }, async ({ concept }) => guard("concept_get", async () => [text(concepts.get(concept))]));

  server.registerTool("concept_create", {
    title: "Create concept",
    description:
      "Save a new concept. Its id is made from the title. It is not put in use: pass its id as concept in your requests, or ask the owner to " +
      "choose it in the web page's Settings tab. Describe style only in image, figures, maps and models, because these words are added to every request; " +
      "end image and models with \"no text, no logo\".",
    inputSchema: ConceptInput,
  }, async (args) => guard("concept_create", async () => [text(await forge.actions.record("create concept", args.title, () => concepts.create(args)))]));

  server.registerTool("concept_update", {
    title: "Change concept",
    description:
      "Change texts of one of the owner's own concepts; those left out stay as they are, and an empty text adds nothing. The old text is not kept. " +
      "If the concept is in use, the change counts for everyone. Presets, deleting, and choosing the one in use are only in the web page's Settings tab.",
    inputSchema: ConceptChange,
  }, async (args) => guard("concept_update", async () => [text(await forge.actions.record("change concept", args.concept, () => concepts.change(args)))]));

  server.registerTool("lore_list", {
    title: "List lore",
    description: "The lore entries (world, places, characters, factions, creatures, items, events, stories, notes), without their text.",
    inputSchema: z.object({}),
    annotations: { readOnlyHint: true },
  }, async () => guard("lore_list", async () => [text(await forge.listLore())]));

  server.registerTool("lore_get", {
    title: "Get lore entry",
    description: "One lore entry with its full text.",
    inputSchema: z.object({ name: Name }),
    annotations: { readOnlyHint: true },
  }, async ({ name }) => guard("lore_get", async () => [text(await forge.getLore(name))]));

  server.registerTool("lore_write", {
    title: "Write lore entry",
    description:
      "Create a lore entry, or replace one's title, kind and text. A replaced text is kept in the entry's history on the asset computer. " +
      "Use it to store lore the owner gives or approves; don't rewrite the owner's entries unless asked.",
    inputSchema: LoreEntryInput,
  }, async (args) => guard("lore_write", async () => [text(await forge.writeLore(args))]));

  server.registerTool("lore_imagine", {
    title: "Imagine lore",
    description:
      "Queue the big text model to write a new lore entry that is consistent with all existing lore. Returns a job id; poll job_get. " +
      "When done, the job's result names the saved entry; read it with lore_get. Runs on the processor and takes a few minutes; it waits " +
      "in the same queue as generation jobs.",
    inputSchema: LoreRequest,
  }, async (args) => guard("lore_imagine", async () => [submitted(await forge.submitLore(args))]));

  server.registerTool("sprite_create", {
    title: "Create sprite set",
    description:
      "Start a set of sprites from one picture: an animated character, or a vehicle (subject vehicle) as still views. Takes no time and generates nothing. A set is a grid of actions and " +
      "directions that is filled only as asked: next, call sprite_views for the directions wanted.",
    inputSchema: SpriteCreate,
  }, async (args) => guard("sprite_create", async () => [text(await forge.createSprite(args))]));

  server.registerTool("sprite_list", {
    title: "List sprite sets",
    description: "Sprite sets, with the views and animations that are approved or waiting for the owner's review. All of them, unless prefix, limit or offset is given.",
    inputSchema: z.object(rowFields),
    annotations: { readOnlyHint: true },
  }, async (r) => guard("sprite_list", async () => [text(paged(r) ? await forge.findSprites(r) : await forge.listSprites())]));

  server.registerTool("sprite_get", {
    title: "Get sprite set",
    description:
      "One set: every view and animation with its versions, status and links, and the sheets ready to download. There is one sheet per action: a PNG " +
      "with one row per approved direction, and a JSON file in Aseprite's array format (Phaser: load.aseprite), with tags like move-SE and the feet " +
      "as the pivot. Links need the same Authorization header as MCP.",
    inputSchema: z.object({ name: Name }),
    annotations: { readOnlyHint: true },
  }, async ({ name }) => guard("sprite_get", async () => [text(await forge.getSprite(name))]));

  server.registerTool("sprite_views", {
    title: "Draw sprite views",
    description:
      "Queue still pictures of the set's character or vehicle heading in the given directions; animations start from them. Returns a job id; poll job_get. " +
      "Vehicle views have a see-through background; the middle of the wheels' ground area is always on the set's pivot, and the diagonal views share one scale. notTurned marks one that probably still points the way the source picture does. " +
      "About 40 s per view, plus about 2 min to load the model. The owner must approve a view (sprite_review) before it can be animated.",
    inputSchema: SpriteViews,
  }, async (args) => guard("sprite_views", async () => [submitted(await forge.submitSpriteViews(args))]));

  server.registerTool("sprite_animate", {
    title: "Animate a sprite",
    description:
      "Queue one action in one or more directions, each as a new version of that cell; other cells stay as they are. Directions need an approved view. Vehicles can't be animated. " +
      "Actions: move, run, idle, ladder-up and ladder-down loop. crouch and open end in a pose and stay there, and death ends lying down; the rest return to the stance. " +
      "close and ladder-down are made in seconds by playing the approved open and ladder-up of that direction backwards. ladder-up is best seen from behind (N). " +
      "Projectiles, magic effects, doors and ladders are not drawn. do-something needs detail; with a label it gets its own row and sheet, named do-something.label, and loop or stays says how it ends. Returns a job id; poll job_get. " +
      "About 3.5 min per direction and version, plus about 2 min to load the model. To change a result, call again with a detail that corrects it.",
    inputSchema: SpriteAnimate,
  }, async (args) => guard("sprite_animate", async () => [submitted(await forge.submitSpriteAnimate(args))]));

  server.registerTool("sprite_reframe", {
    title: "Re-pick sprite frames",
    description: "Make a new version of an animation with other frames of the same clip: another number of frames, or exact ones. Takes a second; nothing is generated.",
    inputSchema: SpriteReframe,
  }, async (args) => guard("sprite_reframe", async () => [text(await forge.reframeSprite(args))]));

  server.registerTool("sprite_review", {
    title: "Record the owner's sprite review",
    description:
      "Record the OWNER's decision on a view (leave action out) or an animation; give label for a labelled do-something. Approving a version puts it in the sheet instead of the one before; " +
      "approving an older version goes back to it. Only call this with a decision the owner has stated in this conversation, never on your own judgement. " +
      "One other case is allowed: a project's own admin page may call this when the owner clicks Approve there, for exactly the version clicked, never automatically or in bulk.",
    inputSchema: SpriteReview,
  }, async (args) => guard("sprite_review", async () => [text(await forge.reviewSprite(args))]));

  server.registerTool("job_get", {
    title: "Get job",
    description: "State (queued, running, processing, done, failed, cancelled), progress, error, and the versions made so far. " +
      "Other computers share the one graphics card, so a job may wait its turn. While waiting, queue gives its position, the jobs ahead " +
      "and rough estimates in seconds, including model loads; checkAgainInSeconds says how long to wait before asking again. " +
      "paused means the owner put that task giver on hold: the job is kept, and there is no use in polling. " +
      "A job running when the service restarted is resumed, not lost.",
    inputSchema: z.object({ jobId: z.uuid() }),
    annotations: { readOnlyHint: true },
  }, async ({ jobId }) => guard("job_get", async () => [text(forge.getJob(jobId))]));

  server.registerTool("job_list", {
    title: "List jobs",
    description: "Recent jobs, newest first. With prefix, offset or clientRef the answer is { total, offset, limit, jobs }; otherwise a plain list.",
    inputSchema: z.object({
      state: z.enum(["queued", "running", "processing", "done", "failed", "cancelled"]).optional(),
      limit: z.number().int().min(1).max(100).default(20),
      prefix: rowFields.prefix.describe("Only jobs whose asset or sprite set name starts with this, e.g. s2-"),
      offset: rowFields.offset,
      clientRef: z.string().max(128).optional().describe("Only jobs made with this clientRef, by anyone"),
    }),
    annotations: { readOnlyHint: true },
  }, async (r) => guard("job_list", async () => [
    text(r.prefix !== undefined || r.offset !== undefined || r.clientRef !== undefined ? forge.findJobs(r) : forge.listJobs(r.state, r.limit)),
  ]));

  server.registerTool("job_cancel", {
    title: "Cancel job",
    description: "Cancel a queued or running job. Versions already finished are kept. Returns the job's final state.",
    inputSchema: z.object({ jobId: z.uuid() }),
    annotations: { destructiveHint: false },
  }, async ({ jobId }) => guard("job_cancel", async () => [text(await forge.cancelJob(jobId))]));

  server.registerTool("queue_givers", {
    title: "List task givers",
    description: "The projects and people who give this service work, how their jobs are recognised, how many run, wait or are on hold, and who is paused. " +
      "others is everybody not listed.",
    inputSchema: z.object({}),
    annotations: { readOnlyHint: true },
  }, async () => guard("queue_givers", async () => [text(forge.listGivers())]));

  server.registerTool("queue_pause", {
    title: "Pause a task giver",
    description: "Put one task giver's jobs on hold so the others get the graphics card. Waiting jobs and new ones are kept in order until queue_resume; " +
      "the job already running is finished. Only when the owner asks for it.",
    inputSchema: GiverId,
    annotations: { destructiveHint: false, idempotentHint: true },
  }, async ({ giver }) => guard("queue_pause", async () => [text(await forge.pauseGiver(giver, true))]));

  server.registerTool("queue_resume", {
    title: "Resume a task giver",
    description: "Let a paused task giver's jobs run again, in the order they had. Only when the owner asks for it: a pause is the owner's decision, so never lift it to get your own jobs done.",
    inputSchema: GiverId,
    annotations: { destructiveHint: false, idempotentHint: true },
  }, async ({ giver }) => guard("queue_resume", async () => [text(await forge.pauseGiver(giver, false))]));

  server.registerTool("queue_giver_set", {
    title: "Add or change a task giver",
    description: "Say how a project's or person's jobs are recognised, by how their asset names start or by whose token asked, so they can be paused as a group. " +
      "Each task giver also gets its own fair share of the queue. Only when the owner asks for it.",
    inputSchema: GiverInput,
    annotations: { destructiveHint: false, idempotentHint: true },
  }, async (args) => guard("queue_giver_set", async () => [text(await forge.setGiver(args))]));

  server.registerTool("asset_list", {
    title: "List assets",
    description: "Assets in the library with their versions, review status, and what the automatic check found (see asset_check). A full list is long: use prefix, limit and offset, which count names, not versions.",
    inputSchema: z.object({
      type: z.enum(ASSET_TYPES).optional(),
      kind: z.string().max(32).optional(),
      status: z.enum(["new", "approved", "rejected"]).optional(),
      search: z.string().max(64).optional().describe("Part of a name"),
      ...rowFields,
    }),
    annotations: { readOnlyHint: true },
  }, async (f) => guard("asset_list", async () => [text(paged(f) ? await forge.findAssets(f) : await forge.listAssets(f))]));

  server.registerTool("asset_get", {
    title: "Get asset",
    description: "One version's record (prompt, seed, models, hashes), download links, and a preview picture of at most 768 px. " +
      "Download links need the same Authorization header as MCP.",
    inputSchema: z.object({ name: Name, version: Version }),
    annotations: { readOnlyHint: true },
  }, async ({ name, version }) => guard("asset_get", async () => {
    const a = await forge.getAsset(name, version);
    const out: Content[] = [text({ record: a.record, check: a.check, links: a.links })];
    if (a.preview) out.push({ type: "image", data: a.preview.toString("base64"), mimeType: "image/webp" });
    return out;
  }));

  server.registerTool("asset_check", {
    title: "Check a version for flaws",
    description:
      "What measuring a picture, map, sound, music, speech or mix version found: verdict (ok, warn, bad), a summary that says why in plain words, and problems with a code each. " +
      "Every new version is checked by itself, and job_get and asset_get carry the result as check; asset_list and job_list carry it without the summary. Pictures: size, blank, and for cutouts of " +
      "one subject: cut off, background left inside or beside it, erased drawing, loose bits, halo. Sound: length, silence, distortion, loudness, abrupt end, " +
      "loop join. These are measurements, not taste: they can't tell whether it matches the prompt or looks or sounds good, and warn can be a false alarm. " +
      "Never review a version because of it; tell the owner what it says.",
    inputSchema: z.object({ name: Name, version: Version }),
    annotations: { readOnlyHint: true },
  }, async ({ name, version }) => guard("asset_check", async () => [text(await forge.checkAsset(name, version))]));

  server.registerTool("asset_review", {
    title: "Record the owner's review",
    description:
      "Record the OWNER's decision on a version: approved or rejected, with an optional note. " +
      "Only call this with a decision the owner has stated in this conversation. Never approve or reject anything " +
      "on your own judgement, and never approve audio: you cannot hear it.",
    inputSchema: z.object({
      name: Name, version: Version,
      status: z.enum(["approved", "rejected"]),
      note: z.string().max(1000).optional(),
    }),
  }, async ({ name, version, status, note }) => guard("asset_review", async () => [text(await forge.review(name, version, status, note))]));

  server.registerTool("asset_mirror", {
    title: "Mirror an image",
    description:
      "Make the next version of an image as an exact left-right flip of an existing version, for example to turn a figure " +
      "that faces right into one that faces left. Takes about a second and needs no graphics card. The source version is " +
      "not changed. Things held in one hand move to the other hand. Maps and audio can't be mirrored.",
    inputSchema: z.object({ name: Name, version: Version }),
  }, async ({ name, version }) => guard("asset_mirror", async () => [text(await forge.mirror(name, version))]));

  return server;
}
