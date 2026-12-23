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
  token = ""; sessionStorage.removeItem(KEY);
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

// ---- start ----
let statusTimer;
function start() {
  $("#signin").hidden = true; $("#app").hidden = false;
  loadStatus(); clearInterval(statusTimer); statusTimer = setInterval(loadStatus, 5000);
  show(tab);
}
if (token) start(); else signOut();
