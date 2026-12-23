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
  const res = await fetch(path, { ...opts, headers: { Authorization: `Bearer ${token}`, ...(opts.headers || {}) } });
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
async function blobUrl(path) {
  if (blobUrls.has(path)) return blobUrls.get(path);
  const res = await api(path);
  if (!res.ok) throw new Error(`${res.status}`);
  const url = URL.createObjectURL(await res.blob());
  blobUrls.set(path, url);
  return url;
}

function img(path, alt) {
  const el = h("img", { alt, loading: "lazy" });
  blobUrl(path).then((u) => { el.src = u; }, () => { el.alt = `${alt} (preview unavailable)`; });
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
  token = ""; sessionStorage.removeItem(KEY); sessionStorage.removeItem("forge-admin");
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
  if (name === "usage") loadUsage();
  if (name === "admin") loadAdmin();
  hideTip();
}

// ---- status line ----
async function loadStatus() {
  try {
    const s = await json("/api/status");
    const el = $("#status"); el.replaceChildren();
    if (!s.comfyui.running) el.append(h("span", { class: "bad" }, "ComfyUI is not running (make comfy-up)"));
    else {
      const d = s.comfyui.devices?.[0];
      el.append(`ComfyUI ${s.comfyui.version} · ${d ? `${d.vramFreeGiB} of ${d.vramTotalGiB} GiB card memory free` : "no card"}`);
    }
    const run = s.queue.running;
    el.append(` · ${run ? `running: ${run.step}` : "idle"}${s.queue.waiting ? ` · ${s.queue.waiting} waiting` : ""} · disk ${s.disk.freeGiB} GiB free`);
  } catch { /* shown on next tick */ }
}

// ---- generate ----
$("#image-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const f = new FormData(e.target);
  const out = $("#image-result"); out.className = "result"; out.textContent = "Submitting…";
  const body = {
    name: f.get("name"), kind: f.get("kind"), prompt: f.get("prompt"),
    width: Number(f.get("width")), height: Number(f.get("height")), count: Number(f.get("count") || 1),
    transparent: f.get("transparent") === "on", useHouseStyle: f.get("useHouseStyle") === "on",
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
      useHouseStyle: f.get("useHouseStyle") === "on",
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
    const body = { name: f.get("name"), prompt: f.get("prompt"), seconds: Number(f.get("seconds")), count: Number(f.get("count") || 1), loop: f.get("loop") === "on" };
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

// ---- history ----
let jobTimer;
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
  const state = $("#job-state").value;
  let jobs;
  try { jobs = await json(`/api/jobs?limit=100${state ? `&state=${state}` : ""}`); } catch { return; }
  const rows = jobs.map((j) => {
    const r = j.request || {};
    const active = ["queued", "running", "processing"].includes(j.state);
    return h("tr", {},
      h("td", {}, when(j.createdAt), j.client ? h("div", { class: "hint" }, j.client) : null),
      h("td", {}, j.type, r.kind ? ` · ${r.kind}` : ""),
      h("td", { title: r.prompt || "" }, r.name || ""),
      h("td", {}, h("span", { class: `state ${j.state}` }, j.state), j.error ? h("div", { class: "err" }, j.error) : null),
      h("td", {}, `${j.progress.done}/${j.progress.total}`, h("div", { class: "hint" }, waitText(j) || j.progress.step)),
      h("td", {}, h("div", { class: "thumbs" }, j.versions.map((v) =>
        h("button", { onclick: () => openAsset(v.name, v.version), title: `${v.name}@${v.version}` }, img(`/api/assets/${v.name}/${v.version}/preview`, `${v.name}@${v.version}`))))),
      h("td", {}, active ? h("button", { class: "small secondary", onclick: async () => { await json(`/api/jobs/${j.id}/cancel`, { method: "POST" }).catch((e) => alert(e.message)); loadJobs(); } }, "Cancel") : null),
    );
  });
  $("#jobs").replaceChildren(...(rows.length ? rows : [h("tr", {}, h("td", { colspan: 7, class: "empty" }, "No jobs yet."))]));
  if (tab === "history") jobTimer = setTimeout(loadJobs, jobs.some((j) => ["queued", "running", "processing"].includes(j.state)) ? 2000 : 10000);
}
$("#job-state").addEventListener("change", loadJobs);

// ---- library ----
async function loadLibrary() {
  const q = new URLSearchParams();
  for (const [id, key] of [["#lib-type", "type"], ["#lib-status", "status"], ["#lib-search", "search"]]) if ($(id).value) q.set(key, $(id).value);
  let assets;
  try { assets = await json(`/api/assets?${q}`); } catch { return; }
  const cards = [];
  for (const a of assets) {
    for (const v of [...a.versions].reverse()) {
      cards.push(h("button", { class: "card", onclick: () => openAsset(a.name, v.version) },
        h("div", { class: "pic" }, img(`/api/assets/${a.name}/${v.version}/preview`, `${a.name}@${v.version}`)),
        h("div", { class: "meta" }, h("strong", {}, `${a.name}@${v.version}`), `${a.kind} · `, h("span", { class: `badge ${v.status}` }, v.status), h("div", { class: "hint" }, when(v.createdAt))),
      ));
    }
  }
  $("#grid").replaceChildren(...(cards.length ? cards : [h("p", { class: "empty" }, "Nothing here yet.")]));
}
for (const id of ["#lib-type", "#lib-status"]) $(id).addEventListener("change", loadLibrary);
let searchTimer;
$("#lib-search").addEventListener("input", () => { clearTimeout(searchTimer); searchTimer = setTimeout(loadLibrary, 250); });

// ---- detail ----
async function openAsset(name, version) {
  const body = $("#detail-body");
  body.replaceChildren(h("p", {}, "Loading…"));
  $("#detail").showModal();
  let data;
  try { data = await json(`/api/assets/${name}/${version}`); } catch (e) { body.replaceChildren(h("p", { class: "error" }, e.message)); return; }
  const r = data.record;
  const visual = r.type === "image" || r.type === "map";
  let media;
  if (r.type === "map") {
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
      player("original.flac", "Untouched model output (original.flac)"),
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
          h("dt", {}, "Prompt"), h("dd", {}, r.prompt),
          h("dt", {}, "Seed"), h("dd", {}, String(r.seed)),
          r.size ? [h("dt", {}, "Size"), h("dd", {}, `${r.size.width}×${r.size.height}`)] : null,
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
        h("div", { class: "review" },
          note,
          h("div", { class: "row" },
            h("button", { onclick: () => review("approved") }, "Approve"),
            h("button", { class: "secondary", onclick: () => review("rejected") }, "Reject"),
            r.type === "image" ? h("button", { class: "secondary", title: "Make a new version flipped left to right", onclick: mirror }, "Mirror") : null,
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
const TYPE_SLOT = { image: "1", map: "2", sound: "3", music: "4" };
const MODELS = ["FLUX.2 klein 4B", "BiRefNet", "Stable Audio 3 small SFX", "ACE-Step 1.5"];
const modelSlot = (m) => (MODELS.includes(m) ? String(MODELS.indexOf(m) + 1) : "other");
const fill = (slot) => `var(--c${slot === "other" ? "-other" : slot})`;
const TYPE_COLOR = Object.fromEntries(Object.entries(TYPE_SLOT).map(([t, n]) => [t, fill(n)]));
const modelColor = (m) => fill(modelSlot(m));
/** Slot 1 is dark enough for white text; the others need dark text. */
const darkText = (color) => color !== fill("1");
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
      for (const j of jobs.filter((j) => j.startedAt)) {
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
      h("div", {}, started ? `waited ${duration(waited)}` : waitText({ queue: j.queue, progress: { step: j.step } })),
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

function drawInLine() {
  const active = tlData.jobs.filter(isActive).sort((a, b) => (a.queue?.position ?? 0) - (b.queue?.position ?? 0));
  const rows = active.map((j) => h("tr", {},
    h("td", {}, j.queue?.position == null ? "running" : String(j.queue.position)),
    h("td", {}, j.client),
    h("td", {}, swatch(TYPE_SLOT[j.type]), j.type),
    h("td", {}, `${j.name}${j.count > 1 ? ` ×${j.count}` : ""}`),
    h("td", {}, h("span", { class: `state ${j.state}` }, j.state)),
    h("td", {}, waitText({ queue: j.queue, progress: { step: j.step } })),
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
  );
  const made = (m) => [
    m.images ? `${m.images} image${m.images > 1 ? "s" : ""}` : null,
    m.audioSeconds ? `${duration(m.audioSeconds)} of audio` : null,
    m.audioCodes ? `${m.audioCodes.toLocaleString()} audio codes` : null,
  ].filter(Boolean).join(" · ") || "–";
  $("#usage-models").replaceChildren(...(u.models.length ? u.models.map((m) => h("tr", {},
    h("td", { title: m.files.join("\n") }, swatch(modelSlot(m.model)), m.model),
    h("td", {}, String(m.runs)), h("td", {}, duration(m.gpuSeconds)), h("td", {}, duration(m.averageSeconds)),
    h("td", {}, String(m.loads)), h("td", {}, m.loadSeconds == null ? "–" : `about ${duration(m.loadSeconds)}`),
    h("td", {}, made(m)), h("td", {}, String(m.failed)),
  )) : [h("tr", {}, h("td", { colspan: 8, class: "empty" }, "No model runs in this period."))]));
  $("#usage-clients").replaceChildren(...(u.clients.length ? u.clients.map((c) => h("tr", {},
    h("td", {}, c.client), h("td", {}, String(c.jobs)), h("td", {}, String(c.done)), h("td", {}, String(c.failed)), h("td", {}, String(c.cancelled)),
    h("td", {}, String(c.versions)), h("td", {}, duration(c.gpuSeconds)), h("td", {}, duration(c.averageWaitSeconds)), h("td", {}, duration(c.longestWaitSeconds)),
  )) : [h("tr", {}, h("td", { colspan: 9, class: "empty" }, "No jobs in this period."))]));
  $("#usage-note").textContent = [
    u.firstRunLogged ? `Model runs are counted from ${when(u.firstRunLogged)}; earlier runs weren't logged.` : "No model runs logged yet.",
    "Card time is how long ComfyUI worked on each run, including loading models.",
    "A load is a run whose model wasn't on the card yet; load time is how much longer those runs took on average.",
    "Audio codes are the tokens ACE-Step's planner writes, 5 per second of music. The other models don't write tokens: they draw or render in a few refinement steps.",
  ].join(" ");
  drawDays();
}
$("#usage-days").addEventListener("change", loadUsage);

function drawDays() {
  const box = $("#usage-days-chart"), days = usageData.days;
  const present = [...MODELS, ...new Set(days.flatMap((d) => Object.keys(d.gpuSeconds)).filter((m) => !MODELS.includes(m)))]
    .filter((m) => days.some((d) => d.gpuSeconds[m]));
  $("#usage-legend").replaceChildren(...legend(present.map((m) => [m, `sw-${modelSlot(m)}`])));
  if (!days.length) { box.replaceChildren(h("p", { class: "empty" }, "Nothing ran in this period.")); return; }
  const W = Math.max(320, box.clientWidth), H = 220, LEFT = 52, BOTTOM = 24, TOP = 10;
  const minutes = (d) => Object.values(d.gpuSeconds).reduce((a, b) => a + b, 0) / 60;
  const max = Math.max(...days.map(minutes));
  const stepY = [0.5, 1, 2, 5, 10, 15, 30, 60, 120, 240, 480].find((s) => max / s <= 4) ?? 960;
  const top = Math.max(stepY, Math.ceil(max / stepY) * stepY);
  const y = (m) => TOP + (1 - m / top) * (H - TOP - BOTTOM);
  const slot = (W - LEFT - 8) / days.length, bw = Math.min(44, slot * 0.62);
  const svg = sv("svg", { width: W, height: H, viewBox: `0 0 ${W} ${H}`, role: "img", "aria-label": "Card time per day, by model" });
  for (let m = 0; m <= top + 1e-9; m += stepY) {
    svg.append(sv("line", { class: "grid", x1: LEFT, x2: W, y1: y(m), y2: y(m) }), sv("text", { x: LEFT - 6, y: y(m) + 4, "text-anchor": "end" }, `${m} min`));
  }
  const every = Math.ceil(days.length / Math.max(1, Math.floor((W - LEFT) / 70)));
  days.forEach((d, i) => {
    const cx = LEFT + slot * i + slot / 2;
    let base = 0;
    const order = present.filter((m) => d.gpuSeconds[m]);
    order.forEach((m, k) => {
      const v = d.gpuSeconds[m] / 60, y1 = y(base + v), y0 = y(base);
      const hgt = Math.max(1, y0 - y1 - (k < order.length - 1 ? 2 : 0));
      const rect = sv("rect", { class: "seg", x: cx - bw / 2, y: k < order.length - 1 ? y1 + 2 : y1, width: bw, height: hgt, rx: k === order.length - 1 ? 4 : 0, fill: modelColor(m), tabindex: 0 });
      const rows = () => [h("strong", {}, duration(d.gpuSeconds[m])), tipLine(modelSlot(m), m), h("div", {}, `${d.day} · ${d.runs} runs that day`)];
      rect.addEventListener("pointermove", (e) => showTip(e, rows()));
      rect.addEventListener("pointerleave", hideTip);
      rect.addEventListener("focus", (e) => showTip(e, rows()));
      rect.addEventListener("blur", hideTip);
      svg.append(rect);
      base += v;
    });
    if (i % every === 0) svg.append(sv("text", { x: cx, y: H - 6, "text-anchor": "middle" }, new Date(`${d.day}T12:00:00`).toLocaleDateString([], { month: "short", day: "numeric" })));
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
  sessionStorage.removeItem(ADMIN_KEY);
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
  return row.firewall.map((ip) => `make firewall-${verb} IP=${ip}`);
}
function copyButton(text) {
  return h("button", { class: "small secondary", type: "button", onclick: async (e) => {
    await navigator.clipboard.writeText(text).then(() => { e.target.textContent = "Copied"; }, () => { e.target.textContent = "Select and copy"; });
  } }, "Copy");
}

function drawAdmin(data) {
  $("#admin-body").hidden = false;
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
