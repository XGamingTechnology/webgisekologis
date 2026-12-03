(() => {
  const CFG = window.WEBGIS_CONFIG || {};
  const API = CFG.apiBase || "/api";
  const PLAN = CFG.surveyPlan || {};
  const TAXA = ["Burung", "Reptil", "Amfibi", "Mamalia", "Kelelawar"];
  const METHODS = {
    Burung: ["Point count", "Point count + VES"],
    Reptil: ["VES siang", "VES malam", "VES siang + malam"],
    Amfibi: ["VES malam", "VES + audio"],
    Mamalia: ["Tanda/jejak", "Pengamatan langsung", "Kamera trap"],
    Kelelawar: ["Hitung senja", "Bat detector", "Mist net"]
  };
  const TAXON_STATUS = ["Tidak disurvei", "Terdeteksi", "Tidak terdeteksi"];
  const DONE = ["Survei selesai", "Survei sebagian", "Terverifikasi", "Diganti"];
  const VISIT_LABEL = { recon: "Reconnaissance", utama: "Survei utama", ulang: "Ulang malam" };
  const SS_TOKEN = "webgis-admin:token";
  const LS_EDITOR = "webgis-admin:editor";

  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, m => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#039;" }[m]));
  const opt = (list, sel) => list.map(v => `<option${v === sel ? " selected" : ""}>${esc(v)}</option>`).join("");
  const clone = (o) => JSON.parse(JSON.stringify(o ?? {}));

  let token = sessionStorage.getItem(SS_TOKEN) || "";
  let editor = localStorage.getItem(LS_EDITOR) || "";
  let data = { sites: [], observations: [] };
  let siteMeta = {};
  let current = null;   // record being edited, or {isNew:true}

  // ---------- API ----------
  async function api(path, opts = {}) {
    const r = await fetch(API + path, {
      ...opts,
      headers: { "Content-Type": "application/json", "X-Admin-Token": token, ...(opts.headers || {}) }
    });
    if (r.status === 401) throw Object.assign(new Error("Token admin salah."), { code: 401 });
    if (r.status === 503) throw Object.assign(new Error("ADMIN_TOKEN belum diset di server (.env)."), { code: 503 });
    if (!r.ok) {
      let detail = "";
      try { detail = JSON.stringify((await r.json()).detail); } catch { /* ignore */ }
      throw new Error("Server " + r.status + (detail ? ": " + detail : ""));
    }
    return r.json();
  }

  // ---------- Record helpers ----------
  const P = (rec) => rec.payload || {};
  const visitOf = (rec) => (P(rec).visit || {}).type || "utama";
  const teamOf = (rec) => (P(rec).visit || {}).team || planFor(rec.site_id).team || "";
  const qaOf = (rec) => (P(rec).qa || {}).status || "";
  const effortOk = (rec) => P(rec).effort_complete !== false;

  function planFor(id) {
    const out = { team: "", day: "", order: 0, bat: null, revisit: false };
    for (const [team, days] of Object.entries(PLAN.teams || {})) {
      for (const [day, ids] of Object.entries(days)) {
        const k = ids.indexOf(id);
        if (k >= 0) Object.assign(out, { team, day, order: k + 1 });
      }
    }
    out.bat = (PLAN.batSites || {})[id] || null;
    out.revisit = (PLAN.revisitSites || []).includes(id);
    return out;
  }

  function cellClass(rec) {
    if (!rec) return "none";
    const d = P(rec).decision || {};
    if (rec.survey_status === "Tidak dapat diakses" || d.decision === "Replace" || qaOf(rec) === "Ditolak") return "bad";
    const done = visitOf(rec) === "recon" ? rec.survey_status === "Reconnaissance selesai" : DONE.includes(rec.survey_status);
    if (done && effortOk(rec) && rec.survey_status !== "Survei sebagian") return "ok";
    return "warn";
  }

  function latest(site, visit) {
    return data.observations
      .filter(o => o.site_id === site && visitOf(o) === visit)
      .sort((a, b) => String(b.observed_at).localeCompare(String(a.observed_at)))[0] || null;
  }

  function orderedSites() {
    const rows = [];
    const seen = new Set();
    for (const team of Object.keys(PLAN.teams || {})) {
      for (const day of Object.keys(PLAN.teams[team])) {
        PLAN.teams[team][day].forEach((id, i) => { rows.push({ id, team, day, order: i + 1 }); seen.add(id); });
      }
    }
    data.sites.filter(s => !seen.has(s)).forEach(id => rows.push({ id, team: "", day: "", order: 0 }));
    return rows;
  }

  // ---------- Render ----------
  function renderKpis() {
    const sites = data.sites;
    const mainDone = (id) => DONE.includes(latest(id, "utama")?.survey_status);
    const teamSites = (t) => Object.values((PLAN.teams || {})[t] || {}).flat();
    const kpi = (label, n, total, alert) => `
      <div class="kpi${alert ? " alert" : ""}"><strong>${n}${total != null ? `<small style="font-size:13px;color:#94a3b8"> / ${total}</small>` : ""}</strong><span>${esc(label)}</span>
      ${total ? `<div class="bar"><i style="width:${Math.round((n / total) * 100)}%"></i></div>` : ""}</div>`;
    const recs = data.observations;
    const batIds = Object.keys(PLAN.batSites || {});
    const batDone = batIds.filter(id => recs.some(o => o.site_id === id && ((P(o).taxa || {}).Kelelawar || {}).status && (P(o).taxa || {}).Kelelawar.status !== "Tidak disurvei")).length;
    const revisit = PLAN.revisitSites || [];
    $("kpis").innerHTML = [
      kpi("Survei utama selesai", sites.filter(mainDone).length, sites.length),
      kpi("Tim A", teamSites("A").filter(mainDone).length, teamSites("A").length),
      kpi("Tim B", teamSites("B").filter(mainDone).length, teamSites("B").length),
      kpi("Reconnaissance", sites.filter(id => latest(id, "recon")?.survey_status === "Reconnaissance selesai").length, sites.length),
      kpi("Ulang malam H6", revisit.filter(id => DONE.includes(latest(id, "ulang")?.survey_status)).length, revisit.length),
      kpi("Kelelawar senja", batDone, batIds.length),
      kpi("Effort belum lengkap", recs.filter(o => !effortOk(o)).length, null, recs.some(o => !effortOk(o))),
      kpi("Belum di-QA", recs.filter(o => !qaOf(o)).length, null, false),
      kpi("Perlu cek / ditolak", recs.filter(o => ["Perlu cek", "Ditolak"].includes(qaOf(o))).length, null, recs.some(o => ["Perlu cek", "Ditolak"].includes(qaOf(o)))),
      kpi("Keputusan Replace", recs.filter(o => (P(o).decision || {}).decision === "Replace").length, null, false)
    ].join("");
  }

  function cellHtml(rec, site, visit, applicable = true) {
    if (!applicable) return `<td class="cell na">–</td>`;
    const cls = cellClass(rec);
    const label = rec ? esc(rec.survey_status || "–") + (effortOk(rec) ? "" : " ⚠") : "Belum";
    return `<td class="cell c-${cls}" data-site="${esc(site)}" data-visit="${visit}" data-id="${rec ? rec.id : ""}">${label}</td>`;
  }

  function renderMatrix() {
    let prevKey = "";
    const rows = orderedSites().map(r => {
      const m = siteMeta[r.id] || {};
      const pl = planFor(r.id);
      const main = latest(r.id, "utama");
      const bat = pl.bat ? data.observations.filter(o => o.site_id === r.id).map(o => (P(o).taxa || {}).Kelelawar).find(t => t && t.status && t.status !== "Tidak disurvei") : null;
      const key = r.team + r.day;
      const sep = key !== prevKey ? " class=\"day-sep\"" : "";
      prevKey = key;
      const qa = main ? qaOf(main) : "";
      const qaCls = qa === "OK" ? "c-ok" : qa === "Ditolak" ? "c-bad" : qa === "Perlu cek" ? "c-warn" : "c-none";
      return `<tr${sep}>
        <td>${r.team ? `${esc(r.team)} · H${esc(r.day)} · #${r.order}` : "–"}</td>
        <td><strong>${esc(r.id)}</strong></td>
        <td>${esc(m.hsi || "")}</td>
        <td>${esc(m.fn || "")}</td>
        ${cellHtml(latest(r.id, "recon"), r.id, "recon")}
        ${cellHtml(main, r.id, "utama")}
        ${cellHtml(latest(r.id, "ulang"), r.id, "ulang", pl.revisit)}
        <td class="cell ${pl.bat ? (bat ? "c-ok" : "c-none") : "na"}">${pl.bat ? (bat ? esc(bat.status) : `${esc(pl.bat.team)} H${esc(pl.bat.day)}`) : "–"}</td>
        <td><span class="pill ${qaCls}">${esc(qa || "Belum")}</span></td>
        <td>${data.observations.filter(o => o.site_id === r.id).length}</td>
      </tr>`;
    }).join("");
    $("matrix").innerHTML = `<thead><tr><th>Rencana</th><th>Site</th><th>HSI</th><th>Fungsi</th><th>Recon H1</th><th>Survei utama</th><th>Ulang H6</th><th>Kelelawar</th><th>QA utama</th><th>Catatan</th></tr></thead><tbody>${rows}</tbody>`;
  }

  function taxaDots(rec) {
    const tx = P(rec).taxa || {};
    return `<span class="taxa-dots">${TAXA.map(t => {
      const s = (tx[t] || {}).status;
      const cls = s === "Terdeteksi" ? "c-ok" : s === "Tidak terdeteksi" ? "c-warn" : "c-none";
      return `<b class="${cls}" title="${esc(t)}: ${esc(s || "–")}">${t[0]}</b>`;
    }).join("")}</span>`;
  }

  function filtered() {
    const T = $("fTeam").value, V = $("fVisit").value, Q = $("fQa").value, I = $("fIssue").value;
    const S = $("fSearch").value.trim().toLowerCase();
    return data.observations.filter(o => {
      if (T && teamOf(o) !== T) return false;
      if (V && visitOf(o) !== V) return false;
      if (Q === "none" && qaOf(o)) return false;
      if (Q && Q !== "none" && qaOf(o) !== Q) return false;
      if (I === "effort" && effortOk(o)) return false;
      if (I === "replace" && (P(o).decision || {}).decision !== "Replace") return false;
      if (I === "edited" && !P(o).admin_edited) return false;
      if (S && !(`${o.site_id} ${o.surveyor_name || ""}`.toLowerCase().includes(S))) return false;
      return true;
    }).sort((a, b) => a.site_id.localeCompare(b.site_id) || String(a.observed_at).localeCompare(String(b.observed_at)));
  }

  function renderRecords() {
    const list = filtered();
    $("recCount").textContent = `${list.length} dari ${data.observations.length} catatan`;
    $("records").innerHTML = `<thead><tr><th>Site</th><th>Kunjungan</th><th>Tanggal</th><th>Tim</th><th>Surveyor</th><th>Status</th><th>Taksa</th><th>Effort</th><th>Keputusan</th><th>QA</th><th>Revisi</th><th>Disimpan</th><th></th></tr></thead><tbody>${
      list.map(o => {
        const v = P(o).visit || {};
        const qa = qaOf(o);
        const qaCls = qa === "OK" ? "c-ok" : qa === "Ditolak" ? "c-bad" : qa === "Perlu cek" ? "c-warn" : "c-none";
        return `<tr>
          <td><strong>${esc(o.site_id)}</strong></td>
          <td>${esc(VISIT_LABEL[visitOf(o)] || visitOf(o))}</td>
          <td>${esc(v.date || "")}</td>
          <td>${esc(teamOf(o))}</td>
          <td>${esc(o.surveyor_name || "")}</td>
          <td><span class="pill c-${cellClass(o)}">${esc(o.survey_status || "–")}</span></td>
          <td>${taxaDots(o)}</td>
          <td>${effortOk(o) ? "✓" : `<span class="pill c-warn" title="${esc((P(o).effort_missing || []).join(", "))}">⚠ kurang</span>`}</td>
          <td>${esc((P(o).decision || {}).decision || "")}</td>
          <td><span class="pill ${qaCls}">${esc(qa || "Belum")}</span></td>
          <td>${o.revisions || 0}${P(o).admin_edited ? " ✎" : ""}</td>
          <td>${esc(String(o.observed_at || "").slice(0, 16).replace("T", " "))}</td>
          <td><button class="btn btn-sm" data-edit="${esc(o.id)}" type="button">Periksa / edit</button></td>
        </tr>`;
      }).join("") || `<tr><td colspan="13" class="adm-muted">Belum ada catatan.</td></tr>`
    }</tbody>`;
  }

  function renderAll() {
    renderKpis();
    renderMatrix();
    renderRecords();
    $("lastLoad").textContent = "Dimuat " + new Date().toLocaleTimeString("id-ID", { hour: "2-digit", minute: "2-digit" });
  }

  // ---------- Load ----------
  async function load() {
    const [list, sites] = await Promise.all([
      api("/admin/observations"),
      fetch(API + "/sites").then(r => r.ok ? r.json() : { features: [] }).catch(() => ({ features: [] }))
    ]);
    data = list;
    siteMeta = {};
    for (const f of sites.features || []) {
      const p = f.properties || {};
      const id = p.site_id || p.Site_ID;
      siteMeta[id] = {
        hsi: p.habitatclass || p.HabitatClass || "",
        fn: p.survey_function || p.Survey_Function || "",
        access: p.access_priority || p.Access_Priority || "",
        change: p.integrated_change_class || p.Integrated_Change_Class || ""
      };
    }
    renderAll();
  }

  // ---------- Editor ----------
  function taxaRowsHtml(taxa) {
    return TAXA.map(t => {
      const s = taxa[t] || {};
      return `<tr data-taxon="${t}">
        <td><strong>${t}</strong></td>
        <td><select data-k="method"><option value="">–</option>${opt(METHODS[t], s.method)}</select></td>
        <td><select data-k="status">${opt(TAXON_STATUS, s.status || "Tidak disurvei")}</select></td>
        <td><input data-k="effort" type="number" min="0" value="${s.effort ?? ""}"></td>
        <td><input data-k="species_count" type="number" min="0" value="${s.species_count ?? ""}"></td>
      </tr>`;
    }).join("");
  }

  function speciesRowHtml(sp = {}) {
    return `<tr>
      <td><select data-k="taxon">${opt(TAXA, sp.taxon || "Burung")}</select></td>
      <td><input data-k="local_name" value="${esc(sp.local_name || "")}"></td>
      <td><input data-k="scientific_name" value="${esc(sp.scientific_name || "")}"></td>
      <td><input data-k="count" type="number" min="1" value="${sp.count ?? ""}" style="width:70px"></td>
      <td><select data-k="detection_type">${opt(["Visual", "Suara", "Jejak/tanda", "Tangkap"], sp.detection_type || "Visual")}</select></td>
      <td><input data-k="note" value="${esc(sp.note || "")}"></td>
      <td><button class="btn btn-sm" type="button" data-del-species>×</button></td>
    </tr>`;
  }

  const set = (id, v) => { const el = $(id); if (el) el.value = v ?? ""; };
  const get = (id) => ($(id)?.value ?? "").trim();
  const num = (id) => { const v = get(id); return v === "" ? null : Number(v); };

  function openEditor(rec, preset = {}) {
    current = rec || { isNew: true, payload: {} };
    const p = P(current);
    const v = p.visit || {}, d = p.decision || {}, h = p.habitat || {}, qa = p.qa || {};
    const site = rec ? rec.site_id : (preset.site || data.sites[0]);
    const m = siteMeta[site] || {};
    const pl = planFor(site);

    $("dMode").textContent = rec ? "Periksa & koreksi catatan" : "Input dari form kertas";
    $("dTitle").textContent = rec ? `${rec.site_id} · ${VISIT_LABEL[visitOf(rec)] || ""}` : "Catatan baru";
    $("dMeta").innerHTML = rec ? [
      m.hsi && "HSI " + m.hsi, m.fn, pl.team && `Tim ${pl.team} · H${pl.day} · #${pl.order}`,
      rec.surveyor_name && "Surveyor " + rec.surveyor_name,
      p.source === "admin_entry" ? "Input admin" : (p.form_version ? "Form " + p.form_version : "Form v01"),
      p.admin_edited ? `Dikoreksi ${p.admin_edited_by || ""}` : ""
    ].filter(Boolean).map(x => `<span>${esc(x)}</span>`).join("") : "";

    $("newSiteBox").hidden = !!rec;
    if (!rec) $("eSite").innerHTML = opt(data.sites, site);

    set("eQaStatus", qa.status); set("eQaNote", qa.note);
    set("eVisit", rec ? visitOf(rec) : (preset.visit || "utama"));
    set("eStatus", current.survey_status || "Survei selesai");
    set("eDate", v.date); set("eTeam", v.team || pl.team); set("eObservers", v.observers); set("eWeather", v.weather);
    set("eStart", v.start); set("eEnd", v.end);
    set("eAccess", d.access); set("ePermit", d.permit); set("eSafety", d.safety); set("eDecision", d.decision);
    set("eReplacement", d.replacement_site_id); set("eReplaceReason", d.replace_reason);
    set("eLandcover", h.landcover); set("eCanopy", h.canopy); set("eDisturbance", h.disturbance); set("eHsiFit", h.hsi_fit);
    $("eTaxa").innerHTML = taxaRowsHtml(p.taxa || {});
    $("eSpecies").innerHTML = (p.species || []).map(speciesRowHtml).join("");
    set("eInterview", p.interview_codes); set("ePhotos", p.photo_numbers);
    set("eSurveyor", current.surveyor_name); set("eNotes", current.notes);
    set("eReason", rec ? "" : "Input dari form kertas");
    $("eMsg").textContent = "";

    $("historyBox").hidden = !rec;
    $("eHistory").innerHTML = rec ? "<span class=\"adm-muted\">Memuat riwayat…</span>" : "";
    if (rec) loadHistory(rec.id);

    $("drawer").classList.add("is-open");
    $("drawer").setAttribute("aria-hidden", "false");
    $("drawerBackdrop").hidden = false;
  }

  function closeEditor() {
    $("drawer").classList.remove("is-open");
    $("drawer").setAttribute("aria-hidden", "true");
    $("drawerBackdrop").hidden = true;
    current = null;
  }

  function flatten(obj, prefix = "", out = {}) {
    for (const [k, v] of Object.entries(obj || {})) {
      const key = prefix ? prefix + "." + k : k;
      if (v && typeof v === "object" && !Array.isArray(v)) flatten(v, key, out);
      else out[key] = Array.isArray(v) ? JSON.stringify(v) : v;
    }
    return out;
  }
  const IGNORE = /^(payload\.)?(admin_edited|admin_edited_at|admin_edited_by|local_saved_at|qa\.at|qa\.by)$|^payload\.(admin_edited|admin_edited_at|admin_edited_by|local_saved_at|qa\.at|qa\.by)$/;

  async function loadHistory(id) {
    try {
      const revs = await api(`/admin/observations/${id}/revisions`);
      if (!revs.length) { $("eHistory").innerHTML = "<span class=\"adm-muted\">Belum pernah dikoreksi.</span>"; return; }
      $("eHistory").innerHTML = revs.map(r => {
        const when = String(r.edited_at).slice(0, 16).replace("T", " ");
        let changes = "";
        if (r.before && r.after) {
          const a = flatten(r.before), b = flatten(r.after);
          const keys = [...new Set([...Object.keys(a), ...Object.keys(b)])].filter(k => !IGNORE.test(k) && !["observed_at", "id", "client_id"].includes(k));
          const empty = (x) => x === undefined || x === null || x === "" || x === "[]" || x === "Tidak disurvei";
          const diff = keys.filter(k => JSON.stringify(a[k] ?? null) !== JSON.stringify(b[k] ?? null) && !(empty(a[k]) && empty(b[k])));
          changes = diff.length ? `<ul>${diff.slice(0, 25).map(k => `<li><code>${esc(k.replace(/^payload\./, ""))}</code>: ${esc(a[k] ?? "–")} → <strong>${esc(b[k] ?? "–")}</strong></li>`).join("")}</ul>` : "";
        }
        const label = r.source === "field_resync_ignored" ? "Sinkron ulang perangkat diabaikan (versi admin dipertahankan)"
          : r.source === "admin_entry" ? "Dibuat dari form kertas" : "Koreksi admin";
        return `<div class="rev ${esc(r.source)}"><strong>${esc(when)}</strong> · ${esc(r.editor || "–")} · ${esc(label)}<div>${esc(r.reason || "")}</div>${changes}</div>`;
      }).join("");
    } catch (e) {
      $("eHistory").textContent = "Gagal memuat riwayat: " + e.message;
    }
  }

  function collect() {
    const base = clone(P(current));
    const taxa = {};
    document.querySelectorAll("#eTaxa tr").forEach(tr => {
      const g = (k) => tr.querySelector(`[data-k="${k}"]`)?.value ?? "";
      const n = (k) => { const x = g(k); return x === "" ? null : Number(x); };
      taxa[tr.dataset.taxon] = { method: g("method") || null, status: g("status") || "Tidak disurvei", effort: n("effort"), species_count: n("species_count") };
    });
    const species = [...document.querySelectorAll("#eSpecies tr")].map(tr => {
      const g = (k) => (tr.querySelector(`[data-k="${k}"]`)?.value ?? "").trim();
      return { taxon: g("taxon"), local_name: g("local_name"), scientific_name: g("scientific_name"), count: g("count") === "" ? null : Number(g("count")), detection_type: g("detection_type"), note: g("note") };
    }).filter(x => x.local_name || x.scientific_name);

    const payload = Object.assign(base, {
      form_version: base.form_version || "v02",
      visit: { ...(base.visit || {}), type: get("eVisit"), date: get("eDate") || null, team: get("eTeam") || null, observers: num("eObservers"), weather: get("eWeather") || null, start: get("eStart") || null, end: get("eEnd") || null },
      decision: { access: get("eAccess") || null, permit: get("ePermit") || null, safety: get("eSafety") || null, decision: get("eDecision") || null, replacement_site_id: get("eReplacement") || null, replace_reason: get("eReplaceReason") || null },
      habitat: { landcover: get("eLandcover") || null, canopy: get("eCanopy") || null, disturbance: get("eDisturbance") || null, hsi_fit: get("eHsiFit") || null },
      taxa, species,
      interview_codes: get("eInterview") || null,
      photo_numbers: get("ePhotos") || null
    });
    delete payload.qa;   // QA dikirim terpisah agar tercatat siapa & kapan

    // Hitung ulang ringkasan dengan aturan yang sama seperti form lapangan
    const st = Object.values(taxa).map(t => t.status);
    const detection = st.includes("Terdeteksi") ? "Detected" : st.includes("Tidak terdeteksi") ? "Non-detected" : "Not assessed";
    const effort = Object.values(taxa).filter(t => t.status !== "Tidak disurvei" && t.effort).reduce((a, t) => a + Number(t.effort), 0) || null;
    const issues = [];
    const nonDet = Object.entries(taxa).filter(([, t]) => t.status === "Tidak terdeteksi");
    if (nonDet.length) {
      if (!payload.visit.observers) issues.push("jumlah observer");
      if (!payload.visit.start || !payload.visit.end) issues.push("jam mulai/selesai");
      if (!payload.visit.weather) issues.push("cuaca");
      nonDet.forEach(([k, t]) => { if (!t.effort || !t.method) issues.push(`effort/metode ${k}`); });
    }
    payload.effort_complete = issues.length === 0;
    payload.effort_missing = issues;

    const oldQa = P(current).qa || {};
    const qaChanged = (get("eQaStatus") || null) !== (oldQa.status || null) || (get("eQaNote") || null) !== (oldQa.note || null);
    const body = {
      editor, reason: get("eReason"),
      surveyor_name: get("eSurveyor") || null,
      survey_status: get("eStatus") || null,
      detection_status: detection,
      effort_minutes: effort,
      notes: get("eNotes") || null,
      payload
    };
    if (qaChanged || current.isNew) body.qa = { status: get("eQaStatus") || null, note: get("eQaNote") || null };
    return body;
  }

  async function save(e) {
    e.preventDefault();
    if (get("eReason").length < 3) { $("eMsg").textContent = "Alasan perubahan wajib diisi (min. 3 karakter)."; return; }
    const body = collect();
    $("eMsg").textContent = "Menyimpan…";
    try {
      if (current.isNew) {
        body.site_id = get("eSite");
        await api("/admin/observations", { method: "POST", body: JSON.stringify(body) });
      } else {
        await api(`/admin/observations/${current.id}`, { method: "PATCH", body: JSON.stringify(body) });
      }
      $("eMsg").textContent = "✓ Tersimpan";
      await load();
      closeEditor();
    } catch (err) {
      $("eMsg").textContent = "Gagal menyimpan: " + err.message;
    }
  }

  async function downloadCsv() {
    try {
      const r = await fetch(API + "/observations.csv", { headers: { "X-Field-Token": token } });
      if (!r.ok) throw new Error("Server " + r.status);
      const blob = await r.blob();
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = "hasil_survei_" + new Date().toISOString().slice(0, 10) + ".csv";
      a.click();
      URL.revokeObjectURL(a.href);
    } catch (err) {
      alert("Gagal download CSV: " + err.message);
    }
  }

  // ---------- Auth ----------
  function showLogin(msg) {
    $("login").hidden = false;
    $("app").hidden = true;
    $("loginEditor").value = editor;
    const el = $("loginError");
    el.hidden = !msg;
    el.textContent = msg || "";
  }

  async function start() {
    try {
      await load();
      $("login").hidden = true;
      $("app").hidden = false;
    } catch (e) {
      if (e.code === 401 || e.code === 503) { sessionStorage.removeItem(SS_TOKEN); token = ""; showLogin(e.message); }
      else showLogin("Gagal memuat data: " + e.message);
    }
  }

  // ---------- Wiring ----------
  $("loginForm").addEventListener("submit", e => {
    e.preventDefault();
    token = $("loginToken").value.trim();
    editor = $("loginEditor").value.trim();
    sessionStorage.setItem(SS_TOKEN, token);
    localStorage.setItem(LS_EDITOR, editor);
    start();
  });
  $("btnLogout").addEventListener("click", () => { sessionStorage.removeItem(SS_TOKEN); token = ""; showLogin(""); });
  $("btnRefresh").addEventListener("click", () => load().catch(e => alert(e.message)));
  $("btnCsv").addEventListener("click", downloadCsv);
  $("btnNew").addEventListener("click", () => openEditor(null));
  ["fTeam", "fVisit", "fQa", "fIssue"].forEach(id => $(id).addEventListener("change", renderRecords));
  $("fSearch").addEventListener("input", renderRecords);
  $("records").addEventListener("click", e => {
    const id = e.target.closest("[data-edit]")?.dataset.edit;
    const rec = data.observations.find(o => o.id === id);
    if (rec) openEditor(rec);
  });
  $("matrix").addEventListener("click", e => {
    const td = e.target.closest("td.cell[data-site]");
    if (!td) return;
    const rec = data.observations.find(o => o.id === td.dataset.id);
    openEditor(rec || null, { site: td.dataset.site, visit: td.dataset.visit });
  });
  $("dClose").addEventListener("click", closeEditor);
  $("drawerBackdrop").addEventListener("click", closeEditor);
  $("editForm").addEventListener("submit", save);
  $("eAddSpecies").addEventListener("click", () => $("eSpecies").insertAdjacentHTML("beforeend", speciesRowHtml()));
  $("eSpecies").addEventListener("click", e => { if (e.target.closest("[data-del-species]")) e.target.closest("tr").remove(); });
  $("eSite").addEventListener("change", () => set("eTeam", planFor(get("eSite")).team));

  if (!editor) showLogin("");
  else if (token) start();
  else showLogin("");
})();
