(() => {
  if (!window.maplibregl) {
    console.warn("Field mode tidak diinisialisasi karena MapLibre belum tersedia.");
    return;
  }

  const PREFIX = "webgis-field:";
  const SETTINGS_KEY = PREFIX + "settings";
  const QUEUE_KEY = PREFIX + "queue";
  let deferredInstall = null;
  let currentSurveyFeature = null;

  const readJSON = (key, fallback) => {
    try { return JSON.parse(localStorage.getItem(key) || "null") ?? fallback; }
    catch { return fallback; }
  };
  const writeJSON = (key, value) => localStorage.setItem(key, JSON.stringify(value));
  const settings = () => readJSON(SETTINGS_KEY, { surveyor: "", token: "" });
  const queue = () => readJSON(QUEUE_KEY, []);
  const VISITS = ["recon", "utama", "ulang"];
  const TAXA = ["Burung", "Reptil", "Amfibi", "Mamalia", "Kelelawar"];
  const METHODS = {
    Burung: ["Point count", "Point count + VES"],
    Reptil: ["VES siang", "VES malam", "VES siang + malam"],
    Amfibi: ["VES malam", "VES + audio"],
    Mamalia: ["Tanda/jejak", "Pengamatan langsung", "Kamera trap"],
    Kelelawar: ["Hitung senja", "Bat detector", "Mist net"]
  };
  const TAXON_STATUS = ["Tidak disurvei", "Terdeteksi", "Tidak terdeteksi"];
  const DONE_STATUS = ["Survei selesai", "Survei sebagian", "Terverifikasi", "Diganti"];
  const PLAN = (window.WEBGIS_CONFIG || {}).surveyPlan || {};
  const noteKey = (id, visit = "utama") => PREFIX + "note:" + id + ":" + visit;
  const readNote = (id, visit = "utama") => {
    const n = readJSON(noteKey(id, visit), null);
    if (n) return n;
    // kompatibilitas catatan versi lama (tanpa jenis kunjungan)
    return visit === "utama" ? readJSON(PREFIX + "note:" + id, {}) : {};
  };
  const readAllNotes = (id) => VISITS.map(v => ({ visit: v, note: readNote(id, v) })).filter(x => x.note && x.note.status);
  const $ = (id) => document.getElementById(id);
  const val = (id) => ($(id)?.value ?? "").trim();
  const num = (id) => { const v = val(id); return v === "" ? null : Number(v); };
  const uuid = () => crypto.randomUUID ? crypto.randomUUID() : String(Date.now()) + "-" + Math.random().toString(16).slice(2);

  function updatePending() {
    const el = document.getElementById("statPending");
    if (el) el.textContent = queue().length;
  }

  function updateOnline() {
    const el = document.getElementById("onlineBadge");
    if (!el) return;
    el.textContent = navigator.onLine ? "ONLINE" : "OFFLINE";
    el.className = "status-pill " + (navigator.onLine ? "online" : "offline");
  }

  function localProgress() {
    const total = sites?.features?.length || 0;
    let visited = 0;
    for (const f of sites?.features || []) {
      const id = siteId(f.properties || {});
      if (readAllNotes(id).some(x => DONE_STATUS.includes(x.note.status))) visited++;
    }
    const v = document.getElementById("statVisited");
    const r = document.getElementById("statRemaining");
    const b = document.getElementById("progressBar");
    if (v) v.textContent = visited;
    if (r) r.textContent = Math.max(total - visited, 0);
    if (b) b.style.width = (total ? (visited / total) * 100 : 0) + "%";
  }

  async function refreshProgress() {
    if (navigator.onLine && C.dataMode !== "static") {
      try {
        const r = await fetch((C.apiBase || "/api") + "/progress");
        if (r.ok) {
          const x = await r.json();
          const visited = document.getElementById("statVisited");
          const remaining = document.getElementById("statRemaining");
          const bar = document.getElementById("progressBar");
          if (visited) visited.textContent = x.visited;
          if (remaining) remaining.textContent = x.remaining;
          if (bar) bar.style.width = (x.total ? (x.visited / x.total) * 100 : 0) + "%";
          return;
        }
      } catch (e) { console.info("progress fallback", e); }
    }
    localProgress();
  }

  async function sendRecord(rec) {
    const cfg = settings();
    const headers = { "Content-Type": "application/json" };
    if (cfg.token) headers["X-Field-Token"] = cfg.token;
    const r = await fetch((C.apiBase || "/api") + "/observations", {
      method: "POST",
      headers,
      body: JSON.stringify(rec)
    });
    if (!r.ok) throw new Error("API " + r.status);
    return r.json();
  }

  // ---------- Form builders ----------
  function optionHtml(list, selected) {
    return list.map(v => `<option${v === selected ? " selected" : ""}>${esc(v)}</option>`).join("");
  }

  function renderTaxaRows(id, saved) {
    const box = $("taxaRows");
    if (!box) return;
    const pl = typeof planFor === "function" ? planFor(id) : {};
    const defaults = PLAN.effortDefaults || {};
    const savedTaxa = saved.taxa || {};
    box.innerHTML = TAXA.map(t => {
      const s = savedTaxa[t] || {};
      const optional = t === "Kelelawar";
      const defStatus = s.status || "Tidak disurvei";
      const hint = optional ? (pl.bat ? `Modul senja · Tim ${pl.bat.team} H${pl.bat.day}` : "Opsional · bukan titik modul") : `Standar ${defaults[t] ?? "–"} menit`;
      return `
        <div class="taxa-row${optional ? " is-optional" : ""}" data-taxon="${t}">
          <div class="taxa-row-head"><span>${t}</span><small>${esc(hint)}</small></div>
          <div class="form-grid">
            <label class="field-label">Metode<select data-k="method"><option value="">–</option>${optionHtml(METHODS[t], s.method)}</select></label>
            <label class="field-label">Status<select data-k="status">${optionHtml(TAXON_STATUS, s.status || defStatus)}</select></label>
            <label class="field-label">Effort<input data-k="effort" type="number" min="0" step="1" inputmode="numeric" value="${s.effort ?? ""}" placeholder="${defaults[t] ?? ""}"></label>
            <label class="field-label">Jml spesies<input data-k="species_count" type="number" min="0" step="1" inputmode="numeric" value="${s.species_count ?? ""}"></label>
          </div>
        </div>`;
    }).join("");
  }

  function readTaxaRows() {
    const out = {};
    document.querySelectorAll("#taxaRows .taxa-row").forEach(row => {
      const g = (k) => row.querySelector(`[data-k="${k}"]`)?.value ?? "";
      const n = (k) => { const v = g(k); return v === "" ? null : Number(v); };
      out[row.dataset.taxon] = { method: g("method") || null, status: g("status") || "Tidak disurvei", effort: n("effort"), species_count: n("species_count") };
    });
    return out;
  }

  function speciesRowHtml(sp = {}, idx = 0) {
    return `
      <div class="species-row">
        <div class="species-row-head"><span>Perjumpaan ${idx + 1}</span><button class="icon-btn sp-remove" type="button" aria-label="Hapus">×</button></div>
        <div class="form-grid">
          <label class="field-label">Taksa<select data-k="taxon">${optionHtml(TAXA, sp.taxon || "Burung")}</select></label>
          <label class="field-label">Jumlah<input data-k="count" type="number" min="1" step="1" inputmode="numeric" value="${sp.count ?? ""}"></label>
          <label class="field-label">Nama lokal<input data-k="local_name" type="text" value="${esc(sp.local_name || "")}"></label>
          <label class="field-label">Nama ilmiah<input data-k="scientific_name" type="text" value="${esc(sp.scientific_name || "")}"></label>
          <label class="field-label">Tipe deteksi<select data-k="detection_type">${optionHtml(["Visual", "Suara", "Jejak/tanda", "Tangkap"], sp.detection_type || "Visual")}</select></label>
          <label class="field-label">Mikrohabitat / catatan<input data-k="note" type="text" value="${esc(sp.note || "")}"></label>
        </div>
      </div>`;
  }

  function renderSpecies(list) {
    const box = $("speciesList");
    if (!box) return;
    box.innerHTML = (list || []).map((sp, i) => speciesRowHtml(sp, i)).join("");
  }

  function readSpecies() {
    return [...document.querySelectorAll("#speciesList .species-row")].map(row => {
      const g = (k) => (row.querySelector(`[data-k="${k}"]`)?.value ?? "").trim();
      return { taxon: g("taxon"), local_name: g("local_name"), scientific_name: g("scientific_name"), count: g("count") === "" ? null : Number(g("count")), detection_type: g("detection_type"), note: g("note") };
    }).filter(x => x.local_name || x.scientific_name);
  }

  function toggleReplaceFields() {
    const box = $("replaceFields");
    if (box) box.hidden = val("surveyDecision") !== "Replace";
  }

  // ---------- Record ----------
  function summarize(taxa) {
    const st = Object.values(taxa).map(t => t.status);
    const detection = st.includes("Terdeteksi") ? "Detected" : st.includes("Tidak terdeteksi") ? "Non-detected" : "Not assessed";
    const effort = Object.values(taxa).filter(t => t.status !== "Tidak disurvei" && t.effort).reduce((a, t) => a + Number(t.effort), 0);
    return { detection, effort: effort || null };
  }

  function effortProblems(rec) {
    const p = rec.payload;
    const issues = [];
    const nonDet = Object.entries(p.taxa).filter(([, t]) => t.status === "Tidak terdeteksi");
    if (!nonDet.length) return issues;
    if (!p.visit.observers) issues.push("jumlah observer");
    if (!p.visit.start || !p.visit.end) issues.push("jam mulai/selesai");
    if (!p.visit.weather) issues.push("cuaca");
    nonDet.forEach(([k, t]) => { if (!t.effort || !t.method) issues.push(`effort/metode ${k}`); });
    return issues;
  }

  function buildRecord(feature) {
    const props = feature.properties || {};
    const id = siteId(props);
    const visit = val("surveyVisit") || "utama";
    const old = readNote(id, visit);
    const clientId = old.client_id || uuid();
    const coords = feature.geometry?.coordinates || [null, null];
    const taxa = readTaxaRows();
    const sum = summarize(taxa);
    const rec = {
      client_id: clientId,
      site_id: id,
      surveyor_name: val("surveySurveyor") || settings().surveyor || null,
      survey_status: val("surveyStatus") || null,
      detection_status: sum.detection,
      effort_minutes: sum.effort,
      notes: val("surveyNotes") || null,
      latitude: lastPosition?.coords?.latitude ?? Number(coords[1]),
      longitude: lastPosition?.coords?.longitude ?? Number(coords[0]),
      accuracy_m: lastPosition?.coords?.accuracy ?? null,
      payload: {
        form_version: "v02",
        source: "webgis-maplibre-pwa",
        local_saved_at: new Date().toISOString(),
        site_coordinate_used: !lastPosition,
        visit: { type: visit, date: val("surveyDate") || null, team: val("surveyTeam") || null, observers: num("surveyObservers"), weather: val("surveyWeather") || null, start: val("surveyStart") || null, end: val("surveyEnd") || null },
        decision: { access: val("surveyAccess") || null, permit: val("surveyPermit") || null, safety: val("surveySafety") || null, decision: val("surveyDecision") || null, replacement_site_id: val("surveyReplacement") || null, replace_reason: val("surveyReplaceReason") || null },
        habitat: { landcover: val("habLandcover") || null, canopy: val("habCanopy") || null, disturbance: val("habDisturbance") || null, hsi_fit: val("habHsiFit") || null },
        taxa,
        species: readSpecies(),
        interview_codes: val("surveyInterview") || null,
        photo_numbers: val("surveyPhotos") || null
      }
    };
    const issues = effortProblems(rec);
    rec.payload.effort_complete = issues.length === 0;
    rec.payload.effort_missing = issues;
    return rec;
  }

  function persistLocal(rec) {
    writeJSON(noteKey(rec.site_id, rec.payload.visit.type), {
      client_id: rec.client_id,
      status: rec.survey_status,
      detection: rec.detection_status,
      effort: rec.effort_minutes,
      surveyor: rec.surveyor_name,
      note: rec.notes,
      saved_at: rec.payload.local_saved_at,
      payload: rec.payload
    });
    localProgress();
  }

  function setSurveySaveState(text, tone = "") {
    const el = $("surveySaveStatus");
    if (!el) return;
    el.textContent = text;
    el.dataset.tone = tone;
  }

  function setWarning(issues) {
    const el = $("surveyWarning");
    if (!el) return;
    if (!issues.length) { el.hidden = true; el.textContent = ""; return; }
    el.hidden = false;
    el.textContent = "Effort belum lengkap (" + issues.join(", ") + "). Data tetap tersimpan, tetapi status \"Tidak terdeteksi\" belum sah sebagai FIELD_NON_DETECTED.";
    el.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }

  function closeSurveyWorkspace() {
    $("surveyWorkspace")?.classList.remove("is-open");
    $("surveyWorkspace")?.setAttribute("aria-hidden", "true");
    $("surveyBackdrop").hidden = true;
    currentSurveyFeature = null;
  }

  function fillForm(id, visit) {
    const saved = readNote(id, visit);
    const pl = saved.payload || {};
    const v = pl.visit || {};
    const d = pl.decision || {};
    const h = pl.habitat || {};
    const cfg = settings();
    const plan = typeof planFor === "function" ? planFor(id) : {};
    const set = (elId, value) => { const el = $(elId); if (el) el.value = value ?? ""; };

    set("surveyStatus", saved.status || "Belum dikunjungi");
    set("surveyDate", v.date || new Date().toISOString().slice(0, 10));
    set("surveyTeam", v.team || (visit === "ulang" ? PLAN.revisitTeam : plan.team) || "");
    set("surveyObservers", v.observers);
    set("surveyWeather", v.weather);
    set("surveyStart", v.start);
    set("surveyEnd", v.end);
    set("surveyAccess", d.access);
    set("surveyPermit", d.permit);
    set("surveySafety", d.safety);
    set("surveyDecision", d.decision);
    set("surveyReplacement", d.replacement_site_id);
    set("surveyReplaceReason", d.replace_reason);
    set("habLandcover", h.landcover);
    set("habCanopy", h.canopy);
    set("habDisturbance", h.disturbance);
    set("habHsiFit", h.hsi_fit);
    set("surveyInterview", pl.interview_codes);
    set("surveyPhotos", pl.photo_numbers);
    set("surveySurveyor", saved.surveyor || cfg.surveyor || "");
    set("surveyNotes", saved.note);
    renderTaxaRows(id, pl);
    renderSpecies(pl.species);
    toggleReplaceFields();
    setWarning(pl.effort_missing || []);
    setSurveySaveState(saved.saved_at ? "Tersimpan lokal sebelumnya" : "Belum disimpan");
  }

  window.openSurveyWorkspace = function(feature) {
    currentSurveyFeature = feature;
    const p = feature.properties || {};
    const id = siteId(p);
    const plan = typeof planFor === "function" ? planFor(id) : {};

    $("surveySiteId").textContent = id;
    $("surveySiteMeta").innerHTML = [
      "HSI " + hsi(p),
      "Access " + access(p),
      String(surveyFunction(p)),
      String(changeClass(p))
    ].map(x => `<span class="site-chip">${esc(x)}</span>`).join("") + (typeof planChips === "function" ? planChips(id) : "");

    const visitSel = $("surveyVisit");
    const recon = readNote(id, "recon").status;
    const main = readNote(id, "utama").status;
    const mainDone = DONE_STATUS.includes(main);
    if (visitSel) visitSel.value = !recon && !main ? "recon" : (!mainDone ? "utama" : (plan.revisit ? "ulang" : "utama"));
    fillForm(id, visitSel?.value || "utama");
    $("surveyCoordinateHint").textContent = lastPosition
      ? `GPS perangkat tersedia · akurasi ±${Math.round(lastPosition.coords.accuracy || 0)} m`
      : "GPS perangkat belum tersedia · koordinat site akan dipakai.";

    const drawer = $("surveyWorkspace");
    drawer.classList.add("is-open");
    drawer.setAttribute("aria-hidden", "false");
    $("surveyBackdrop").hidden = false;
  };

  async function saveCurrentSurvey() {
    if (!currentSurveyFeature) return;
    const rec = buildRecord(currentSurveyFeature);
    persistLocal(rec);
    setWarning(rec.payload.effort_missing);
    setSurveySaveState("Menyimpan…");

    try {
      if (!navigator.onLine) throw new Error("offline");
      await sendRecord(rec);
      const pending = queue().filter(x => x.client_id !== rec.client_id);
      writeJSON(QUEUE_KEY, pending);
      updatePending();
      setSurveySaveState("✓ Tersimpan di server + perangkat", "ok");
      await refreshProgress();
    } catch (e) {
      const pending = queue().filter(x => x.client_id !== rec.client_id);
      pending.push(rec);
      writeJSON(QUEUE_KEY, pending);
      updatePending();
      setSurveySaveState(String(e.message).includes("401") ? "⚠ Token salah/kosong · tersimpan lokal" : "⚠ Tersimpan lokal · menunggu sinkronisasi", "pending");
      console.info(e);
    }
  }

  async function syncQueue() {
    const statusEl = $("syncStatus");
    if (!navigator.onLine) {
      if (statusEl) statusEl.textContent = "Offline — data tetap aman di perangkat.";
      return;
    }
    const pending = queue();
    if (!pending.length) {
      if (statusEl) statusEl.textContent = "Tidak ada data pending.";
      await refreshProgress();
      return;
    }
    if (statusEl) statusEl.textContent = "Sinkronisasi " + pending.length + " record…";
    let ok = 0;
    const failed = [];
    for (const rec of pending) {
      try { await sendRecord(rec); ok++; }
      catch (e) { failed.push(rec); console.info("sync failed", e); }
    }
    writeJSON(QUEUE_KEY, failed);
    updatePending();
    if (statusEl) statusEl.textContent = "Sinkron: " + ok + " berhasil, " + failed.length + " masih pending.";
    await refreshProgress();
  }

  function exportNotes() {
    const head = ["Site_ID","Kunjungan","Status","Tanggal","Tim","Observer","Cuaca","Mulai","Selesai","Akses","Izin","Safety","Keputusan","Pengganti","Alasan","Tutupan","Kanopi","Gangguan","Kesesuaian_HSI"];
    TAXA.forEach(t => head.push(t + "_Metode", t + "_Status", t + "_Effort", t + "_JmlSpesies"));
    head.push("Detection","Effort_Total","Effort_Lengkap","Spesies","Wawancara","Foto","Surveyor","Catatan","Saved_at");
    const rows = [head];
    for (const f of sites?.features || []) {
      const id = siteId(f.properties || {});
      for (const { visit, note: n } of readAllNotes(id)) {
        const p = n.payload || {}; const v = p.visit || {}; const d = p.decision || {}; const h = p.habitat || {}; const tx = p.taxa || {};
        const r = [id, visit, n.status, v.date, v.team, v.observers, v.weather, v.start, v.end, d.access, d.permit, d.safety, d.decision, d.replacement_site_id, d.replace_reason, h.landcover, h.canopy, h.disturbance, h.hsi_fit];
        TAXA.forEach(t => { const x = tx[t] || {}; r.push(x.method, x.status, x.effort, x.species_count); });
        const sp = (p.species || []).map(s => `${s.taxon}: ${s.local_name || s.scientific_name} (${s.count ?? "?"})`).join("; ");
        r.push(n.detection, n.effort, p.effort_complete === false ? "Tidak" : "Ya", sp, p.interview_codes, p.photo_numbers, n.surveyor, n.note, n.saved_at);
        rows.push(r.map(x => x ?? ""));
      }
    }
    const csv = "﻿" + rows.map(r => r.map(v => `"${String(v).replaceAll('"','""')}"`).join(",")).join("\n");
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = "field_notes_v02_" + new Date().toISOString().slice(0, 10) + ".csv";
    a.click();
    URL.revokeObjectURL(a.href);
  }

  async function exportServer() {
    const status = $("syncStatus");
    const cfg = settings();
    try {
      const headers = cfg.token ? { "X-Field-Token": cfg.token } : {};
      const r = await fetch((C.apiBase || "/api") + "/observations.csv", { headers });
      if (r.status === 401) throw new Error("Token salah atau belum diisi di Setelan.");
      if (!r.ok) throw new Error("Server " + r.status);
      const blob = await r.blob();
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = "field_observations_server_" + new Date().toISOString().slice(0, 10) + ".csv";
      a.click();
      URL.revokeObjectURL(a.href);
      if (status) status.textContent = "Data server terunduh.";
    } catch (e) {
      if (status) status.textContent = "Gagal unduh data server: " + e.message;
    }
  }

  function clearLocalNotes() {
    if (!confirm("Hapus catatan lokal yang sudah tersimpan di perangkat? Data server dan antrean sinkronisasi tidak dihapus.")) return;
    Object.keys(localStorage).filter(k => k.startsWith(PREFIX + "note:")).forEach(k => localStorage.removeItem(k));
    localProgress();
    const status = document.getElementById("syncStatus");
    if (status) status.textContent = "Catatan lokal dihapus. Data server tidak berubah.";
  }

  function initFieldMode() {
    updateOnline();
    updatePending();
    localProgress();
    refreshProgress();

    const cfg = settings();
    const surveyor = document.getElementById("defaultSurveyor");
    const token = document.getElementById("fieldToken");
    if (surveyor) surveyor.value = cfg.surveyor || "";
    if (token) token.value = cfg.token || "";

    document.getElementById("saveDeviceSettings")?.addEventListener("click", () => {
      writeJSON(SETTINGS_KEY, {
        surveyor: surveyor?.value.trim() || "",
        token: token?.value.trim() || ""
      });
      const status = document.getElementById("syncStatus");
      if (status) status.textContent = "Pengaturan perangkat tersimpan.";
    });

    document.getElementById("syncBtn")?.addEventListener("click", syncQueue);
    document.getElementById("exportNotes")?.addEventListener("click", exportNotes);
    $("exportServer")?.addEventListener("click", exportServer);
    document.getElementById("clearNotes")?.addEventListener("click", clearLocalNotes);
    document.getElementById("closeSurveyBtn")?.addEventListener("click", closeSurveyWorkspace);
    document.getElementById("surveyBackdrop")?.addEventListener("click", closeSurveyWorkspace);
    $("surveyDecision")?.addEventListener("change", toggleReplaceFields);
    $("surveyVisit")?.addEventListener("change", () => {
      if (currentSurveyFeature) fillForm(siteId(currentSurveyFeature.properties || {}), val("surveyVisit"));
    });
    $("addSpecies")?.addEventListener("click", () => {
      const box = $("speciesList");
      if (!box) return;
      box.insertAdjacentHTML("beforeend", speciesRowHtml({}, box.children.length));
    });
    $("speciesList")?.addEventListener("click", e => {
      if (!e.target.closest(".sp-remove")) return;
      e.target.closest(".species-row")?.remove();
      document.querySelectorAll("#speciesList .species-row-head span").forEach((el, i) => el.textContent = "Perjumpaan " + (i + 1));
    });
    document.getElementById("surveyForm")?.addEventListener("submit", async e => {
      e.preventDefault();
      await saveCurrentSurvey();
    });

    window.addEventListener("online", () => { updateOnline(); syncQueue(); });
    window.addEventListener("offline", updateOnline);

    window.addEventListener("beforeinstallprompt", (e) => {
      e.preventDefault();
      deferredInstall = e;
      const install = document.getElementById("installBtn");
      if (install) install.hidden = false;
    });

    document.getElementById("installBtn")?.addEventListener("click", async () => {
      if (!deferredInstall) return;
      deferredInstall.prompt();
      await deferredInstall.userChoice;
      deferredInstall = null;
      document.getElementById("installBtn").hidden = true;
    });

    if ("serviceWorker" in navigator) {
      navigator.serviceWorker.register("/sw.js").catch(console.info);
    }
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", initFieldMode);
  } else {
    initFieldMode();
  }
})();
