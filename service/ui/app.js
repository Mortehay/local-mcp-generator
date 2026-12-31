// Forge Assets web page. All data is inserted as text, never as HTML.
const $ = (sel) => document.querySelector(sel);
const KEY = "forge-token";
let token = sessionStorage.getItem(KEY) || "";
const blobUrls = new Map();

function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === null || v === false) continue;
    if (k === "class") el.className = v;
    else if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
    else el.setAttribute(k, v === true ? "" : v);
  }
  for (const c of children.flat()) if (c !== undefined && c !== null) el.append(c instanceof Node ? c : String(c));
  return el;
}

async function api(path, opts = {}) {
  const res = await fetch(path, { ...opts, headers: { Authorization: `Bearer ${token}`, "X-Forge-Page": "1", ...(opts.headers || {}) } });
  if (res.status === 401) { signOut("The token was refused."); throw new Error("signed out"); }
  return res;
}

async function json(path, opts) {
  const res = await api(path, opts);
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.error || `${res.status} ${res.statusText}`);
  return body;
}

/** Files need the token, so they are fetched and shown through blob URLs. */
const fetching = new Map();
async function blobUrl(path) {
  if (blobUrls.has(path)) return blobUrls.get(path);
  if (!fetching.has(path)) fetching.set(path, (async () => {
    const res = await api(path);
    if (!res.ok) throw new Error(`${res.status}`);
    const url = URL.createObjectURL(await res.blob());
    blobUrls.set(path, url);
    return url;
  })().finally(() => fetching.delete(path)));
  return fetching.get(path);
}

/** A turning ring shown until a picture has loaded; it stands still for people who asked for less motion. */
const PRELOADER = `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="96" height="96" viewBox="0 0 96 96" fill="none" stroke="#8a8a84" stroke-width="4">
<style>path{transform-origin:48px 48px;animation:t .9s linear infinite}@keyframes t{to{transform:rotate(360deg)}}@media(prefers-reduced-motion:reduce){path{animation:none}}</style>
<circle cx="48" cy="48" r="16" opacity=".25"/><path d="M48 32a16 16 0 0 1 16 16" stroke-linecap="round"/></svg>`)}`;

const loadingBox = (text) => h("div", { class: "loading", role: "status" }, h("img", { src: PRELOADER, alt: "" }), text);

/** Fetches a picture only once it is on the screen or close to it. */
const nearScreen = new IntersectionObserver((entries) => {
  for (const { target, isIntersecting } of entries) if (isIntersecting) { nearScreen.unobserve(target); target.load(); }
}, { rootMargin: "300px", scrollMargin: "300px" });

function img(path, alt, attrs = {}) {
  const el = h("img", { alt, ...attrs });
  if (blobUrls.has(path)) { el.src = blobUrls.get(path); return el; }
  el.src = PRELOADER;
  el.setAttribute("aria-busy", "true");
  el.load = () => blobUrl(path)
    .then((u) => { el.src = u; }, () => { el.removeAttribute("src"); el.alt = `${alt} (preview unavailable)`; })
    .finally(() => el.removeAttribute("aria-busy"));
  nearScreen.observe(el);
  return el;
}

async function download(path, filename) {
  const a = h("a", { href: await blobUrl(path), download: filename });
  document.body.append(a); a.click(); a.remove();
}

const when = (iso) => iso ? new Date(iso).toLocaleString() : "";
const filePath = (name, version, file) => `/files/${name}/${version}/${file}`;

// ---- sign-in ----
function signOut(message = "") {
  token = ""; sessionStorage.removeItem(KEY); sessionStorage.removeItem("forge-admin"); hideNewToken();
  for (const u of blobUrls.values()) URL.revokeObjectURL(u);
  blobUrls.clear();
  $("#app").hidden = true; $("#signin").hidden = false;
  $("#signin-error").textContent = message;
}

$("#signin-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  token = $("#token").value.trim();
  try {
    await json("/api/status");
    sessionStorage.setItem(KEY, token);
    $("#token").value = "";
    start();
  } catch (err) {
    if (err.message !== "signed out") $("#signin-error").textContent = err.message;
  }
});
$("#signout").addEventListener("click", () => signOut());

// ---- tabs ----
let tab = "generate";
for (const b of document.querySelectorAll("[role=tab]")) {
  b.addEventListener("click", () => show(b.dataset.tab));
}
function show(name) {
  tab = name;
  for (const b of document.querySelectorAll("[role=tab]")) b.setAttribute("aria-selected", String(b.dataset.tab === name));
  for (const s of document.querySelectorAll(".tab")) s.hidden = s.id !== `tab-${name}`;
  if (name === "history") loadJobs();
  if (name === "library") loadLibrary();
  if (name === "queue") loadTimeline();
  if (name === "actions") loadActions();
  if (name === "usage") loadUsage();
  if (name === "models") loadModels();
  if (name === "shows") loadShows();
  if (name === "audio" && !mixForm.hidden) loadMix().catch(() => undefined);
  if (name === "sprites") loadSprites();
  if (name === "lore") loadLore();
  if (name === "settings") loadSettings();
  if (name === "admin") loadAdmin();
  hideTip();
}

// ---- status line ----
$("#stale-reload").addEventListener("click", () => location.reload());
async function loadStatus() {
  try {
    const s = await json("/api/status");
    $("#stale").hidden = s.page === document.documentElement.dataset.version;
    drawConceptLabel(s.concept);
    const el = $("#status"); el.replaceChildren();
    if (!s.comfyui.running) el.append(h("span", { class: "bad" }, "ComfyUI is not running (make comfy-up)"));
    else {
      const d = s.comfyui.devices?.[0];
      el.append(`ComfyUI ${s.comfyui.version} · ${d ? `${d.vramFreeGiB} of ${d.vramTotalGiB} GiB card memory free` : "no card"}`);
    }
    const run = s.queue.running;
    el.append(` · ${run ? `running: ${run.step}` : s.queue.direct ? "busy with a direct ComfyUI run" : "idle"}${s.queue.waiting ? ` · ${s.queue.waiting} waiting` : ""}${s.queue.paused.length ? ` · paused: ${s.queue.paused.join(", ")} (${s.queue.onHold} on hold)` : ""} · disk ${s.disk.freeGiB} GiB free`);
  } catch { /* shown on next tick */ }
}

// ---- the concept of each form ----
const noPreview = () => h("span", { class: "concept-none" }, "No preview");
/** Presets come with a picture; one drawn for the owner's concept is behind the token. */
function conceptPicture(path) {
  if (!path) return noPreview();
  if (path.startsWith("/api/")) return img(path, "");
  const picture = h("img", { src: path, alt: "", loading: "lazy", width: 480, height: 240 });
  picture.addEventListener("error", () => picture.replaceWith(noPreview()));
  return picture;
}
const conceptFace = (c, active) => [conceptPicture(c.picture),
  h("span", {}, c.title, c.id === active ? h("b", {}, " (in use)") : "", c.pictureOld ? " (changed since this preview)" : "")];
/** The owner's concepts, Blank, then the presets by group, each drawn by `card`. */
function conceptGroups(data, card) {
  const groups = [["Your own", (c) => !c.preset], ["No style", (c) => c.id === "blank"], ...data.groups.map((g) => [g, (c) => c.group === g])];
  return groups.map(([label, belongs]) => [label, data.concepts.filter(belongs)]).filter(([, list]) => list.length).map(([label, list]) => {
    const cards = list.map((c) => {
      const el = card(c);
      el.dataset.words = [c.title, c.id, label, c.world, c.image].join(" ").toLowerCase();
      return el;
    });
    const section = h("section", {}, h("h3", {}, label), h("div", { class: "concept-grid" }, ...cards));
    section.dataset.group = label;
    return section;
  });
}
/** A search box and a list of groups above the cards in `list`. Gives back what to run after the cards are drawn. */
function conceptFinder(place, list) {
  const search = h("input", { type: "search", placeholder: "Search styles, such as paper or horror", "aria-label": "Search styles" });
  const group = h("select", { "aria-label": "Group of styles" });
  const found = h("span", { class: "hint", role: "status" });
  const apply = () => {
    const words = search.value.toLowerCase().split(/\s+/).filter(Boolean);
    let shown = 0;
    for (const section of list.querySelectorAll("section")) {
      let here = 0;
      for (const el of section.querySelectorAll(".concept-card")) {
        el.hidden = (group.value && group.value !== section.dataset.group) || !words.every((w) => el.dataset.words.includes(w));
        if (!el.hidden) here++;
      }
      section.hidden = !here;
      shown += here;
    }
    found.textContent = !words.length && !group.value ? "" : shown ? `${shown} found` : "No style found. Try another word or group.";
  };
  search.addEventListener("input", apply);
  // In Settings the box is inside the form that saves the texts.
  search.addEventListener("keydown", (e) => { if (e.key === "Enter") e.preventDefault(); });
  group.addEventListener("change", apply);
  place.replaceChildren(search, group, found);
  return (fresh) => {
    const labels = [...list.querySelectorAll("section")].map((s) => s.dataset.group), now = fresh ? "" : group.value;
    if (fresh) search.value = "";
    group.replaceChildren(h("option", { value: "" }, "All groups"), ...labels.map((g) => h("option", { value: g }, g)));
    group.value = labels.includes(now) ? now : "";
    apply();
  };
}

/** What each form was told to use; a form not in here follows the concept in use. */
const formConcept = new Map(), conceptButtons = new Map();
let conceptInUse;
const conceptOption = (form) => formConcept.has(form) ? { concept: formConcept.get(form).id } : {};
function drawConceptLabel(inUse) {
  conceptInUse = inUse;
  for (const [form, button] of conceptButtons) {
    const own = formConcept.get(form), { id, title, picture } = own ?? { ...inUse, id: inUse.active };
    const text = own ? `${title} (only this form)` : `${title} (in use)`;
    const shown = `${id} ${text} ${picture}`;
    if (button.dataset.shown === shown) continue;
    button.dataset.shown = shown;
    button.replaceChildren(conceptPicture(picture), h("span", {}, h("strong", {}, `Concept: ${text}`), h("span", { class: "hint" }, id === "blank" ? "Adds nothing. Click to change" : "Click to change")));
  }
}
const inUseOf = ({ active, concepts }) => { const { title, picture } = concepts.find((c) => c.id === active); return { active, title, picture }; };
const conceptDialog = $("#concept-dialog");
const findInDialog = conceptFinder($("#concept-dialog-find"), $("#concept-dialog-list"));
conceptDialog.querySelector(".close button").addEventListener("click", () => conceptDialog.close());
async function chooseConcept(form) {
  const list = $("#concept-dialog-list");
  list.replaceChildren(loadingBox("Loading…"));
  conceptDialog.showModal();
  const choose = (c) => () => {
    if (c) formConcept.set(form, c); else formConcept.delete(form);
    drawConceptLabel(conceptInUse); conceptDialog.close();
  };
  try {
    const data = await json("/api/concepts");
    conceptInUse = inUseOf(data);
    const now = formConcept.get(form)?.id;
    list.replaceChildren(
      h("button", { type: "button", class: "secondary", "aria-pressed": String(!now), onclick: choose() }, `Follow the concept in use (${conceptInUse.title} now)`),
      ...conceptGroups(data, (c) => h("button", { type: "button", class: "concept-card", "aria-pressed": String(c.id === now), onclick: choose(c) }, ...conceptFace(c, data.active))));
    findInDialog(true);
  } catch (e) { list.replaceChildren(h("p", { class: "error" }, e.message)); }
}
for (const form of ["#image-form", "#map-form", "#model-form"].map((id) => $(id))) {
  const button = h("button", { type: "button", class: "concept-chosen", "aria-haspopup": "dialog", onclick: () => chooseConcept(form) }, "Concept");
  conceptButtons.set(form, button);
  form.querySelector("[name=prompt]").closest("label").before(button);
}

// ---- generate ----
const imagineOptions = (f) => ({ imagine: f.get("imagine") === "on", useLore: f.get("useLore") === "on" });

/** Under each prompt: Expand shows long prompts to pick from; Imagine lets the job write one per version. */
for (const [id, type] of [["#image-form", "image"], ["#map-form", "map"], ["#sound-form", "sound"], ["#music-form", "music"], ["#model-form", "model"]]) {
  const form = $(id);
  const prompt = form.querySelector("[name=prompt]");
  const count = h("select", { "aria-label": "How many long prompts" }, h("option", {}, "1"), h("option", { selected: true }, "2"), h("option", {}, "3"));
  const list = h("ol", { class: "proposals", hidden: true });
  const note = h("span", { class: "hint", role: "status" });
  const expand = h("button", { type: "button", class: "small secondary", title: "Let the text model write detailed prompts from this idea" }, "Expand");
  expand.addEventListener("click", async () => {
    if (prompt.value.trim().length < 3) { prompt.reportValidity(); return; }
    expand.disabled = true; list.hidden = true;
    note.textContent = `Writing ${count.value} long prompt${count.value === "1" ? "" : "s"}… about ${Number(count.value) * 40} s, longer if the model must load.`;
    const kind = form.querySelector("[name=kind]")?.value;
    try {
      const r = await json("/api/expand", { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ type, prompt: prompt.value.slice(0, 1000), kind, count: Number(count.value), useLore: form.querySelector("[name=useLore]").checked, ...conceptOption(form) }) });
      list.replaceChildren(...r.prompts.map((p) => h("li", {}, h("p", {}, p),
        h("button", { type: "button", class: "small", onclick: () => { prompt.value = p.slice(0, Number(prompt.maxLength) || p.length); list.hidden = true; note.textContent = "Prompt replaced. Edit it if you like, then Generate."; } }, "Use this"))));
      list.hidden = false; note.textContent = "";
    } catch (err) {
      note.textContent = err.message;
    } finally {
      expand.disabled = false;
    }
  });
  const block = h("div", { class: "imagine" }, expand, h("label", { class: "check" }, count, "long prompts"),
    h("label", { class: "check", title: "The job writes a different detailed prompt from yours for every version; each is saved with its version" }, h("input", { name: "imagine", type: "checkbox" }), "Imagine a new prompt for each version"),
    h("label", { class: "check" }, h("input", { name: "useLore", type: "checkbox" }), "Use lore"), note);
  prompt.closest("label").after(block, list);
}

$("#image-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const f = new FormData(e.target);
  const out = $("#image-result"); out.className = "result"; out.textContent = "Submitting…";
  const body = {
    name: f.get("name"), kind: f.get("kind"), prompt: f.get("prompt"),
    width: Number(f.get("width")), height: Number(f.get("height")), count: Number(f.get("count") || 1),
    transparent: f.get("transparent") === "on", useHouseStyle: f.get("useHouseStyle") === "on", ...imagineOptions(f), ...conceptOption(e.target),
  };
  if (f.get("avoid")) body.avoid = f.get("avoid");
  const refs = String(f.get("references") || "").split(",").map((s) => s.trim()).filter(Boolean);
  if (refs.length) body.references = refs;
  if (f.get("seed") !== "") body.seed = Number(f.get("seed"));
  try {
    const job = await json("/api/jobs/image", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    out.textContent = `Queued (seed ${job.request.seed}). Follow it in History.`;
    show("history");
  } catch (err) {
    out.className = "result bad"; out.textContent = err.message;
  }
});

$("#map-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const form = e.target, f = new FormData(form);
  const out = form.querySelector(".result"); out.className = "result"; out.textContent = "Submitting…";
  try {
    let layout;
    try { layout = JSON.parse(f.get("layout")); } catch (err) { throw new Error(`Layout is not valid JSON: ${err.message}`); }
    const body = {
      name: f.get("name"), kind: f.get("kind"), prompt: f.get("prompt"),
      width: Number(f.get("width")), height: Number(f.get("height")), count: Number(f.get("count") || 1),
      useHouseStyle: f.get("useHouseStyle") === "on", ...imagineOptions(f), ...conceptOption(form),
      areas: layout.areas ?? [], places: layout.places ?? [], paths: layout.paths ?? [],
    };
    if (f.get("seed") !== "") body.seed = Number(f.get("seed"));
    const job = await json("/api/jobs/map", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    out.textContent = `Queued (seed ${job.request.seed}). Follow it in History.`;
    show("history");
  } catch (err) {
    out.className = "result bad"; out.textContent = err.message;
  }
});

for (const form of document.querySelectorAll(".audio-form")) {
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const f = new FormData(form);
    const out = form.querySelector(".result"); out.className = "result"; out.textContent = "Submitting…";
    const body = { name: f.get("name"), prompt: f.get("prompt"), seconds: Number(f.get("seconds")), count: Number(f.get("count") || 1), loop: f.get("loop") === "on", ...imagineOptions(f) };
    for (const k of ["seed", "bpm"]) if (f.get(k)) body[k] = Number(f.get(k));
    if (f.get("key")) body.key = f.get("key");
    try {
      const job = await json(`/api/jobs/${form.dataset.type}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      out.textContent = `Queued (seed ${job.request.seed}). Follow it in History.`;
      show("history");
    } catch (err) {
      out.className = "result bad"; out.textContent = err.message;
    }
  });
}

/** Versions of a type that weren't rejected, approved ones first. */
async function usable(type) {
  const names = await json(`/api/assets?type=${type}`);
  return names.flatMap((a) => a.versions.filter((v) => v.status !== "rejected").map((v) => ({ id: `${a.name}@${v.version}`, approved: v.status === "approved" })))
    .sort((a, b) => b.approved - a.approved);
}
/** Opens one of the Audio tab's forms. */
function showAudio(id) {
  for (const b of $("#audio-pick").children) {
    b.setAttribute("aria-pressed", String(b.dataset.form === id));
    $(`#${b.dataset.form}`).hidden = b.dataset.form !== id;
  }
  show("audio");
}
for (const b of $("#audio-pick").children) b.addEventListener("click", () => showAudio(b.dataset.form));

const speechForm = $("#speech-form"), speechFrom = speechForm.elements.sameVoiceAs;
const drawSpeechForm = () => {
  const own = !speechFrom.value;
  $("#speech-voice").hidden = !own;
  speechForm.elements.voice.disabled = !own;
};
/** Lists the voices made so far, approved ones first. */
async function loadVoices(chosen = speechFrom.value) {
  const all = await usable("speech").catch(() => undefined);
  if (!all) return;
  speechFrom.replaceChildren(speechFrom.options[0], ...all.map((v) => h("option", { value: v.id }, `The voice of ${v.id}${v.approved ? " (approved)" : ""}`)));
  speechFrom.value = all.some((v) => v.id === chosen) ? chosen : "";
  drawSpeechForm();
}
speechFrom.addEventListener("change", drawSpeechForm);
speechFrom.addEventListener("focus", () => loadVoices());
async function speakAs(name, version) {
  $("#detail").close();
  showAudio("speech-form");
  await loadVoices(`${name}@${version}`);
}
speechForm.addEventListener("submit", async (e) => {
  e.preventDefault();
  const f = new FormData(speechForm);
  const out = speechForm.querySelector(".result"); out.className = "result"; out.textContent = "Submitting…";
  const body = { name: f.get("name"), text: f.get("text"), count: Number(f.get("count") || 1), ...(f.get("sameVoiceAs") ? { sameVoiceAs: f.get("sameVoiceAs") } : { voice: f.get("voice") }) };
  if (f.get("seed")) body.seed = Number(f.get("seed"));
  try {
    const job = await json("/api/jobs/speech", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    out.textContent = `Queued (seed ${job.request.seed}). Follow it in History.`;
    show("history");
  } catch (err) {
    out.className = "result bad"; out.textContent = err.message;
  }
});

const mixForm = $("#mix-form"), mixSounds = $("#mix-sounds");
let mixChoices = { speech: [], music: [], sound: [] }, mixParagraphs = [], mixParts = [];
/** Says how long the mix will be; stories work best at 30 seconds or less. */
function drawMixLength() {
  const f = mixForm.elements, from = Number(f.fromParagraph.value || 1), to = Number(f.toParagraph.value || mixParagraphs.length);
  const parts = mixParts.filter((p) => p.paragraph >= from && p.paragraph <= to), last = parts.at(-1);
  const long = last && last.start + last.seconds - parts[0].start + Number(f.leadIn.value) + Number(f.leadOut.value);
  $("#mix-length").textContent = long ? `This mix will last ${Math.round(long)} seconds.${long > 30.5 ? " Stories work best at 30 seconds or less: choose fewer paragraphs, and make another mix from the rest." : ""}` : "";
}
const mixOptions = (type, none) => [...(none ? [h("option", { value: "" }, none)] : []), ...mixChoices[type].map((v) => h("option", { value: v.id }, `${v.id}${v.approved ? " (approved)" : ""}`))];
const whenOptions = () => [h("option", { value: "throughout" }, "under the whole mix"), h("option", { value: "" }, "when the voice starts"),
  ...mixParagraphs.map((p, i) => h("option", { value: i + 1 }, `at paragraph ${i + 1}: ${p.slice(0, 40)}`))];
/** Puts new options in a list and keeps what was chosen while it still exists. */
function refill(select, options, value = select.value) {
  select.replaceChildren(...options);
  if ([...select.options].some((o) => o.value === String(value))) select.value = value;
}
function mixSoundRow(s = {}) {
  const row = h("div", { class: "row" },
    h("label", {}, "Sound ", h("select", { name: "from", required: true }, mixOptions("sound"))),
    h("label", {}, "When ", h("select", { name: "when" }, whenOptions())),
    h("label", { title: "Seconds later, or earlier when below 0" }, "Shift (s) ", h("input", { name: "offset", type: "number", min: -20, max: 600, step: 0.1, value: s.offset ?? 0, required: true })),
    h("label", { title: "0 is as loud as the voice" }, "Level (dB) ", h("input", { name: "soundLevel", type: "number", min: -40, max: 6, step: 1, value: s.level ?? -10, required: true })),
    h("button", { type: "button", class: "small secondary", onclick: () => row.remove() }, "Remove"));
  const [from, when, offset] = ["from", "when", "offset"].map((n) => row.querySelector(`[name=${n}]`));
  if (s.from) from.value = s.from;
  when.value = s.throughout === false ? s.paragraph ?? "" : "throughout";
  const draw = () => { offset.disabled = when.value === "throughout"; };
  when.addEventListener("change", draw); draw();
  mixSounds.append(row);
}
async function loadMixSpeech() {
  const id = mixForm.elements.speech.value;
  const record = id && (await json(`/api/assets/${id.replace("@", "/")}`).catch(() => undefined))?.record;
  if (id !== mixForm.elements.speech.value) return;
  mixParagraphs = []; mixParts = record?.speech?.parts ?? [];
  for (const p of mixParts) mixParagraphs[p.paragraph - 1] ??= p.text;
  for (const s of mixSounds.querySelectorAll("[name=when]")) refill(s, whenOptions());
  drawMixLength();
}
/** Reads the library; `from` fills in an earlier mix or a speech to start with. */
async function loadMix(from = {}) {
  const [speech, music, sound] = await Promise.all(["speech", "music", "sound"].map(usable));
  mixChoices = { speech, music, sound };
  const f = mixForm.elements;
  refill(f.speech, mixOptions("speech"), from.speech);
  refill(f.music, mixOptions("music", "no music"), from.duck === undefined ? undefined : from.music?.from ?? "");
  for (const s of mixSounds.querySelectorAll("[name=from]")) refill(s, mixOptions("sound"));
  await loadMixSpeech();
  if (from.duck === undefined) return;
  f.fromParagraph.value = from.paragraphs?.from ?? ""; f.toParagraph.value = from.paragraphs?.to ?? "";
  if (from.music) f.level.value = from.music.level;
  for (const k of ["duck", "leadIn", "leadOut"]) f[k].value = from[k];
  mixSounds.replaceChildren();
  from.sounds.forEach(mixSoundRow);
  drawMixLength();
}
async function mixFrom(settings) {
  $("#detail").close();
  showAudio("mix-form");
  try { await loadMix(settings); } catch (e) { mixForm.querySelector(".result").textContent = e.message; }
}
$("#mix-add").addEventListener("click", async () => { if (!mixChoices.sound.length) await loadMix().catch(() => undefined); mixSoundRow(); });
mixForm.elements.speech.addEventListener("change", loadMixSpeech);
for (const n of ["fromParagraph", "toParagraph", "leadIn", "leadOut"]) mixForm.elements[n].addEventListener("input", drawMixLength);
mixForm.elements.speech.addEventListener("focus", () => { if (!mixChoices.speech.length) loadMix().catch(() => undefined); });
mixForm.elements.music.addEventListener("focus", () => { if (!mixChoices.speech.length) loadMix().catch(() => undefined); });
mixForm.addEventListener("submit", async (e) => {
  e.preventDefault();
  const f = mixForm.elements, out = mixForm.querySelector(".result"), button = mixForm.querySelector("[type=submit]");
  const sounds = [...mixSounds.children].map((row) => {
    const v = (n) => row.querySelector(`[name=${n}]`).value;
    return { from: v("from"), level: Number(v("soundLevel")), ...(v("when") === "throughout" ? { throughout: true } : { offset: Number(v("offset")), ...(v("when") ? { paragraph: Number(v("when")) } : {}) }) };
  });
  const body = { name: f.name.value, speech: f.speech.value, sounds, duck: Number(f.duck.value), leadIn: Number(f.leadIn.value), leadOut: Number(f.leadOut.value),
    ...(f.fromParagraph.value || f.toParagraph.value ? { paragraphs: { from: Number(f.fromParagraph.value || 1), to: Number(f.toParagraph.value || mixParagraphs.length) } } : {}),
    ...(f.music.value ? { music: { from: f.music.value, level: Number(f.level.value) } } : {}) };
  out.className = "result"; out.textContent = "Mixing… up to half a minute."; button.disabled = true;
  try {
    const r = await json("/api/mix", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    out.textContent = `Made ${r.name}@${r.version}.`;
    openAsset(r.name, r.version);
  } catch (err) {
    out.className = "result bad"; out.textContent = err.message;
  } finally { button.disabled = false; }
});

// ---- story shows ----
const showForm = $("#show-form"), showPictures = $("#show-pictures");
let showParagraphs = [], showTimer;
const showWhen = () => [h("option", { value: "" }, "from the start"), ...Object.entries(showParagraphs).map(([n, p]) => h("option", { value: n }, `at paragraph ${n}: ${p.slice(0, 60)}`))];
const MOVES = { auto: "automatic", in: "zoom in", out: "zoom out", left: "slide left", right: "slide right", still: "stand still" };
function showRow(p = {}) {
  const pic = h("button", { type: "button", class: "pick-picture", onclick: () => choosePicture("Choose a picture", row.dataset.from, (name, version) => set(`${name}@${version}`)) });
  const row = h("div", { class: "row show-row" }, pic,
    h("label", {}, "When ", h("select", { name: "when" }, showWhen())),
    h("label", { title: "Seconds later, or earlier when below 0" }, "Shift (s) ", h("input", { name: "offset", type: "number", min: -30, max: 600, step: 0.1, value: p.offset ?? 0, required: true })),
    h("label", {}, "Camera ", h("select", { name: "move" }, Object.entries(MOVES).map(([v, t]) => h("option", { value: v }, t)))),
    h("button", { type: "button", class: "small secondary", onclick: () => row.remove() }, "Remove"));
  const set = (id) => { row.dataset.from = id ?? ""; pic.replaceChildren(id ? img(`/api/assets/${id.replace("@", "/")}/preview`, id) : "Choose…"); pic.title = id ?? "Choose a picture"; };
  set(p.from);
  row.querySelector("[name=when]").value = p.paragraph ?? "";
  row.querySelector("[name=move]").value = p.move ?? "auto";
  showPictures.append(row);
}
async function loadShowAudio() {
  const id = showForm.elements.audio.value;
  const read = async (x) => (await json(`/api/assets/${x.replace("@", "/")}`).catch(() => undefined))?.record;
  let record = id && await read(id);
  const range = record?.mix?.paragraphs;
  if (record?.mix) record = await read(record.mix.speech);
  if (id !== showForm.elements.audio.value) return;
  showParagraphs = [];
  for (const p of record?.speech?.parts ?? []) if (!range || (p.paragraph >= range.from && p.paragraph <= range.to)) showParagraphs[p.paragraph] ??= p.text;
  for (const s of showPictures.querySelectorAll("[name=when]")) refill(s, showWhen());
}
/** Lists mixes and voices, `chosen` first when given. */
async function loadShowChoices(chosen) {
  const [mixes, voices] = await Promise.all(["mix", "speech"].map(usable));
  const options = (all) => all.map((v) => h("option", { value: v.id }, `${v.id}${v.approved ? " (approved)" : ""}`));
  const audio = showForm.elements.audio, was = chosen ?? audio.value;
  audio.replaceChildren(h("optgroup", { label: "Mixes" }, options(mixes)), h("optgroup", { label: "Voice only" }, options(voices)));
  if ([...audio.options].some((o) => o.value === was)) audio.value = was;
  await loadShowAudio();
}
async function showFrom(settings) {
  $("#detail").close();
  show("shows");
  showForm.scrollIntoView();
  try {
    await loadShowChoices(settings.audio);
    if (!settings.pictures) return;
    showForm.elements.shape.value = settings.shape; showForm.elements.fade.value = settings.fade;
    showPictures.replaceChildren();
    settings.pictures.forEach(showRow);
  } catch (e) { showForm.querySelector(".result").textContent = e.message; }
}
showForm.elements.audio.addEventListener("change", loadShowAudio);
$("#show-add").addEventListener("click", () => showRow());
$("#show-all").addEventListener("click", () => Object.keys(showParagraphs).forEach((n, i) => showRow(i ? { paragraph: Number(n) } : {})));
showForm.addEventListener("submit", async (e) => {
  e.preventDefault();
  const f = showForm.elements, out = showForm.querySelector(".result"), button = showForm.querySelector("[type=submit]");
  const pictures = [...showPictures.children].map((row) => {
    const v = (n) => row.querySelector(`[name=${n}]`).value;
    return { from: row.dataset.from, offset: Number(v("offset")), move: v("move"), ...(v("when") ? { paragraph: Number(v("when")) } : {}) };
  });
  out.className = "result"; out.textContent = "Submitting…"; button.disabled = true;
  try {
    if (!pictures.length) throw new Error("Add at least one picture.");
    const empty = pictures.findIndex((p) => !p.from);
    if (empty >= 0) throw new Error(`Row ${empty + 1} has no picture yet. Choose one, or remove the row.`);
    await postJson("/api/jobs/show", { name: f.name.value, audio: f.audio.value, shape: f.shape.value, fade: Number(f.fade.value), pictures });
    out.textContent = "Started. It shows up below when it is done.";
    loadShows();
  } catch (err) { out.className = "result bad"; out.textContent = err.message; } finally { button.disabled = false; }
});
async function loadShows() {
  clearTimeout(showTimer);
  if (!showForm.elements.audio.options.length) loadShowChoices().catch(() => undefined);
  const [page, all] = await Promise.all([showPages.fetch("/api/library", { type: "show" }), json("/api/jobs").catch(() => [])]);
  const jobs = all.filter((j) => j.type === "show"), active = jobs.filter(isActive);
  const failed = jobs[0]?.state === "failed" ? [jobs[0]] : [];
  $("#show-jobs").replaceChildren(...[...active, ...failed].map((j) => h("p", { class: j.error ? "error" : "hint" }, h("strong", {}, j.request.name), ` · ${j.error || waitText(j) || j.progress.step}`)));
  if (page) $("#show-grid").replaceChildren(...(page.versions.length ? page.versions.map(libraryCard) : [h("p", { class: "empty" }, showPages.searching() ? "Nothing matches the search." : "No story shows yet.")]));
  if (tab === "shows") showTimer = setTimeout(loadShows, active.length ? 3000 : 15000);
}

$("#ref-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const f = new FormData(e.target);
  const out = $("#ref-result"); out.className = "result"; out.textContent = "Uploading…";
  try {
    const meta = await json(`/references/${encodeURIComponent(f.get("name"))}`, { method: "PUT", body: f.get("file") });
    out.textContent = `Stored "${meta.name}" (${meta.width}×${meta.height}). Use it in References.`;
  } catch (err) {
    out.className = "result bad"; out.textContent = err.message;
  }
});

// ---- pages of the long lists ----
const PAGE_KEY = "forge-per-page", PAGE_SIZES = [10, 30, 50, 100, 200];
let perPage = PAGE_SIZES.find((n) => n === Number(localStorage.getItem(PAGE_KEY))) ?? 30;
const pagers = [];
/** Page buttons, rows per page and a search box for one list; `load` fetches and draws it. */
function pager(prefix, load) {
  const box = $(`#${prefix}-pages`), search = $(`#${prefix}-search`);
  let page = 0, latest = 0, timer;
  const go = (n) => { page = n; load(); };
  const turn = (n) => { go(n); box.parentElement.scrollIntoView(); };
  const prev = h("button", { type: "button", class: "small secondary", onclick: () => turn(page - 1) }, "Previous");
  const next = h("button", { type: "button", class: "small secondary", onclick: () => turn(page + 1) }, "Next");
  const note = h("span", { class: "hint" });
  const size = h("select", { "aria-label": "Rows per page" }, PAGE_SIZES.map((n) => h("option", { value: n }, `${n} per page`)));
  size.value = perPage;
  size.addEventListener("change", () => {
    perPage = Number(size.value);
    localStorage.setItem(PAGE_KEY, perPage);
    for (const p of pagers) p.resized();
    load();
  });
  search.addEventListener("input", () => { clearTimeout(timer); timer = setTimeout(() => go(0), 250); });
  box.append(note, prev, next, size);
  const self = {
    first: () => go(0),
    resized: () => { page = 0; size.value = perPage; },
    searching: () => search.value.trim() !== "",
    /** One page of `path`; undefined when it failed, or a newer request has replaced this one. */
    async fetch(path, filters) {
      const mine = ++latest;
      const q = new URLSearchParams({ ...filters, search: search.value.trim(), limit: perPage, offset: page * perPage });
      let data;
      try { data = await json(`${path}?${q}`); } catch { return undefined; }
      if (mine !== latest) return undefined;
      const last = Math.max(0, Math.ceil(data.total / perPage) - 1);
      if (page > last) { page = last; return self.fetch(path, filters); }
      const from = page * perPage;
      note.textContent = data.total ? `${from + 1}–${Math.min(from + perPage, data.total)} of ${data.total}` : "";
      prev.disabled = page === 0; next.disabled = page === last;
      return data;
    },
  };
  pagers.push(self);
  return self;
}

// ---- history ----
let jobTimer;
/** The person, when they used their own token, and their computer. */
const whoFrom = (x) => [x.user, x.client].filter(Boolean).join(" · ");
const roughly = (s) => (s < 60 ? `${s} s` : `${Math.round(s / 60)} min`);
/** "2nd in line, …, starts in about 3 min" for waiting jobs; the step and time left for the running one. */
function waitText(j) {
  const q = j.queue;
  if (!q) return "";
  if (q.position == null) return `${j.progress.step} · about ${roughly(q.estimatedFinishSeconds)} left`;
  const n = q.position, suffix = n % 10 === 1 && n !== 11 ? "st" : n % 10 === 2 && n !== 12 ? "nd" : n % 10 === 3 && n !== 13 ? "rd" : "th";
  return `${n}${suffix} in line, ${q.jobsAhead} ahead, starts in about ${roughly(q.estimatedStartSeconds)}`;
}
async function loadJobs() {
  clearTimeout(jobTimer);
  const data = await jobPages.fetch("/api/history", { state: $("#job-state").value });
  if (!data) return;
  const { jobs } = data;
  const rows = jobs.map((j) => {
    const r = j.request || {};
    const active = ["queued", "running", "processing"].includes(j.state);
    return h("tr", {},
      h("td", {}, when(j.createdAt), j.client ? h("div", { class: "hint" }, whoFrom(j)) : null),
      h("td", {}, j.type, r.kind ? ` · ${r.kind}` : r.part ? ` · ${r.part === "views" ? "views" : keyOf(r)} ${r.directions.join(", ")}` : ""),
      h("td", { title: r.prompt || r.text || "" }, j.type === "sprite" ? h("button", { class: "link", onclick: () => goToSprite(r.name) }, r.name) : r.name || ""),
      h("td", {}, h("span", { class: `state ${j.state}` }, j.state), j.error ? h("div", { class: "err" }, j.error) : null),
      h("td", {}, `${j.progress.done}/${j.progress.total}`, h("div", { class: "hint" }, waitText(j) || j.progress.step)),
      h("td", {}, h("div", { class: "thumbs" }, j.versions.map((v) =>
        h("button", { onclick: () => openAsset(v.name, v.version), title: `${v.name}@${v.version}` }, img(`/api/assets/${v.name}/${v.version}/preview`, `${v.name}@${v.version}`))),
        j.result?.lore ? h("button", { class: "link", onclick: () => { show("lore"); openLore(j.result.lore); } }, `lore: ${j.result.lore}`) : null)),
      h("td", {}, active ? h("button", { class: "small secondary", onclick: async () => { await json(`/api/jobs/${j.id}/cancel`, { method: "POST" }).catch((e) => alert(e.message)); loadJobs(); } }, "Cancel") : null),
    );
  });
  $("#jobs").replaceChildren(...(rows.length ? rows : [h("tr", {}, h("td", { colspan: 7, class: "empty" }, jobPages.searching() ? "No job matches the search." : "No jobs here."))]));
  if (tab === "history") jobTimer = setTimeout(loadJobs, jobs.some((j) => ["queued", "running", "processing"].includes(j.state)) ? 2000 : 10000);
}
const jobPages = pager("job", loadJobs);
$("#job-state").addEventListener("change", jobPages.first);

// ---- actions ----
const SOURCES = {
  mcp: ["MCP", "Asked for by an AI through MCP"],
  web: ["Web page", "Done on this web page"],
  script: ["Script", "Another program using the service's web address, such as a file upload"],
  direct: ["Direct", "Sent straight to ComfyUI, past the service"],
  unknown: ["Not recorded", "From before the service recorded where things came from"],
};
let actTimer;
async function loadActions() {
  clearTimeout(actTimer);
  const data = await actPages.fetch("/api/actions", { hours: $("#act-hours").value, source: $("#act-source").value });
  if (!data) return;
  const rows = data.actions.map((a) => {
    const [label, about] = SOURCES[a.source || "unknown"];
    const at = /^(.+)@(v\d+)$/.exec(a.target || "");
    const target = at ? h("button", { class: "link", onclick: () => openAsset(at[1], at[2]) }, a.target) : a.target || "";
    const secs = a.finishedAt ? (Date.parse(a.finishedAt) - Date.parse(a.at)) / 1000 : null;
    return h("tr", {},
      h("td", {}, when(a.at)),
      h("td", {}, h("span", { class: `source ${a.source || "unknown"}`, title: about }, label), a.client ? h("div", { class: "hint" }, whoFrom(a)) : null),
      h("td", {}, a.action, a.detail ? h("div", { class: "hint" }, a.detail) : null),
      h("td", {}, target),
      h("td", {}, h("span", { class: `state ${a.state}` }, a.state), a.error ? h("div", { class: "err" }, a.error) : null),
      h("td", {}, secs == null ? "" : secs < 1 ? "under 1 s" : duration(secs)),
      h("td", {}, h("div", { class: "links" }, (a.versions || []).map((v) => h("button", { class: "link", onclick: () => openAsset(v.name, v.version) }, v.version))),
        a.result?.lore ? h("button", { class: "link", onclick: () => { show("lore"); openLore(a.result.lore); } }, "lore entry") : null,
        a.result?.sprite ? h("button", { class: "link", onclick: () => goToSprite(a.result.sprite) }, "sprites") : null),
    );
  });
  $("#actions").replaceChildren(...(rows.length ? rows : [h("tr", {}, h("td", { colspan: 7, class: "empty" }, actPages.searching() ? "Nothing in this period matches the search." : "Nothing in this period."))]));
  if (tab === "actions") actTimer = setTimeout(loadActions, data.actions.some(isActive) ? 3000 : 10000);
}
const actPages = pager("act", loadActions);
for (const id of ["#act-hours", "#act-source"]) $(id).addEventListener("change", actPages.first);

// ---- automatic check ----
const VERDICTS = { ok: "no problems", warn: "worth a look", bad: "clearly wrong" };
const checkBadge = (c) => c ? h("span", { class: `badge check-${c.verdict}`, title: c.summary }, VERDICTS[c.verdict]) : null;
const checkBox = (c) => h("div", { class: "check" },
  h("h3", {}, "Automatic check ", checkBadge(c)),
  c.problems.length ? h("ul", {}, c.problems.map((p) => h("li", {}, p.detail))) : h("p", {}, c.summary),
  h("p", { class: "hint" }, "Measured by the program, not judged by an AI. It can't tell whether this matches the prompt or looks or sounds good; you decide."));

// ---- library ----
const libraryCard = (v) => h("button", { class: "card", onclick: () => openAsset(v.name, v.version) },
    h("div", { class: "pic" }, img(`/api/assets/${v.name}/${v.version}/preview`, `${v.name}@${v.version}`)),
    h("div", { class: "meta" }, h("strong", {}, `${v.name}@${v.version}`), `${v.kind} · `, h("span", { class: `badge ${v.status}` }, v.status), v.check ? h("div", {}, checkBadge(v.check)) : null, h("div", { class: "hint" }, when(v.createdAt))),
  );
async function loadLibrary() {
  const data = await libPages.fetch("/api/library", { type: $("#lib-type").value, status: $("#lib-status").value, check: $("#lib-check").value });
  if (!data) return;
  const cards = data.versions.map(libraryCard);
  $("#grid").replaceChildren(...(cards.length ? cards : [h("p", { class: "empty" }, libPages.searching() ? "Nothing matches the search." : "Nothing here yet.")]));
}
const libPages = pager("lib", loadLibrary);
for (const id of ["#lib-type", "#lib-status", "#lib-check"]) $(id).addEventListener("change", libPages.first);

// ---- 3D models ----
let viewer, viewerTurn = 0, modelPicture = "", modelUploadUrl = "", modelTimer;
function closeViewer() { viewerTurn++; viewer?.spin(false); viewer?.dispose(); viewer = undefined; }
/** Sound goes on playing after its player is taken off the page, so it has to be paused. */
function stopDetail() { closeViewer(); for (const a of document.querySelectorAll("#detail audio, #detail video")) a.pause(); }
$("#detail").addEventListener("close", stopDetail);
$("#detail").addEventListener("play", (e) => { for (const a of document.querySelectorAll("#detail audio, #detail video")) if (a !== e.target) a.pause(); }, true);

/** The model to turn around, with the rendered sides and the picture it came from a click away. */
function modelPane(name, version) {
  const stage = h("div", { class: "stage" });
  const still = (file) => () => { closeViewer(); stage.replaceChildren(img(filePath(name, version, file), `${name}@${version} ${file}`)); };
  const turnable = (look) => async () => {
    if (viewer) return viewer.look(look);
    const mine = ++viewerTurn;
    stage.replaceChildren(loadingBox("Loading the 3D model…"));
    try {
      const [{ showModel }, glb] = await Promise.all([import("/ui/viewer.js"), api(filePath(name, version, "model.glb")).then((r) => r.arrayBuffer())]);
      if (mine !== viewerTurn) return;
      const made = await showModel(stage, glb, `${name}@${version} in 3D`);
      if (mine !== viewerTurn) return made.dispose();
      made.onSpin((on) => { play.textContent = on ? "Pause" : "Play"; });
      viewer = made;
      viewer.look(look);
    } catch (e) {
      if (mine === viewerTurn) stage.replaceChildren(h("p", { class: "error" }, `The 3D view didn't open: ${e.message}`), img(filePath(name, version, "views.webp"), `${name}@${version} from four sides`));
    }
  };
  const views = [["Colour", turnable("colour")], ["Shape only", turnable("shape")], ["Triangles", turnable("triangles")], ["Four sides", still("views.webp")], ["Source picture", still("picture.png")]]
    .map(([label, open]) => h("button", { class: "small secondary", "aria-pressed": "false", onclick: (e) => { for (const b of views) b.setAttribute("aria-pressed", String(b === e.currentTarget)); open(); } }, label));
  const play = h("button", { class: "small", title: "Spin the model slowly", onclick: async () => {
    if (!viewer) { for (const b of views) b.setAttribute("aria-pressed", String(b === views[0])); await turnable("colour")(); }
    viewer?.spin();
  } }, "Play");
  queueMicrotask(() => views[0].click());
  return h("div", { class: "model-pane" }, h("div", { class: "views" }, play, views, h("button", { class: "small secondary", onclick: () => viewer?.reset() }, "Reset view")),
    stage, h("p", { class: "hint" }, "Play spins the model. Drag to turn it yourself, scroll or pinch to zoom."));
}
/** Checks the shape at a height in millimetres, then downloads it as STL. */
function printBox(name, version) {
  const height = h("input", { type: "number", min: 10, max: 1000, step: "any", value: 80, required: true });
  const out = h("p", { class: "result", role: "status" });
  const button = h("button", { type: "submit", class: "secondary" }, "Download STL");
  return h("form", { class: "print", onsubmit: async (e) => {
    e.preventDefault();
    out.className = "result"; out.textContent = "Preparing the file…"; button.disabled = true;
    try {
      const path = `/api/assets/${name}/${version}/print`, q = `?height=${height.value}`;
      const { info, warnings } = await json(path + q);
      await download(`${path}.stl${q}`, `${name}-${version}-${height.value}mm.stl`);
      out.textContent = [`${info.widthMm} × ${info.depthMm} × ${info.heightMm} mm, ${info.closed ? "no holes" : "has holes"}.`, ...warnings].join(" ");
    } catch (err) { out.className = "result bad"; out.textContent = err.message; } finally { button.disabled = false; }
  } }, h("h3", {}, "3D printer"), h("div", { class: "row" }, h("label", {}, "Height, mm ", height), button), out);
}

const modelForm = $("#model-form");
function drawModelForm() {
  const fromPicture = modelForm.elements.from.value === "picture";
  $("#model-from-prompt").hidden = fromPicture; $("#model-from-picture").hidden = !fromPicture;
  for (const el of $("#model-from-prompt").querySelectorAll("textarea, input")) el.disabled = fromPicture;
}
for (const el of modelForm.elements.from) el.addEventListener("change", drawModelForm);
function showModelPicture(picture, text) {
  $("#model-picture").replaceChildren(picture || h("span", { class: "hint" }, "No picture yet"));
  $("#model-picture-name").textContent = text || "One whole subject, nothing cut off, plain background.";
}
function chooseModelPicture(name, version) {
  modelPicture = `${name}@${version}`;
  modelForm.elements.file.value = "";
  showModelPicture(img(`/api/assets/${name}/${version}/preview`, modelPicture), `Chosen: ${modelPicture}`);
}
function modelFrom(name, version) {
  $("#detail").close();
  show("models");
  modelForm.elements.from.value = "picture"; drawModelForm();
  chooseModelPicture(name, version);
  modelForm.scrollIntoView();
}
$("#model-choose").addEventListener("click", () => choosePicture("Choose a picture to turn into 3D", modelPicture, chooseModelPicture));
modelForm.elements.file.addEventListener("change", (e) => {
  const file = e.target.files[0];
  URL.revokeObjectURL(modelUploadUrl);
  modelPicture = "";
  if (!file) return showModelPicture();
  modelUploadUrl = URL.createObjectURL(file);
  showModelPicture(h("img", { src: modelUploadUrl, alt: file.name }), `To upload: ${file.name}`);
});
modelForm.addEventListener("submit", async (e) => {
  e.preventDefault();
  const f = new FormData(modelForm), out = modelForm.querySelector(".result"), button = modelForm.querySelector("[type=submit]");
  out.className = "result"; out.textContent = "Submitting…"; button.disabled = true;
  try {
    const body = { name: f.get("name"), kind: f.get("kind"), model: f.get("model"), detail: f.get("detail"), count: Number(f.get("count") || 1) };
    if (f.get("seed")) body.seed = Number(f.get("seed"));
    if (f.get("triangles")) body.triangles = Number(f.get("triangles"));
    if (f.get("from") === "picture") {
      if (f.get("file")?.size) modelPicture = (await json(`/references/${encodeURIComponent(`${body.name}-source`)}`, { method: "PUT", body: f.get("file") })).name;
      if (!modelPicture) throw new Error("Choose a picture from the library, or upload one.");
      body.picture = modelPicture;
    } else {
      Object.assign(body, { prompt: f.get("prompt"), useHouseStyle: f.get("useHouseStyle") === "on", ...imagineOptions(f), ...conceptOption($("#model-form")) });
      if (f.get("avoid")) body.avoid = f.get("avoid");
    }
    const job = await postJson("/api/jobs/model", body);
    out.textContent = `Queued (seed ${job.request.seed}). It shows up below when it is done.`;
    loadModels();
  } catch (err) { out.className = "result bad"; out.textContent = err.message; } finally { button.disabled = false; }
});

async function loadModels() {
  clearTimeout(modelTimer);
  const [page, running] = await Promise.all([modelPages.fetch("/api/library", { type: "model" }), json("/api/jobs").catch(() => [])]);
  const jobs = running.filter((j) => j.type === "model");
  const active = jobs.filter((j) => isActive(j));
  const failed = jobs[0]?.state === "failed" ? [jobs[0]] : [];
  $("#model-jobs").replaceChildren(...[...active, ...failed].map((j) => h("p", { class: j.error ? "error" : "hint" }, h("strong", {}, j.request.name), ` · ${j.error || waitText(j) || j.progress.step}`)));
  if (page) $("#model-grid").replaceChildren(...(page.versions.length ? page.versions.map(libraryCard) : [h("p", { class: "empty" }, modelPages.searching() ? "Nothing matches the search." : "No 3D models yet.")]));
  if (tab === "models") modelTimer = setTimeout(loadModels, active.length ? 3000 : 15000);
}
const modelPages = pager("model", loadModels);
const showPages = pager("show", loadShows);

// ---- detail ----
async function openAsset(name, version) {
  const body = $("#detail-body");
  stopDetail();
  body.replaceChildren(loadingBox("Loading…"));
  if (!$("#detail").open) $("#detail").showModal();
  let data;
  try { data = await json(`/api/assets/${name}/${version}`); } catch (e) { body.replaceChildren(h("p", { class: "error" }, e.message)); return; }
  const r = data.record;
  const visual = r.type === "image" || r.type === "map";
  let media;
  if (r.type === "model") media = modelPane(name, version);
  else if (r.type === "show") {
    const video = h("video", { controls: true, playsinline: true, preload: "metadata" }), wait = h("p", { class: "hint" }, "Loading the video…");
    media = h("div", {}, video, wait);
    const url = (file) => blobUrl(filePath(name, version, file));
    url("poster.webp").then((u) => { video.poster = u; }, () => undefined);
    Promise.all([url("final.mp4"), url("captions.vtt")]).then(([film, words]) => {
      video.append(h("track", { kind: "subtitles", srclang: "en", label: "English", src: words, default: true }));
      video.src = film; wait.remove();
    }, (e) => { wait.textContent = `The video didn't open: ${e.message}`; });
  }
  else if (r.type === "map") {
    const holder = h("div", {});
    const view = (file) => holder.replaceChildren(img(filePath(name, version, file), `${name}@${version} ${file}`));
    media = h("div", {},
      h("div", { class: "views" }, [["Art", "original.png"], ["Overlay", "overlay.png"], ["Guide", "guide.png"]].map(([label, file]) =>
        h("button", { class: "small secondary", onclick: () => view(file) }, label))),
      holder);
    view("original.png");
  } else if (visual) media = img(filePath(name, version, r.files.includes("transparent.png") ? "transparent.png" : "original.png"), `${name}@${version}`);
  else {
    const player = (file, label) => {
      const el = h("audio", { controls: true, preload: "none" });
      blobUrl(filePath(name, version, file)).then((u) => { el.src = u; });
      return h("div", { class: "player" }, h("div", { class: "hint" }, label), el);
    };
    media = h("div", {},
      img(`/api/assets/${name}/${version}/preview`, `${name}@${version} waveform`),
      player("final.webm", "Game file (final.webm)"),
      r.files.includes("loop-test.webm") ? player("loop-test.webm", "Loop played three times: listen for a click or bump at the joins") : null,
      player("original.flac", r.mix ? "Full quality (original.flac)" : "Untouched model output (original.flac)"),
    );
  }
  const a = r.audio;
  const note = h("textarea", { rows: 2, placeholder: "Note (optional)" }, r.note || "");
  const review = async (status) => {
    try {
      await json(`/api/assets/${name}/${version}/review`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ status, note: note.value }) });
      openAsset(name, version);
      if (tab === "library") loadLibrary();
    } catch (e) { alert(e.message); }
  };
  const mirror = async () => {
    try {
      const m = await json(`/api/assets/${name}/${version}/mirror`, { method: "POST" });
      openAsset(name, m.version);
      if (tab === "library") loadLibrary();
    } catch (e) { alert(e.message); }
  };
  body.replaceChildren(
    h("h2", {}, `${name}@${version} `, h("span", { class: `badge ${r.status}` }, r.status)),
    h("div", { class: "detail" },
      h("div", { class: "pic" }, media),
      h("div", {},
        h("dl", {},
          h("dt", {}, "Kind"), h("dd", {}, `${r.type} · ${r.kind}`),
          h("dt", {}, r.speech || r.mix || r.show ? "Text" : "Prompt"), h("dd", {}, r.prompt),
          r.speech ? [h("dt", {}, "Voice"), h("dd", {}, r.speech.voice, r.speech.sameVoiceAs ? ` (the voice of ${r.speech.sameVoiceAs})` : "")] : null,
          h("dt", {}, "Seed"), h("dd", {}, String(r.seed)),
          r.mix ? [h("dt", {}, "Mixed from"), h("dd", {}, [r.mix.speech + (r.mix.paragraphs ? ` (paragraphs ${r.mix.paragraphs.from} to ${r.mix.paragraphs.to})` : ""), ...(r.mix.music ? [`${r.mix.music.from} (${r.mix.music.level} dB)`] : []), ...r.mix.sounds.map((s) => `${s.from} (${s.level} dB)`)].join(", "))] : null,
          r.show ? [h("dt", {}, "Sound"), h("dd", {}, r.show.audio), h("dt", {}, "Pictures"), h("dd", {}, r.scenes.map((s) => h("div", {}, `${Math.floor(s.start / 60)}:${String(Math.floor(s.start % 60)).padStart(2, "0")} ${s.picture}`)))] : null,
          r.size ? [h("dt", {}, "Size"), h("dd", {}, `${r.size.width}×${r.size.height}`)] : null,
          r.mesh ? [h("dt", {}, "3D file"), h("dd", {}, `${r.mesh.triangles.toLocaleString()} triangles · ${r.mesh.textureSize}×${r.mesh.textureSize} textures · ${r.mesh.megabytes} MB`)] : null,
          r.seconds ? [h("dt", {}, "Length"), h("dd", {}, `${r.seconds} s`)] : null,
          a ? [h("dt", {}, "Sound"), h("dd", {}, [
            `${a.channels === 1 ? "mono" : "stereo"} ${a.sampleRate / 1000} kHz`,
            a.loop ? "loop" : null, a.bpm ? `${a.bpm} bpm` : null, a.key,
            a.lufs == null ? "too short for LUFS" : `${a.lufs} LUFS`, `true peak ${a.truePeakDb} dBTP`,
          ].filter(Boolean).join(" · "))] : null,
          a?.note ? [h("dt", {}, "Note"), h("dd", {}, a.note)] : null,
          r.references?.length ? [h("dt", {}, "References"), h("dd", {}, r.references.map((x) => x.id).join(", "))] : null,
          h("dt", {}, "Models"), h("dd", {}, r.models.map((m) => `${m.file.split("/").pop()} (${m.licence})`).join(", ")),
          r.mirroredFrom ? [h("dt", {}, "Mirrored from"), h("dd", {}, h("button", { class: "small secondary", onclick: () => openAsset(name, r.mirroredFrom) }, r.mirroredFrom))] : null,
          h("dt", {}, "Made"), h("dd", {}, r.mirroredFrom ? when(r.createdAt) : `${when(r.createdAt)} in ${r.secondsTaken} s`),
          r.reviewedAt ? [h("dt", {}, "Reviewed"), h("dd", {}, when(r.reviewedAt))] : null,
        ),
        h("div", { class: "files" }, r.files.map((f) => h("button", { class: "small secondary", onclick: () => download(filePath(name, version, f), `${name}-${version}-${f}`) }, f))),
        r.type === "model" ? printBox(name, version) : null,
        data.check ? checkBox(data.check) : null,
        h("div", { class: "review" },
          note,
          h("div", { class: "row" },
            h("button", { onclick: () => review("approved") }, "Approve"),
            h("button", { class: "secondary", onclick: () => review("rejected") }, "Reject"),
            r.type === "image" ? h("button", { class: "secondary", title: "Make a new version flipped left to right", onclick: mirror }, "Mirror") : null,
            r.type === "image" ? h("button", { class: "secondary", title: "Turn this picture into a 3D model", onclick: () => modelFrom(name, version) }, "Make 3D") : null,
            r.type === "speech" ? h("button", { class: "secondary", title: "Read another text in this voice", onclick: () => speakAs(name, version) }, "Use this voice") : null,
            r.type === "speech" ? h("button", { class: "secondary", title: "Mix this speech with music and sounds", onclick: () => mixFrom({ speech: `${name}@${version}` }) }, "Add music and sounds") : null,
            r.mix || r.speech ? h("button", { class: "secondary", title: "Make a video of this with pictures from the library", onclick: () => showFrom({ audio: `${name}@${version}` }) }, "Add pictures") : null,
            r.show ? h("button", { class: "secondary", title: "Fill in the show form with these pictures and times", onclick: () => showFrom(r.show) }, "Change this show") : null,
            r.mix ? h("button", { class: "secondary", title: "Fill in the mix form with this music, these sounds and levels", onclick: () => mixFrom(r.mix) }, "Use this mix again") : null,
          ),
        ),
      ),
    ),
  );
}

// ---- charts: shared pieces ----
const SVG = "http://www.w3.org/2000/svg";
function sv(tag, attrs = {}, ...children) {
  const el = document.createElementNS(SVG, tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
    else el.setAttribute(k, v);
  }
  for (const c of children.flat()) if (c !== undefined && c !== null) el.append(c instanceof Node ? c : String(c));
  return el;
}
// Colors are fixed slots: SVG takes them as fill/stroke values, HTML as classes (the page allows no inline styles).
const TYPE_SLOT = { image: "1", map: "2", sound: "3", music: "4", sprite: "5", vision: "6", model: "7", speech: "8", show: "other", lore: "other", concept: "other", direct: "other" };
const MODELS = ["FLUX.2 klein 4B", "BiRefNet", "Stable Audio 3 small SFX", "ACE-Step 1.5", "Qwen-Image-Edit 2511", "Wan 2.2 14B", "TRELLIS.2 4B", "Pixal3D"];
const modelSlot = (m) => (MODELS.includes(m) ? String(MODELS.indexOf(m) + 1) : "other");
const fill = (slot) => `var(--c${slot === "other" ? "-other" : slot})`;
const TYPE_COLOR = Object.fromEntries(Object.entries(TYPE_SLOT).map(([t, n]) => [t, fill(n)]));
const modelColor = (m) => fill(modelSlot(m));
/** Slots 1 and 7 are dark enough for white text; the others need dark text. */
const darkText = (color) => color !== fill("1") && color !== fill("7");
const duration = (s) => (s == null ? "–" : s < 90 ? `${Math.round(s)} s` : s < 5400 ? `${(s / 60).toFixed(1)} min` : `${(s / 3600).toFixed(1)} h`);
const legend = (items) => items.map(([label, cls]) => h("span", {}, h("i", { class: cls }), label));
const swatch = (slot) => h("i", { class: `sw sw-${slot}`, "aria-hidden": "true" });

const tip = $("#tip");
function showTip(e, rows) {
  tip.replaceChildren(...rows.filter(Boolean)); tip.hidden = false;
  const r = e.clientX === undefined ? e.target.getBoundingClientRect() : { left: e.clientX, bottom: e.clientY, top: e.clientY };
  const x = Math.min(r.left + 14, innerWidth - tip.offsetWidth - 8);
  const y = r.bottom + 16 + tip.offsetHeight > innerHeight ? r.top - tip.offsetHeight - 12 : r.bottom + 16;
  tip.style.left = `${Math.max(8, x)}px`; tip.style.top = `${Math.max(8, y)}px`;
}
function hideTip() { tip.hidden = true; }
const tipLine = (slot, text) => h("div", {}, h("span", { class: `key sw-${slot}` }), text);

// ---- queue timeline ----
let tlData, tlSkew = 0, tlTimer;
const isActive = (j) => ["queued", "running", "processing"].includes(j.state);
const TICKS = [1, 5, 10, 15, 30, 60, 120, 180, 360, 720, 1440].map((m) => m * 60_000);

async function loadTimeline() {
  clearTimeout(tlTimer);
  const hours = Number($("#tl-hours").value);
  try { tlData = await json(`/api/timeline?hours=${hours}`); } catch { return; }
  tlSkew = Date.parse(tlData.now) - Date.now();
  drawTimeline(); drawInLine();
  await loadGivers();
  if (tab === "queue") tlTimer = setTimeout(loadTimeline, tlData.jobs.some(isActive) ? 2000 : 10000);
}
$("#tl-hours").addEventListener("change", loadTimeline);

function drawTimeline() {
  const box = $("#timeline");
  const hours = Number($("#tl-hours").value);
  const jobs = tlData.jobs;
  $("#tl-legend").replaceChildren(...legend([
    ...Object.entries(TYPE_SLOT).map(([t, n]) => [t, `sw-${n}`]),
    ["waiting", "wait"], ["estimated", "est"], ["failed or cancelled", "fail"],
  ]));
  const W = Math.max(480, box.clientWidth), LABEL = 140, ROW = 26, AXIS = 22, TOP = 14;
  const now = Date.now() + tlSkew, span = hours * 3_600_000, from = now - span;
  const estEnd = (j) => now + (j.queue?.estimatedFinishSeconds ?? 0) * 1000;
  const ahead = Math.max(0, ...jobs.filter(isActive).map((j) => estEnd(j) - now));
  const to = now + Math.min(span * 0.5, Math.max(span * 0.06, ahead * 1.05));
  const x = (t) => LABEL + ((Math.max(from, Math.min(to, t)) - from) / (to - from)) * (W - LABEL - 10);
  const endOf = (j) => (j.finishedAt ? Date.parse(j.finishedAt) : isActive(j) ? estEnd(j) : now);

  // One row per computer; overlapping jobs from the same computer go to extra rows.
  const rows = [{ label: "Card", card: true }];
  const clients = [...new Set(jobs.map((j) => j.client))].sort();
  for (const c of clients) {
    const lanes = [];
    for (const j of jobs.filter((j) => j.client === c).sort((a, b) => a.createdAt.localeCompare(b.createdAt))) {
      const start = Date.parse(j.createdAt);
      const lane = lanes.find((l) => l.end <= start) ?? (lanes.push({ end: 0, jobs: [] }), lanes.at(-1));
      lane.jobs.push(j); lane.end = endOf(j);
    }
    lanes.forEach((l, i) => rows.push({ label: i === 0 ? c : "", first: i === 0, jobs: l.jobs }));
  }
  const H = TOP + rows.length * ROW + AXIS;
  const svg = sv("svg", { width: W, height: H, viewBox: `0 0 ${W} ${H}`, role: "img", "aria-label": "Queue timeline" });

  // Time grid, aligned to the viewer's clock.
  const step = TICKS.find((st) => (to - from) / st <= Math.max(3, Math.floor((W - LABEL) / 95))) ?? TICKS.at(-1);
  const tzo = new Date().getTimezoneOffset() * 60_000;
  for (let t = Math.ceil((from - tzo) / step) * step + tzo; t <= to; t += step) {
    const d = new Date(t);
    const label = step >= 86_400_000 || span > 86_400_000 ? d.toLocaleString([], { weekday: "short", hour: "2-digit", minute: "2-digit" }) : d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
    svg.append(sv("line", { class: "grid", x1: x(t), x2: x(t), y1: TOP, y2: H - AXIS }), sv("text", { x: x(t), y: H - 6, "text-anchor": "middle" }, label));
  }

  rows.forEach((row, i) => {
    const y = TOP + i * ROW, mid = y + ROW / 2;
    if (row.card || row.first) svg.append(sv("line", { class: "grid", x1: 0, x2: W, y1: y, y2: y }));
    if (row.label) svg.append(sv("text", { class: "lane-label", x: 4, y: mid + 4 }, row.label));
    if (row.card) {
      for (const j of jobs.filter((j) => j.startedAt && j.type !== "show")) {
        const a = Date.parse(j.startedAt), b = j.finishedAt ? Date.parse(j.finishedAt) : now;
        if (b < from) continue;
        svg.append(sv("rect", { x: x(a), y: y + 5, width: Math.max(2, x(b) - x(a) - 1), height: ROW - 10, rx: 3, fill: TYPE_COLOR[j.type] }));
        if (isActive(j)) svg.append(sv("rect", { x: x(now), y: y + 5, width: Math.max(2, x(estEnd(j)) - x(now)), height: ROW - 10, rx: 3, fill: "none", stroke: TYPE_COLOR[j.type], "stroke-dasharray": "4 3", "stroke-width": 1.5 }));
      }
      return;
    }
    for (const j of row.jobs) svg.append(jobBar(j, y, ROW, x, now, estEnd));
  });
  svg.append(sv("line", { class: "now", x1: x(now), x2: x(now), y1: TOP - 4, y2: H - AXIS }), sv("text", { x: x(now), y: TOP - 5, "text-anchor": "middle" }, "now"));
  if (!jobs.length) svg.append(sv("text", { x: LABEL + 8, y: TOP + ROW * 1.6 }, "No jobs in this period."));
  box.replaceChildren(svg);
}

function jobBar(j, y, ROW, x, now, estEnd) {
  const color = TYPE_COLOR[j.type];
  const created = Date.parse(j.createdAt), started = j.startedAt && Date.parse(j.startedAt);
  const ended = j.finishedAt ? Date.parse(j.finishedAt) : now;
  const top = y + 4, hgt = ROW - 8;
  const g = sv("g", { class: "job", tabindex: 0, role: "button", "aria-label": `${j.name}, ${j.type}, ${j.state}` });
  const waitTo = started || (j.finishedAt ? ended : now);
  g.append(sv("rect", { class: "hit", x: x(created), y: y + 1, width: Math.max(6, x(j.finishedAt || !isActive(j) ? ended : estEnd(j)) - x(created)), height: ROW - 2, fill: "transparent", rx: 3 }));
  g.append(sv("rect", { x: x(created), y: top + 3, width: Math.max(2, x(waitTo) - x(created)), height: hgt - 6, rx: 2, fill: "var(--line)" }));
  let labelAt, labelWidth, onColor = false;
  if (started) {
    const failed = j.state === "failed" || j.state === "cancelled";
    const w = Math.max(2, x(ended) - x(started));
    g.append(sv("rect", { class: "run", x: x(started), y: top, width: w, height: hgt, rx: 3, fill: color, stroke: failed ? "var(--bad)" : "none", "stroke-width": 2 }));
    labelAt = x(started); labelWidth = w; onColor = true;
  }
  if (isActive(j) && j.queue) {
    const a = j.queue.position == null ? now : now + j.queue.estimatedStartSeconds * 1000;
    g.append(sv("rect", { x: x(a), y: top, width: Math.max(2, x(estEnd(j)) - x(a)), height: hgt, rx: 3, fill: "none", stroke: color, "stroke-dasharray": "4 3", "stroke-width": 1.5 }));
    if (!started) { labelAt = x(a); labelWidth = x(estEnd(j)) - x(a); }
  }
  const text = `${j.name}${j.count > 1 ? ` ×${j.count}` : ""}`;
  if (labelWidth > 46) {
    g.append(sv("text", { class: `bar-label${!onColor ? " plain" : darkText(color) ? " dark" : ""}`, x: labelAt + 5, y: top + hgt / 2 + 4 }, text.length * 6.2 > labelWidth - 8 ? `${text.slice(0, Math.max(1, Math.floor((labelWidth - 14) / 6.2)))}…` : text));
  }
  const rows = () => {
    const waited = ((started || now) - created) / 1000;
    return [
      h("strong", {}, `${text}`),
      tipLine(TYPE_SLOT[j.type], `${j.type}${j.kind ? ` · ${j.kind}` : ""} · ${j.state}`),
      h("div", {}, `from ${j.client}`),
      h("div", {}, `submitted ${new Date(created).toLocaleTimeString()}`),
      h("div", {}, started ? `waited ${duration(waited)}` : waitText({ queue: j.queue, progress: { step: j.step } }) || j.step),
      started ? h("div", {}, j.finishedAt ? `ran ${duration((ended - started) / 1000)}` : waitText({ queue: j.queue, progress: { step: j.step } })) : null,
      j.versions.length ? h("div", {}, `${j.versions.length} result${j.versions.length > 1 ? "s" : ""}`) : null,
      j.error ? h("div", { class: "err" }, j.error) : null,
    ];
  };
  const open = () => { if (j.versions[0]) { hideTip(); openAsset(j.versions[0].name, j.versions[0].version); } };
  g.addEventListener("pointermove", (e) => showTip(e, rows()));
  g.addEventListener("pointerleave", hideTip);
  g.addEventListener("focus", (e) => showTip(e, rows()));
  g.addEventListener("blur", hideTip);
  g.addEventListener("click", open);
  g.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); open(); } });
  return g;
}

async function loadGivers() {
  const givers = await json("/api/givers").catch(() => undefined);
  if (givers) drawGivers(givers);
}
async function changeGiver(path, opts, message) {
  const out = $("#giver-result");
  try {
    await json(`/api/givers/${path}`, { headers: { "Content-Type": "application/json" }, ...opts });
    out.className = "result"; out.textContent = message;
    loadTimeline();
    return true;
  } catch (e) { out.className = "result bad"; out.textContent = e.message; }
}
const giverForm = $("#giver-form");
let editedGiver;
function drawGivers(givers) {
  // Drawn only when something changed, so a button isn't replaced under the pointer.
  const state = JSON.stringify(givers), box = $("#givers");
  if (box.dataset.state === state) return;
  box.dataset.state = state;
  box.replaceChildren(...givers.map((g) => h("tr", {},
    h("td", {}, h("strong", {}, g.title), g.paused ? h("div", { class: "hint" }, `paused since ${when(g.pausedAt)}`) : null),
    h("td", {}, [...g.names.map((n) => `names starting ${n}`), ...g.people.map((p) => `${p}'s token`)].join(", ") || "all other jobs"),
    h("td", {}, String(g.running)), h("td", {}, String(g.waiting)), h("td", {}, String(g.onHold)),
    h("td", {},
      h("button", { class: `small${g.paused ? "" : " secondary"}`, onclick: () => changeGiver(`${g.id}/${g.paused ? "resume" : "pause"}`, { method: "POST" }, g.paused ? `${g.title} is running again.` : `${g.title} is paused.`) }, g.paused ? "Resume" : "Pause"), " ",
      ...(g.id === "others" ? [] : [
        h("button", { class: "small secondary", onclick: () => {
          editedGiver = g; giverForm.closest("details").open = true;
          giverForm.elements.title.value = g.title; giverForm.elements.names.value = g.names.join(", "); giverForm.elements.people.value = g.people.join(", ");
          giverForm.elements.title.focus();
        } }, "Change"), " ",
        h("button", { class: "small secondary", onclick: () => confirm(`Remove ${g.title} from this list? Its jobs stay, and count as everybody else's.`) && changeGiver(g.id, { method: "DELETE" }, `${g.title} is removed from the list.`) }, "Remove"),
      ])),
  )));
}
giverForm.addEventListener("submit", async (e) => {
  e.preventDefault();
  const f = giverForm.elements, title = f.title.value.trim(), list = (x) => x.value.split(",").map((s) => s.trim()).filter(Boolean);
  const id = editedGiver?.id ?? title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40);
  if (await changeGiver(encodeURIComponent(id), { method: "PUT", body: JSON.stringify({ title, names: list(f.names), people: list(f.people) }) }, `${title} is saved.`)) {
    editedGiver = undefined; giverForm.reset(); giverForm.closest("details").open = false;
  }
});

function drawInLine() {
  const active = tlData.jobs.filter(isActive).sort((a, b) => !!a.paused - !!b.paused || (a.queue?.position ?? 0) - (b.queue?.position ?? 0));
  const rows = active.map((j) => h("tr", {},
    h("td", {}, j.paused ? "–" : j.queue?.position == null ? "running" : String(j.queue.position)),
    h("td", {}, j.client),
    h("td", {}, swatch(TYPE_SLOT[j.type]), j.type),
    h("td", {}, `${j.name}${j.count > 1 ? ` ×${j.count}` : ""}`),
    h("td", {}, h("span", { class: `state ${j.state}` }, j.paused ? "on hold" : j.state)),
    h("td", {}, waitText({ queue: j.queue, progress: { step: j.step } }) || j.step),
  ));
  $("#inline").replaceChildren(...(rows.length ? rows : [h("tr", {}, h("td", { colspan: 6, class: "empty" }, "Nothing is waiting or running."))]));
}

// ---- usage ----
let usageData;
async function loadUsage() {
  const days = $("#usage-days").value;
  $("#tab-usage").classList.add("loading");
  try { usageData = await json(`/api/usage?days=${days}&tz=${new Date().getTimezoneOffset()}`); } catch { return; } finally { $("#tab-usage").classList.remove("loading"); }
  const u = usageData, t = u.totals;
  const tile = (value, label) => h("div", { class: "tile" }, h("strong", {}, value), h("span", {}, label));
  $("#usage-tiles").replaceChildren(
    tile(duration(t.gpuSeconds), "card time"), tile(String(t.runs), "model runs"), tile(String(t.loads), "model loads"),
    tile(String(t.jobs), "jobs"), tile(String(t.versions), "versions made"), tile(String(t.failedRuns), "failed runs"),
    tile((t.tokensOut ?? 0).toLocaleString(), "tokens written by text models"), tile(duration(t.textSeconds), "text model time"),
  );
  const made = (m) => [
    m.models3d ? `${m.models3d} 3D model${m.models3d > 1 ? "s" : ""}` : null,
    m.images ? `${m.images} image${m.images > 1 ? "s" : ""}` : null,
    m.audioSeconds ? `${duration(m.audioSeconds)} of audio` : null,
  ].filter(Boolean).join(" · ") || "–";
  // Language models: the Qwen text models, and ACE-Step's planner, whose tokens are audio codes.
  const tokens = (m) => m.tokensOut
    ? [`${m.tokensOut.toLocaleString()} written`, h("div", { class: "hint" }, `${m.tokensIn.toLocaleString()} read`)]
    : m.audioCodes ? [`${m.audioCodes.toLocaleString()} written`, h("div", { class: "hint" }, "audio codes")] : "–";
  $("#usage-models").replaceChildren(...(u.models.length ? u.models.map((m) => h("tr", {},
    h("td", { title: m.files.join("\n") }, swatch(modelSlot(m.model)), m.model),
    h("td", {}, String(m.runs)), h("td", {}, duration(m.gpuSeconds), m.device === "processor" ? h("div", { class: "hint" }, "on the processor") : null), h("td", {}, duration(m.averageSeconds)),
    h("td", {}, String(m.loads)), h("td", {}, m.loadSeconds == null ? "–" : `about ${duration(m.loadSeconds)}`),
    h("td", {}, tokens(m)), h("td", {}, made(m)), h("td", {}, String(m.failed)),
  )) : [h("tr", {}, h("td", { colspan: 9, class: "empty" }, "No model runs in this period."))]));
  $("#usage-clients").replaceChildren(...(u.clients.length ? u.clients.map((c) => h("tr", {},
    h("td", {}, c.client), h("td", {}, String(c.jobs)), h("td", {}, String(c.done)), h("td", {}, String(c.failed)), h("td", {}, String(c.cancelled)),
    h("td", {}, String(c.versions)), h("td", {}, duration(c.gpuSeconds)), h("td", {}, duration(c.averageWaitSeconds)), h("td", {}, duration(c.longestWaitSeconds)),
  )) : [h("tr", {}, h("td", { colspan: 9, class: "empty" }, "No jobs in this period."))]));
  $("#usage-note").textContent = [
    u.firstRunLogged ? `Model runs are counted from ${when(u.firstRunLogged)}; earlier runs weren't logged.` : "No model runs logged yet.",
    "Card time is how long ComfyUI worked on each run, including loading models.",
    "A load is a run whose model wasn't on the card yet; load time is how much longer those runs took on average.",
    "Audio codes are the tokens ACE-Step's planner writes, 5 per second of music. The text models (Qwen) write tokens on the processor, not the card, so their time isn't in card time; their loads are counted when the router had to load the model first. The image and sound models don't write tokens: they draw or render in a few refinement steps.",
  ].join(" ");
  fillUsageViews();
  drawDays();
}
for (const row of document.querySelectorAll("#model-guide tr")) row.firstElementChild.prepend(swatch(modelSlot(row.dataset.model)));
$("#usage-days").addEventListener("change", loadUsage);

const dayLabel = (day) => new Date(`${day}T12:00:00`).toLocaleDateString([], { month: "short", day: "numeric" });

/** Fills the view menu with "per day" and each day's hours, newest day first, keeping the current choice when it still exists. */
function fillUsageViews() {
  const sel = $("#usage-view"), keep = sel.value;
  const days = [...usageData.days].reverse();
  sel.replaceChildren(h("option", { value: "" }, "per day"), ...days.map((d) => h("option", { value: d.day }, `hours of ${dayLabel(d.day)}`)));
  sel.value = days.some((d) => d.day === keep) ? keep : "";
}
$("#usage-view").addEventListener("change", () => { hideTip(); drawDays(); });

/** Card time as stacked bars by model: one bar per day, or the 24 hours of the chosen day. */
function drawDays() {
  const box = $("#usage-days-chart"), view = $("#usage-view").value;
  const byHour = Boolean(view);
  const bars = byHour
    ? Array.from({ length: 24 }, (_, i) => {
        const key = `${view}T${String(i).padStart(2, "0")}`;
        return usageData.hours.find((x) => x.hour === key) ?? { hour: key, runs: 0, gpuSeconds: {} };
      })
    : usageData.days;
  $("#usage-chart-title").textContent = byHour ? `Card time per hour, ${dayLabel(view)}` : "Card time per day";
  const present = [...MODELS, ...new Set(bars.flatMap((d) => Object.keys(d.gpuSeconds)).filter((m) => !MODELS.includes(m)))]
    .filter((m) => bars.some((d) => d.gpuSeconds[m]));
  $("#usage-legend").replaceChildren(...legend(present.map((m) => [m, `sw-${modelSlot(m)}`])));
  if (!bars.length) { box.replaceChildren(h("p", { class: "empty" }, "Nothing ran in this period.")); return; }
  const W = Math.max(320, box.clientWidth), H = 220, LEFT = 52, BOTTOM = 24, TOP = 10;
  const minutes = (d) => Object.values(d.gpuSeconds).reduce((a, b) => a + b, 0) / 60;
  const max = Math.max(...bars.map(minutes));
  const stepY = [0.25, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 240, 480].find((s) => max / s <= 4) ?? 960;
  const top = Math.max(stepY, Math.ceil(max / stepY) * stepY);
  const y = (m) => TOP + (1 - m / top) * (H - TOP - BOTTOM);
  const slot = (W - LEFT - 8) / bars.length, bw = Math.min(44, slot * 0.62);
  const svg = sv("svg", { width: W, height: H, viewBox: `0 0 ${W} ${H}`, role: "img", "aria-label": byHour ? `Card time per hour on ${dayLabel(view)}, by model` : "Card time per day, by model" });
  for (let m = 0; m <= top + 1e-9; m += stepY) {
    svg.append(sv("line", { class: "grid", x1: LEFT, x2: W, y1: y(m), y2: y(m) }), sv("text", { x: LEFT - 6, y: y(m) + 4, "text-anchor": "end" }, `${m} min`));
  }
  const every = byHour ? (W > 900 ? 2 : 3) : Math.ceil(bars.length / Math.max(1, Math.floor((W - LEFT) / 70)));
  const hourText = (i) => `${String(i).padStart(2, "0")}:00`;
  bars.forEach((d, i) => {
    const cx = LEFT + slot * i + slot / 2;
    const when = byHour ? `${dayLabel(view)}, ${hourText(i)}–${hourText(i + 1)}` : dayLabel(d.day);
    let base = 0;
    const order = present.filter((m) => d.gpuSeconds[m]);
    order.forEach((m, k) => {
      const v = d.gpuSeconds[m] / 60, y1 = y(base + v), y0 = y(base);
      const hgt = Math.max(1, y0 - y1 - (k < order.length - 1 ? 2 : 0));
      const rect = sv("rect", { class: "seg", x: cx - bw / 2, y: k < order.length - 1 ? y1 + 2 : y1, width: bw, height: hgt, rx: k === order.length - 1 ? 4 : 0, fill: modelColor(m), tabindex: 0 });
      const rows = () => [h("strong", {}, duration(d.gpuSeconds[m])), tipLine(modelSlot(m), m), h("div", {}, `${when} · ${d.runs} run${d.runs === 1 ? "" : "s"}`),
        byHour ? null : h("div", { class: "hint" }, "Click for this day's hours")];
      rect.addEventListener("pointermove", (e) => showTip(e, rows()));
      rect.addEventListener("pointerleave", hideTip);
      rect.addEventListener("focus", (e) => showTip(e, rows()));
      rect.addEventListener("blur", hideTip);
      if (!byHour) {
        const open = () => { hideTip(); $("#usage-view").value = d.day; drawDays(); };
        rect.addEventListener("click", open);
        rect.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); open(); } });
        rect.classList.add("clickable");
      }
      svg.append(rect);
      base += v;
    });
    if (i % every === 0) svg.append(sv("text", { x: cx, y: H - 6, "text-anchor": "middle" }, byHour ? hourText(i) : dayLabel(d.day)));
  });
  box.replaceChildren(svg);
}

// ---- admin ----
const ADMIN_KEY = "forge-admin";
const LIST_INFO = {
  mcp: ["MCP and web page", "Computers that may use Claude's MCP connection and the web page."],
  web: ["Web page only", "Computers that may open this page, its API and files, but not MCP."],
  hostnames: ["Names this service is reached by", "Names that may appear in the address bar or MCP address, besides this computer's IP."],
};
const adminJson = (path, opts = {}) => json(path, { ...opts, headers: { "X-Forge-Admin": sessionStorage.getItem(ADMIN_KEY) || "", "Content-Type": "application/json", ...(opts.headers || {}) } });

async function loadAdmin() {
  const msg = $("#admin-message");
  let info;
  try { info = await json("/api/admin"); } catch (e) { msg.textContent = e.message; return; }
  $("#admin-signin").hidden = true; $("#admin-body").hidden = true;
  if (!info.thisComputer) { msg.textContent = `The admin panel works only on the asset computer itself. Open this page there, at ${info.url}.`; return; }
  if (!info.configured) { msg.textContent = "The admin panel is off: there is no ADMIN_TOKEN in .env. Run make token, then make forge-restart."; return; }
  msg.textContent = "";
  if (!sessionStorage.getItem(ADMIN_KEY)) { $("#admin-signin").hidden = false; return; }
  try { drawAdmin(await adminJson("/api/admin/access")); } catch (e) { adminSignOut(e.message); }
}
function adminSignOut(message) {
  $("#rules-json").value = "";
  sessionStorage.removeItem(ADMIN_KEY);
  hideNewToken();
  $("#admin-body").hidden = true; $("#admin-signin").hidden = false;
  $("#admin-error").textContent = message || "";
}
$("#admin-signin").addEventListener("submit", async (e) => {
  e.preventDefault();
  sessionStorage.setItem(ADMIN_KEY, $("#admin-token").value.trim());
  $("#admin-token").value = "";
  try { drawAdmin(await adminJson("/api/admin/access")); $("#admin-signin").hidden = true; $("#admin-error").textContent = ""; } catch (err) { adminSignOut(err.message); }
});

/** The firewall command for each home-network address of an entry; names show the addresses they point to now. */
function firewallLines(row, verb = "allow") {
  // With the firewall helper installed, the Firewall section opens ports instead of commands.
  if (fwData?.helper.installed) return [];
  return row.firewall.map((ip) => `make firewall-${verb} IP=${ip}`);
}
/** Browsers offer navigator.clipboard only on https and localhost, so a plain http address copies from a hidden field. */
async function copyText(text) {
  if (navigator.clipboard) return navigator.clipboard.writeText(text).then(() => true, () => false);
  const field = h("textarea", { class: "offscreen", readonly: "", "aria-hidden": "true" }), before = document.activeElement;
  field.value = text;
  document.body.append(field);
  field.select();
  const ok = document.execCommand("copy");
  field.remove();
  before?.focus();
  return ok;
}
function copyButton(text, label = "Copy") {
  return h("button", { class: "small secondary", type: "button", onclick: async (e) => {
    const b = e.currentTarget;
    b.textContent = (await copyText(text)) ? "Copied" : "Select and copy";
    setTimeout(() => { b.textContent = label; }, 2000);
  } }, label);
}

// ---- admin: tokens ----
const MAY_USE = { mcp: "MCP and web page", web: "Web page only" };
function drawTokens(data) {
  const row = (name, access, token, made, used, buttons) => h("tr", {},
    h("td", {}, name), h("td", {}, access), h("td", { class: "mono" }, token), h("td", {}, made), h("td", {}, used), h("td", {}, buttons));
  $("#token-rows").replaceChildren(
    row("Main token", MAY_USE.mcp, "FORGE_TOKEN in .env", "", "", h("span", { class: "hint" }, "change it in .env")),
    ...data.tokens.map((t) => row(t.name, MAY_USE[t.access], `…${t.ending}`, when(t.createdAt), t.lastUsedAt ? when(t.lastUsedAt) : "never", h("div", { class: "row" },
      h("button", { class: "small secondary", onclick: () => changeToken(t, "regenerate") }, "Regenerate"),
      h("button", { class: "small secondary", onclick: () => changeToken(t, "revoke") }, "Revoke")))));
}

/** The one time a token is shown: the service keeps only its fingerprint. */
function showNewToken(data, firewall = []) {
  const { issued } = data;
  const line = (label, value) => h("div", {}, h("p", { class: "hint" }, label), h("div", { class: "cmd" }, h("input", { class: "mono", readonly: "", value, "aria-label": label, onfocus: (e) => e.target.select() }), copyButton(value)));
  $("#token-new").replaceChildren(...[
    h("h2", {}, `New token for ${issued.name}`),
    h("p", {}, "Copy it now: it can't be shown again. Anyone who has it can use the service from an allowed computer."),
    line("Token, for signing in to the web page", issued.token),
    issued.access === "mcp" ? line("Or this command, to connect Claude Code on their computer", `claude mcp add --transport http forge-assets ${data.url}/mcp --header "Authorization: Bearer ${issued.token}"`) : null,
    firewall.length ? h("div", {}, h("p", { class: "hint" }, "Run once on this computer, so the firewall lets them in"), firewall.map((c) => h("div", { class: "cmd" }, h("span", { class: "mono" }, c), copyButton(c)))) : null,
    h("button", { type: "button", onclick: hideNewToken }, "Done, I copied it"),
  ].filter(Boolean));
  $("#token-new").hidden = false;
  $("#token-new").scrollIntoView({ block: "nearest" });
}
function hideNewToken() { $("#token-new").replaceChildren(); $("#token-new").hidden = true; }

async function changeToken(t, what) {
  const ask = what === "revoke" ? `Revoke ${t.name}'s token? It stops working at once.` : `Make a new token for ${t.name}? The old one stops working at once.`;
  if (!confirm(ask)) return;
  const out = $("#token-result");
  hideNewToken();
  try {
    const data = await adminJson(`/api/admin/tokens/${t.id}/${what}`, { method: "POST" });
    drawAdmin(data);
    if (data.issued) showNewToken(data);
    out.className = "result";
    out.textContent = what === "revoke" ? `Revoked ${t.name}'s token. Their computer stays in the address lists until you remove it there.` : "";
  } catch (e) { out.className = "result bad"; out.textContent = e.message; }
}

$("#token-add").addEventListener("submit", async (e) => {
  e.preventDefault();
  const form = e.target, body = Object.fromEntries(new FormData(form)), out = $("#token-result");
  hideNewToken();
  try {
    const data = await adminJson("/api/admin/tokens", { method: "POST", body: JSON.stringify(body) });
    const address = body.address.trim().toLowerCase().replace(/\.$/, "");
    const row = [...data.lists.mcp, ...data.lists.web].find((r) => r.value === address);
    drawAdmin(data);
    showNewToken(data, row ? firewallLines(row) : []);
    out.className = row?.error ? "result bad" : "result";
    out.textContent = row?.error ? `The token works, but the name ${address} ${row.error}.` : "";
    form.reset();
  } catch (err) { out.className = "result bad"; out.textContent = err.message; }
});

function drawAdmin(data) {
  $("#admin-body").hidden = false;
  if (!$("#rules-json").value) loadRules();
  loadFirewall();
  drawTokens(data);
  const blocks = Object.entries(LIST_INFO).map(([list, [title, about]]) => {
    const rows = data.lists[list].map((r) => {
      const fw = firewallLines(r);
      return h("tr", {},
        h("td", {}, h("span", { class: "mono" }, r.value), r.note ? h("div", { class: "hint" }, r.note) : null),
        h("td", {}, r.source),
        h("td", {},
          list === "hostnames" || r.value === r.addresses[0] ? null : r.addresses.length ? r.addresses.join(", ") : null,
          r.error ? h("div", { class: "err" }, r.error) : null),
        h("td", {}, fw.map((line) => h("div", { class: "cmd" }, h("span", { class: "mono" }, line), copyButton(line)))),
        h("td", {}, r.source === "panel" ? h("button", { class: "small secondary", onclick: () => removeEntry(list, r) }, "Remove") : null),
      );
    });
    return h("div", {},
      h("h2", { class: "sub" }, title), h("p", { class: "hint" }, about),
      h("table", { class: "jobs" },
        h("thead", {}, h("tr", {}, h("th", {}, "Address or name"), h("th", {}, "From"), h("th", {}, "Points to"), h("th", {}, "Firewall"), h("th", {}))),
        h("tbody", {}, rows.length ? rows : h("tr", {}, h("td", { colspan: 5, class: "empty" }, "Nothing here yet.")))));
  });
  $("#admin-lists").replaceChildren(...blocks);
}

async function removeEntry(list, row) {
  if (!confirm(`Remove ${row.value} from "${LIST_INFO[list][0]}"? It loses access at once.`)) return;
  const out = $("#admin-result");
  try {
    drawAdmin(await adminJson("/api/admin/access/remove", { method: "POST", body: JSON.stringify({ list, value: row.value }) }));
    const fw = firewallLines(row, "remove");
    out.className = "result";
    out.textContent = `Removed ${row.value}.${fw.length ? ` To close the firewall for it too, run on this computer: ${fw.join("; ")}` : ""}`;
  } catch (e) { out.className = "result bad"; out.textContent = e.message; }
}

$("#admin-add").addEventListener("submit", async (e) => {
  e.preventDefault();
  const f = new FormData(e.target), out = $("#admin-result");
  const list = f.get("list");
  try {
    const data = await adminJson("/api/admin/access", { method: "POST", body: JSON.stringify({ list, value: f.get("value"), note: f.get("note") }) });
    drawAdmin(data);
    const value = String(f.get("value")).trim().toLowerCase().replace(/\.$/, "");
    const row = data.lists[list].find((r) => r.value === value);
    const fw = row ? firewallLines(row) : [];
    out.className = row?.error ? "result bad" : "result";
    out.textContent = [
      `Added ${value}. It applies now.`,
      row?.error ? `But the name ${row.error}.` : null,
      fw.length ? `Run once on this computer so the firewall lets it in: ${fw.join("; ")}` : null,
    ].filter(Boolean).join(" ");
    e.target.reset();
  } catch (err) {
    if (err.message.startsWith("Wrong admin password")) adminSignOut(err.message);
    out.className = "result bad"; out.textContent = err.message;
  }
});

// ---- admin: firewall ----
let fwData;
const FW_RULES = {
  forge: "Forge Assets: web page and MCP",
  cam: "Fake camera (make cam-up)",
  ssh: "SSH: logging in from another computer",
  vision: "vision-service, from the local-vision project",
};
function fwModes(data) {
  return { none: "Nobody", listed: "Computers in the lists above", ...(data.network ? { network: `Whole home network (${data.network})` } : {}) };
}
function drawFirewall(data, message = "") {
  const hadData = !!fwData;
  fwData = data;
  const f = $("#fw-form"), hp = data.helper;
  f.elements.enabled.checked = data.enabled;
  const modes = fwModes(data);
  $("#fw-rows").replaceChildren(...Object.entries(FW_RULES).map(([id, label]) => h("tr", {},
    h("td", {}, label),
    h("td", { class: "mono" }, (data.ports[id] || []).join(", ")),
    h("td", {}, h("select", { name: `mode-${id}`, "aria-label": `Who may connect to ${label}` },
      ...Object.entries(modes).map(([v, text]) => h("option", { value: v, ...(data.modes[id] === v ? { selected: "" } : {}) }, text)))),
    h("td", { class: "mono" }, data.rules[id]?.length ? data.rules[id].join(", ") : h("span", { class: "hint" }, "nobody")))));
  const state = !hp.installed
    ? "Not connected to the firewall yet: run make firewall-install once on this computer (it asks for your password). Until then, saving here changes nothing."
    : hp.state === "error" ? `The firewall helper refused the last change: ${hp.error}`
    : hp.pending ? "Saved. Waiting for the firewall helper to apply it…"
    : `The firewall is ${hp.active ? "on" : "off"}. Last applied ${new Date(hp.appliedAt).toLocaleString()}.`;
  $("#fw-state").textContent = state;
  $("#fw-state").className = hp.installed && hp.state === "error" ? "error" : "hint";
  const out = $("#fw-result");
  out.className = "result"; out.textContent = message;
  // The lists' firewall commands depend on whether the helper is installed.
  if (!hadData && hp.installed) loadAdminLists();
  if (hp.pending) setTimeout(() => { if (tab === "admin") loadFirewall(); }, 2000);
}
async function loadFirewall(message, opts) {
  try { drawFirewall(await adminJson("/api/admin/firewall", opts), message); } catch (e) { $("#fw-result").className = "result bad"; $("#fw-result").textContent = e.message; }
}
async function loadAdminLists() {
  try { drawAdmin(await adminJson("/api/admin/access")); } catch { /* the next visit shows it */ }
}
$("#fw-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const f = e.target;
  const body = { enabled: f.elements.enabled.checked, modes: Object.fromEntries(Object.keys(FW_RULES).map((id) => [id, f.elements[`mode-${id}`].value])) };
  if (body.enabled && body.modes.ssh === "none") {
    if (!confirm("SSH will be closed to every other computer, so you can only log in at this computer itself. Go ahead?")) return;
    body.confirmNoSsh = true;
  }
  await loadFirewall("Saved.", { method: "POST", body: JSON.stringify(body) });
});

// ---- settings: concept ----
const CONCEPT_TEXTS = ["title", "world", "image", "figures", "maps", "models"];
const conceptForm = $("#concept-form");
let conceptData, shownConcept;
const findInSettings = conceptFinder($("#concept-find"), $("#concept-pick"));
const picked = () => conceptData.concepts.find((c) => c.id === shownConcept);
const conceptTexts = () => Object.fromEntries(CONCEPT_TEXTS.map((k) => [k, conceptForm.elements[k].value]));
const conceptEdited = () => CONCEPT_TEXTS.some((k) => conceptForm.elements[k].value !== picked()[k]);
const fillConcept = (texts) => { for (const k of CONCEPT_TEXTS) conceptForm.elements[k].value = texts[k] ?? ""; };

function drawConcept() {
  const c = picked(), active = c.id === conceptData.active;
  $("#concept-use").disabled = active;
  for (const radio of $("#concept-pick").querySelectorAll("input")) radio.checked = radio.value === c.id;
  $("#concept-state").textContent = `${c.title}: ${active ? "in use now." : `not in use. In use now: ${conceptData.concepts.find((x) => x.id === conceptData.active).title}.`} ` +
    (c.id === "blank" ? "Blank adds nothing: your prompts are used as they are." : c.changed ? "A preset you have changed." : c.preset ? "A preset." : `Your own concept, named ${c.id} for Claude.`);
  conceptForm.querySelector("[type=submit]").disabled = c.id === "blank";
  const remove = $("#concept-remove");
  remove.textContent = c.changed ? "Put back the preset" : "Delete";
  remove.hidden = c.preset && !c.changed;
  remove.disabled = active && !c.preset;
  const preview = $("#concept-preview"), drawing = Boolean(conceptData.drawing[c.id]);
  preview.hidden = c.preset && !c.changed;
  preview.disabled = drawing;
  preview.textContent = drawing ? "Drawing…" : c.picture?.startsWith("/api/") ? "Draw the preview again" : "Draw a preview";
}
function drawConceptCards(data) {
  conceptData = data;
  $("#concept-pick").replaceChildren(...conceptGroups(data, (c) => h("label", { class: "concept-card" }, h("input", { type: "radio", name: "concept", value: c.id }), ...conceptFace(c, data.active))));
  findInSettings();
  for (const [form, { id }] of formConcept) {
    const c = data.concepts.find((x) => x.id === id);
    if (c) formConcept.set(form, c); else formConcept.delete(form);
  }
  drawConceptLabel(inUseOf(data));
  for (const [id, job] of Object.entries(data.drawing)) followPreview(id, job);
}
/** Waits for a preview, then shows it on its card; texts being edited stay as they are. */
const following = new Set();
async function followPreview(id, job) {
  if (following.has(job)) return;
  following.add(job);
  const note = $("#concept-preview-note"), title = conceptData.concepts.find((c) => c.id === id)?.title ?? id;
  let j, missed = 0;
  do {
    await new Promise((r) => setTimeout(r, 2000));
    j = await json(`/api/jobs/${job}`).catch(() => undefined);
    missed = j ? 0 : missed + 1;
    if (missed > 30) { note.textContent = "The service doesn't answer. Reload the page to see the preview."; following.delete(job); return; }
    if (j) note.textContent = `Preview of ${title}: ${j.state === "queued" ? waitText(j) || "waiting in the queue" : j.progress.step}.`;
  } while (!j || !j.finishedAt);
  note.textContent = j.state === "done" ? `The preview of ${title} is ready.` : `The preview of ${title} wasn't drawn: ${j.error ?? j.state}`;
  following.delete(job);
  const data = await json("/api/concepts").catch(() => undefined);
  if (!data) return;
  if (data.concepts.some((c) => c.id === shownConcept)) { drawConceptCards(data); drawConcept(); } else changeConcept();
}
$("#concept-preview").addEventListener("click", async () => {
  const c = picked(), note = $("#concept-preview-note");
  if (conceptEdited()) { note.textContent = "Save your changes first: the preview is drawn from the saved texts."; return; }
  try {
    const job = await postJson(`/api/concepts/${c.id}/preview`, {});
    conceptData.drawing[c.id] = job.id;
    note.textContent = `Preview of ${c.title}: waiting in the queue.`;
    drawConcept(); followPreview(c.id, job.id);
  } catch (e) { note.textContent = e.message; }
});
async function changeConcept(message = "", path = "", opts) {
  const out = $("#concept-result");
  try {
    const data = await json(`/api/concepts${path}`, { headers: { "Content-Type": "application/json" }, ...opts });
    $("#concept-preview-note").textContent = "";
    drawConceptCards(data);
    shownConcept = [data.selected, shownConcept, data.active].find((id) => data.concepts.some((c) => c.id === id));
    fillConcept(picked()); drawConcept();
    out.className = "result"; out.textContent = message;
  } catch (e) { out.className = "result bad"; out.textContent = e.message; }
}
/** Somebody else may have changed the concepts since; unsaved texts are left alone. */
const loadSettings = () => { if (!conceptData || !conceptEdited()) changeConcept(); };
const loseEdits = () => !conceptEdited() || confirm("Your unsaved changes to these texts will be lost. Go on?");
$("#concept-pick").addEventListener("change", (e) => {
  if (loseEdits()) { shownConcept = e.target.value; fillConcept(picked()); }
  $("#concept-result").textContent = $("#concept-preview-note").textContent = "";
  drawConcept();
});
$("#concept-use").addEventListener("click", () => {
  if (loseEdits()) changeConcept(`${picked().title} is in use from now on.`, `/${picked().id}/use`, { method: "POST" });
});
conceptForm.addEventListener("submit", (e) => {
  e.preventDefault();
  changeConcept("Saved.", `/${picked().id}`, { method: "PUT", body: JSON.stringify(conceptTexts()) });
});
$("#concept-new").addEventListener("click", () => {
  if (!conceptForm.reportValidity()) return;
  changeConcept("Saved as a new concept. Press “Use this concept” to switch to it.", "", { method: "POST", body: JSON.stringify(conceptTexts()) });
});
$("#concept-remove").addEventListener("click", () => {
  const c = picked();
  if (confirm(c.preset ? "Put back the preset's own texts? Your changes will be lost." : `Delete ${c.title}? This can't be undone.`)) {
    changeConcept(c.preset ? "The preset is back." : "Deleted.", `/${c.id}`, { method: "DELETE" });
  }
});
$("#concept-draft").addEventListener("click", async () => {
  const request = $("#concept-request"), note = $("#concept-draft-note"), button = $("#concept-draft"), change = $("#concept-change").checked;
  if (request.value.trim().length < 3) { note.textContent = "Describe the project first."; request.focus(); return; }
  if (!change && !loseEdits()) return;
  button.disabled = true; note.className = "hint"; note.textContent = "Writing… about 20 s, or up to 2 minutes if the model must load first.";
  try {
    fillConcept(await postJson("/api/concepts/draft", ({ request: request.value, model: $("#concept-model").value, ...(change ? { current: { ...conceptTexts(), title: conceptForm.elements.title.value || "Untitled" } } : {}) })));
    note.textContent = "The draft is in the fields below and isn't saved yet. Read it, edit it, then save it as a new concept.";
  } catch (e) { note.className = "error"; note.textContent = e.message; } finally { button.disabled = false; }
});

// ---- admin: check rules ----
function drawRules(data, message = "") {
  const { ok, warn, bad } = data.totals, out = $("#rules-result");
  $("#rules-json").value = JSON.stringify(data.rules, null, 2);
  $("#rules-default").disabled = !data.own && !data.error;
  out.className = data.error ? "result bad" : "result";
  out.textContent = `${data.error || message || (data.own ? "Your own rules are in use." : "The defaults are in use.")} Library now: ${ok} no problems, ${warn} worth a look, ${bad} clearly wrong.`;
}
async function changeRules(message, opts) {
  try { drawRules(await adminJson("/api/admin/check-rules", opts), message); } catch (e) { $("#rules-result").className = "result bad"; $("#rules-result").textContent = e.message; }
}
const loadRules = () => changeRules();
$("#rules-form").addEventListener("submit", (e) => {
  e.preventDefault();
  let rules;
  try { rules = JSON.parse($("#rules-json").value); } catch (err) {
    $("#rules-result").className = "result bad"; $("#rules-result").textContent = `Not saved: this isn't valid JSON. ${err.message}`;
    return;
  }
  changeRules("Saved.", { method: "PUT", body: JSON.stringify(rules) });
});
$("#rules-default").addEventListener("click", () => {
  if (confirm("Put back the default rules? Your changes will be lost.")) changeRules("The defaults are back.", { method: "DELETE" });
});

let resizeTimer;
addEventListener("resize", () => {
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(() => { if (tab === "queue" && tlData) drawTimeline(); if (tab === "usage" && usageData) drawDays(); }, 150);
});

// ---- start ----
let statusTimer;
function start() {
  $("#signin").hidden = true; $("#app").hidden = false;
  loadStatus(); clearInterval(statusTimer); statusTimer = setInterval(loadStatus, 5000);
  show(tab);
}
if (token) start(); else signOut();

// ---- lore ----
let loreCurrent;
async function loadLore() {
  let entries;
  try { entries = await json("/api/lore"); } catch (err) { $("#lore-result").textContent = err.message; return; }
  $("#lore-list").replaceChildren(...(entries.length ? entries.map((e) => h("li", {},
    h("button", { type: "button", "aria-current": String(e.name === loreCurrent), onclick: () => openLore(e.name) },
      e.title, h("span", { class: "hint" }, `${e.kind} · ${e.words} words${e.source === "imagined" ? " · imagined" : ""}`)))) : [h("li", { class: "empty hint" }, "No lore yet. Write the first entry, or let the big model imagine one.")]));
}
function newLore() {
  loreCurrent = undefined;
  const f = $("#lore-form"); f.reset();
  f.elements.name.readOnly = false;
  $("#lore-heading").textContent = "New entry"; $("#lore-meta").textContent = ""; $("#lore-result").textContent = "";
  $("#lore-delete").hidden = true;
  loadLore();
}
async function openLore(name) {
  let e;
  try { e = await json(`/api/lore/${encodeURIComponent(name)}`); } catch (err) { $("#lore-result").textContent = err.message; return; }
  loreCurrent = e.name;
  const f = $("#lore-form");
  f.elements.name.value = e.name; f.elements.name.readOnly = true;
  f.elements.title.value = e.title; f.elements.kind.value = e.kind; f.elements.text.value = e.text;
  $("#lore-heading").textContent = e.title;
  $("#lore-meta").textContent = `${e.source === "imagined" ? "Imagined by the lore model" : "Written by hand"} · created ${when(e.createdAt)} · changed ${when(e.updatedAt)}`;
  $("#lore-result").textContent = ""; $("#lore-delete").hidden = false;
  loadLore();
}
$("#lore-new").addEventListener("click", newLore);
$("#lore-form").addEventListener("submit", async (ev) => {
  ev.preventDefault();
  const f = new FormData(ev.target), out = $("#lore-result");
  const name = f.get("name");
  if (!loreCurrent && (await api(`/api/lore/${encodeURIComponent(name)}`)).ok && !confirm(`An entry named "${name}" exists. Replace it? Its old text is kept in its history file.`)) return;
  try {
    await json(`/api/lore/${encodeURIComponent(name)}`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ title: f.get("title"), kind: f.get("kind"), text: f.get("text") }) });
    await openLore(name);
    out.className = "result"; out.textContent = "Saved.";
  } catch (err) { out.className = "result bad"; out.textContent = err.message; }
});
$("#lore-delete").addEventListener("click", async () => {
  if (!loreCurrent || !confirm(`Delete "${loreCurrent}"? Its last text stays in data/forge/lore/history on the asset computer.`)) return;
  try {
    await json(`/api/lore/${encodeURIComponent(loreCurrent)}`, { method: "DELETE" });
    newLore();
    $("#lore-result").textContent = "Deleted.";
  } catch (err) { $("#lore-result").className = "result bad"; $("#lore-result").textContent = err.message; }
});
$("#lore-imagine").addEventListener("submit", async (ev) => {
  ev.preventDefault();
  const form = ev.target, f = new FormData(form), out = form.querySelector(".result");
  out.className = "result"; out.textContent = "Submitting…";
  try {
    const job = await json("/api/jobs/lore", { method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: f.get("name"), title: f.get("title"), kind: f.get("kind"), length: f.get("length"), request: f.get("request") }) });
    out.textContent = `Queued${job.queue?.estimatedFinishSeconds ? `; ready in about ${roughly(job.queue.estimatedFinishSeconds)}` : ""}. It appears in the list when done; follow it in History.`;
  } catch (err) { out.className = "result bad"; out.textContent = err.message; }
});

// ---- sprites ----
const DIRS = ["N", "NE", "E", "SE", "S", "SW", "W", "NW"];
const ARROWS = { N: "↑", NE: "↗", E: "→", SE: "↘", S: "↓", SW: "↙", W: "←", NW: "↖" };
let spriteName, spriteSet, spriteTimer;
const pathOf = (url) => new URL(url).pathname;
const postJson = (path, body) => json(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
const approvedOf = (versions) => versions?.find((v) => v.status === "approved");
/** The version a cell shows: the approved one, else the newest that isn't rejected. */
const shownOf = (versions) => approvedOf(versions) || versions?.findLast((v) => v.status !== "rejected") || versions?.at(-1);
/** A named do-something has a row of its own, "do-something.name"; requests give the two parts apart. */
const keyOf = (r) => (r.label ? `${r.action}.${r.label}` : r.action);
const partsOf = (key) => { const [action, label] = key.split("."); return label ? { action, label } : { action }; };
const versionsOf = (action, d) => (action ? spriteSet.cells[action]?.[d] : spriteSet.views[d]) || [];

function goToSprite(name) { spriteName = name; show("sprites"); }

async function loadSprites() {
  clearTimeout(spriteTimer);
  let sets;
  try { sets = await json("/api/sprites"); } catch { return; }
  $("#sprite-list").replaceChildren(...(sets.length ? sets.map((s) => h("li", {},
    h("button", { type: "button", "aria-current": String(s.name === spriteName), onclick: () => { spriteName = s.name; loadSprites(); } },
      s.name, h("span", { class: "hint" }, `${s.approvedCells.length} animation${s.approvedCells.length === 1 ? "" : "s"} approved${s.waitingForReview.length ? ` · ${s.waitingForReview.length} not approved yet` : ""}`)))) : [h("li", { class: "empty hint" }, "No sprite sets yet.")]));
  $("#sprite-create").hidden = Boolean(spriteName); $("#sprite-set").hidden = !spriteName;
  if (!spriteName) return;
  const name = spriteName;
  let set, jobs;
  try { [set, jobs] = await Promise.all([json(`/api/sprites/${name}`), json("/api/jobs?limit=100")]); } catch (e) { $("#sprite-jobs").textContent = e.message; return; }
  if (name !== spriteName) return;
  const mine = jobs.filter((j) => j.type === "sprite" && j.request.name === name);
  const active = mine.filter(isActive);
  if (spriteSet?.name !== name) resetMake();
  if (JSON.stringify(set) !== JSON.stringify(spriteSet)) { spriteSet = set; drawSprite(); }
  const last = mine[0];
  $("#sprite-jobs").replaceChildren(...(active.length ? active.map((j) => h("div", {}, `${j.request.part === "views" ? "Views" : spriteSet.actions[keyOf(j.request)] || keyOf(j.request)} ${j.request.directions.join(", ")}: ${waitText(j) || j.progress.step}`))
    : last?.state === "failed" ? [h("span", { class: "error" }, `The last job failed: ${last.error}`)] : []));
  if (tab === "sprites") spriteTimer = setTimeout(loadSprites, active.length ? 3000 : 15000);
}

// The new set's picture: a library version, or the file in the form; choosing one clears the other.
let spriteSource = "", uploadUrl;
function showSource(picture, text) {
  $("#sprite-source").replaceChildren(picture || h("span", { class: "hint" }, "No picture yet"));
  $("#sprite-source-name").textContent = text || "The whole subject, only one, plain background.";
}
function chooseSource(name, version) {
  spriteSource = `${name}@${version}`;
  $("#sprite-create").elements.file.value = "";
  showSource(img(`/api/assets/${name}/${version}/preview`, spriteSource), `Chosen: ${spriteSource}`);
}
$("#sprite-create").elements.file.addEventListener("change", (e) => {
  const file = e.target.files[0];
  URL.revokeObjectURL(uploadUrl);
  spriteSource = "";
  if (!file) return showSource();
  uploadUrl = URL.createObjectURL(file);
  showSource(h("img", { src: uploadUrl, alt: file.name }), `To upload: ${file.name}`);
});

/** Lets the user pick a library picture; `pick(name, version)` gets it. */
async function choosePicture(title, chosen, pick) {
  const body = $("#detail-body");
  stopDetail();
  body.replaceChildren(loadingBox("Loading…"));
  $("#detail").showModal();
  let assets;
  try { assets = await json("/api/assets?type=image"); } catch (e) { body.replaceChildren(h("p", { class: "error" }, e.message)); return; }
  const all = assets.flatMap((a) => [...a.versions].reverse().filter((v) => v.status !== "rejected").map((v) => ({ name: a.name, kind: a.kind, ...v })));
  const status = h("select", { "aria-label": "Which versions" }, h("option", { value: "approved" }, "approved only"), h("option", { value: "" }, "all versions"));
  const search = h("input", { type: "search", placeholder: "Search by name", "aria-label": "Search by name" });
  const grid = h("div", { class: "grid" });
  const draw = () => {
    const found = all.filter((v) => (!status.value || v.status === status.value) && v.name.includes(search.value.trim().toLowerCase()));
    grid.replaceChildren(...(found.length ? found.map((v) => h("button", { type: "button", class: "card", "aria-pressed": String(`${v.name}@${v.version}` === chosen), onclick: () => { $("#detail").close(); pick(v.name, v.version); } },
      h("div", { class: "pic" }, img(`/api/assets/${v.name}/${v.version}/preview`, `${v.name}@${v.version}`)),
      h("div", { class: "meta" }, h("strong", {}, `${v.name}@${v.version}`), `${v.kind} · `, h("span", { class: `badge ${v.status}` }, v.status))))
      : [h("p", { class: "empty" }, "No pictures match. Try “all versions”.")]));
  };
  status.addEventListener("change", draw); search.addEventListener("input", draw);
  if (!all.some((v) => v.status === "approved")) status.value = "";
  body.replaceChildren(h("div", { class: "bar" }, h("h2", {}, title), search, status), grid);
  draw(); search.focus();
}
$("#sprite-choose").addEventListener("click", () => choosePicture("Choose the picture", spriteSource, chooseSource));

function drawSubject() {
  const f = $("#sprite-create").elements, vehicle = f.subject.value === "vehicle";
  f.height.parentElement.hidden = vehicle; f.cameraTilt.parentElement.hidden = f.facing.parentElement.hidden = !vehicle;
  f.description.placeholder = vehicle ? "a black steam roller with a studded drum" : "a stocky bearded blacksmith holding a hammer";
}
$("#sprite-create").elements.subject.addEventListener("change", drawSubject);

$("#sprite-new").addEventListener("click", () => { spriteName = undefined; loadSprites(); });
$("#sprite-create").addEventListener("submit", async (e) => {
  e.preventDefault();
  const form = e.target, f = new FormData(form), out = form.querySelector(".result");
  out.className = "result"; out.textContent = "Creating…";
  try {
    let source = spriteSource;
    if (f.get("file")?.size) source = (await json(`/references/${encodeURIComponent(`${f.get("name")}-source`)}`, { method: "PUT", body: f.get("file") })).name;
    if (!source) throw new Error("Choose a picture from the library, or upload one.");
    const set = await postJson("/api/sprites", { name: f.get("name"), source, description: f.get("description"), subject: f.get("subject"),
      ...(f.get("subject") === "vehicle" ? { facing: f.get("facing"), cameraTilt: f.get("cameraTilt") } : { height: Number(f.get("height")) }) });
    out.textContent = ""; form.reset(); drawSubject(); spriteSource = ""; showSource(); goToSprite(set.name);
  } catch (err) { out.className = "result bad"; out.textContent = err.message; }
});

function drawSprite() {
  const s = spriteSet;
  $("#sprite-title").textContent = s.name;
  $("#sprite-about").textContent = `${s.description} · from ${s.source} · ${s.subject === "vehicle" ? `vehicle, camera ${s.cameraTilt}, pictures ${s.viewSize}×${s.viewSize} with the wheels' middle at ${s.pivot.x}, ${s.pivot.y}` : `${s.height} px tall in cells of ${s.cell}×${s.cell}`}`;
  const row = (action, label) => h("tr", {},
    h("th", { scope: "row" }, label, s.sheets[action] ? h("div", { class: "sheet" },
      h("button", { class: "small secondary", title: `${s.sheets[action].directions.join(", ")}: approved animations only`, onclick: () => downloadSheet(action, "png") }, "Sheet"),
      h("button", { class: "small secondary", title: "Frames, timing and tags in Aseprite's format; Phaser reads it", onclick: () => downloadSheet(action, "json") }, "JSON")) : null),
    DIRS.map((d) => {
      const versions = versionsOf(action, d), v = shownOf(versions);
      if (!v) return h("td", {}, h("button", { class: "cell empty-cell", title: `Make ${label} ${d}`, "aria-label": `Make ${label} ${d}`, onclick: () => prefill(action, d) }, "+"));
      const more = versions.filter((x) => x.status === "new" && x !== v).length;
      return h("td", {}, h("button", { class: "cell", title: `${label} ${d} ${v.version}`, onclick: () => openCell(action, d) },
        img(pathOf(action ? v.preview : v.image), `${label} ${d}`),
        h("span", { class: `badge ${v.status}` }, v.status === "new" ? "to review" : v.status), more ? h("span", { class: "badge" }, ` +${more}`) : null));
    }));
  $("#sprite-grid").replaceChildren(
    h("thead", {}, h("tr", {}, h("th", {}), DIRS.map((d) => h("th", { scope: "col" }, `${ARROWS[d]} ${d}`)))),
    h("tbody", {}, row("", "View"), Object.entries(s.actions).map(([a, title]) => row(a, title))));
  const what = $("#sprite-make").elements.what, chosen = what.value;
  what.replaceChildren(h("option", { value: "" }, "View (still picture)"), ...Object.entries(s.actions).filter(([a]) => !partsOf(a).label).map(([a, title]) => h("option", { value: a }, title)));
  what.value = chosen in s.actions && !partsOf(chosen).label ? chosen : "";
  drawMake();
}

async function downloadSheet(action, type) {
  const path = pathOf(spriteSet.sheets[action][type]);
  URL.revokeObjectURL(blobUrls.get(path)); blobUrls.delete(path);
  await download(path, `${spriteSet.name}-${action}.${type}`).catch((e) => alert(e.message));
}

const makeForm = $("#sprite-make");
for (const d of DIRS) $("#sprite-dirs").append(h("label", { class: "check" }, h("input", { type: "checkbox", name: "directions", value: d }), `${ARROWS[d]} ${d}`));
function resetMake() { makeForm.reset(); makeForm.querySelector(".result").textContent = ""; }

/** What an action is made from: the approved view, or the action it plays backwards. */
const basisOf = (action, d) => approvedOf(versionsOf(spriteSet.reversedActions[action] || "", d));
/** Directions without an approved view can't be animated yet; the rest of the form follows what is being made. */
function drawMake() {
  if (!spriteSet) return;
  const f = makeForm.elements, action = f.what.value, reversed = spriteSet.reversedActions[action];
  f.count.parentElement.hidden = f.seed.parentElement.hidden = f.detail.parentElement.hidden = Boolean(reversed);
  for (const box of $("#sprite-dirs").querySelectorAll("input")) {
    box.disabled = Boolean(action) && !basisOf(action, box.value);
    box.parentElement.title = box.disabled ? `Make and approve this ${reversed ? spriteSet.actions[reversed] : "view"} first` : "";
    if (box.disabled) box.checked = false;
  }
  f.frames.parentElement.hidden = !action;
  $("#sprite-custom").hidden = action !== "do-something";
  $("#sprite-front").hidden = Boolean(action) || spriteSet.subject === "vehicle";
  $("#sprite-detail-label").textContent = action === "do-something" ? "What the character does, e.g. “hammers on an anvil”" : "Correction for this try (optional)";
  f.detail.required = action === "do-something"; f.detail.minLength = action === "do-something" ? 3 : 0;
  const n = $("#sprite-dirs").querySelectorAll("input:checked").length * (reversed ? 1 : Number(f.count.value));
  $("#sprite-cost").textContent = reversed ? `This is ${spriteSet.actions[reversed]} played backwards, so it takes seconds. It needs an approved ${spriteSet.actions[reversed]} in the same direction.`
    : n ? `About ${roughly((action === "ladder-up" ? 260 : 130) + n * (action === "ladder-up" ? 250 : action ? 210 : 40))} of card time. Other jobs wait meanwhile.`
    : action && !DIRS.some((d) => approvedOf(spriteSet.views[d])) ? "An animation starts from an approved view. Make and approve a view first." : "Pick at least one direction.";
  makeForm.querySelector("[type=submit]").disabled = !n;
}
makeForm.addEventListener("input", drawMake);

function prefill(action, direction, detail = "") {
  // Step back to the first thing that is missing: the action played backwards, then the view.
  const wanted = action;
  if (spriteSet.reversedActions[action] && !basisOf(action, direction)) action = spriteSet.reversedActions[action];
  const needsView = action && !basisOf(action, direction);
  resetMake();
  makeForm.elements.what.value = needsView ? "" : partsOf(action).action;
  if (!needsView && action) {
    const last = versionsOf(action, direction).at(-1);
    makeForm.elements.label.value = partsOf(action).label || "";
    makeForm.elements.ending.value = last?.loop ? "loop" : last?.stays ? "stays" : "";
  }
  for (const box of $("#sprite-dirs").querySelectorAll("input")) box.checked = box.value === direction;
  makeForm.elements.detail.value = detail;
  drawMake();
  if (needsView || wanted !== action) makeForm.querySelector(".result").textContent = `${spriteSet.actions[wanted]} ${direction} is made from an approved ${needsView ? "view" : spriteSet.actions[action]} in that direction, so that comes first.`;
  makeForm.scrollIntoView({ behavior: "smooth", block: "nearest" });
  makeForm.elements.detail.focus({ preventScroll: true });
}

makeForm.addEventListener("submit", async (e) => {
  e.preventDefault();
  const f = new FormData(makeForm), out = makeForm.querySelector(".result");
  const action = f.get("what");
  const body = { directions: f.getAll("directions"), count: Number(f.get("count")) };
  if (!spriteSet.reversedActions[action] && f.get("detail").trim()) body.detail = f.get("detail").trim();
  if (f.get("seed")) body.seed = Number(f.get("seed"));
  if (action) Object.assign(body, { action, frames: Number(f.get("frames")) });
  if (action === "do-something") {
    if (f.get("label")) body.label = f.get("label");
    if (f.get("ending")) body[f.get("ending")] = true;
  }
  if (!action) body.redoFront = f.get("redoFront") === "on";
  out.className = "result"; out.textContent = "Submitting…";
  try {
    const job = await postJson(`/api/sprites/${spriteSet.name}/${action ? "animate" : "views"}`, body);
    out.textContent = `Queued (seed ${job.request.seed}). It appears in the grid when ready.`;
    loadSprites();
  } catch (err) { out.className = "result bad"; out.textContent = err.message; }
});

function openCell(action, d) {
  const name = spriteSet.name, title = action ? spriteSet.actions[action] : "View";
  const act = async (what, body) => {
    try {
      await postJson(`/api/sprites/${name}/${what}`, { ...(action ? partsOf(action) : {}), direction: d, ...body });
      await loadSprites();
      openCell(action, d);
    } catch (e) { alert(e.message); }
  };
  const block = (v) => {
    const note = h("input", { placeholder: "Note (optional)", value: v.note, "aria-label": "Note", maxlength: 1000 });
    const pick = h("input", { value: v.frames?.join(", "), "aria-label": "Frames of the clip" });
    const reframe = () => {
      const text = pick.value.trim(), list = text.split(/[\s,]+/).map(Number);
      act("reframe", { version: v.version, ...(list.length === 1 ? { count: list[0] } : { frames: list }) });
    };
    return h("div", { class: "detail sprite-version" },
      h("div", { class: "pic" }, img(pathOf(action ? v.preview : v.image), `${title} ${d} ${v.version}`)),
      h("div", {},
        h("h2", {}, `${v.version} `, h("span", { class: `badge ${v.status}` }, v.status)),
        h("p", { class: "hint" }, `${when(v.createdAt)} · seed ${v.seed}${action ? ` · ${v.frames.length} frames, ${v.frameMs} ms each · from view ${v.madeFromView}` : ""}`),
        v.detail ? h("p", { class: "hint" }, `Asked for: ${v.detail}`) : null,
        v.reversed ? h("p", { class: "hint" }, `Played backwards from ${v.reversed}`) : null,
        v.cutOff ? h("p", { class: "error" }, "Part of it may be cut off at the edge of the picture.") : null,
        v.notTurned ? h("p", { class: "error" }, "It probably still points the way the original picture does. Redo it.") : null,
        v.viewChanged ? h("p", { class: "error" }, "The approved view has changed since this was made. Redo it if they no longer match.") : null,
        v.seam > 1 ? h("p", { class: "error" }, "The loop probably jumps where it starts again. Redo it, or pick other frames.") : null,
        action ? img(pathOf(v.strip), "The frames side by side", { class: "strip" }) : null,
        note,
        h("div", { class: "row" },
          h("button", { disabled: v.status === "approved", onclick: () => act("review", { version: v.version, status: "approved", note: note.value }) }, "Approve"),
          h("button", { class: "secondary", disabled: v.status === "rejected", onclick: () => act("review", { version: v.version, status: "rejected", note: note.value }) }, "Reject")),
        action ? h("label", {}, `Frames, counted 0–${v.clipFrames - 1} in the clip; or one number, 4–8, to pick that many again`, h("div", { class: "pick" }, pick, h("button", { class: "small secondary", onclick: reframe }, "Make version with these"))) : null,
      ));
  };
  const versions = [...versionsOf(action, d)].reverse();
  $("#detail-body").replaceChildren(
    h("h2", {}, `${name} · ${title} ${ARROWS[d]} ${d}`),
    h("p", {}, h("button", { class: "small", onclick: () => { $("#detail").close(); prefill(action, d, versions[0]?.detail); } }, "Redo with a correction")),
    ...versions.map(block));
  if (!$("#detail").open) $("#detail").showModal();
}
