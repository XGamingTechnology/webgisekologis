import csv
import io
import json
import os
import secrets
from typing import Any
from uuid import UUID

from fastapi import FastAPI, Header, HTTPException
from fastapi.responses import Response
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, Field
from psycopg_pool import ConnectionPool

DATABASE_URL = os.environ["DATABASE_URL"]
CORS_ORIGINS = os.getenv("CORS_ORIGINS", "*")
FIELD_WRITE_TOKEN = os.getenv("FIELD_WRITE_TOKEN", "").strip()
ADMIN_TOKEN = os.getenv("ADMIN_TOKEN", "").strip()

pool = ConnectionPool(DATABASE_URL, min_size=1, max_size=8)

app = FastAPI(title="WebGIS Ekologis API", version="0.5.0")
app.add_middleware(
    CORSMiddleware,
    allow_origins=[x.strip() for x in CORS_ORIGINS.split(",")] if CORS_ORIGINS != "*" else ["*"],
    allow_credentials=CORS_ORIGINS != "*",
    allow_methods=["*"],
    allow_headers=["*"],
)

class ObservationIn(BaseModel):
    client_id: UUID | None = None
    site_id: str
    surveyor_name: str | None = None
    survey_status: str | None = None
    detection_status: str | None = None
    effort_minutes: float | None = Field(default=None, ge=0)
    notes: str | None = None
    latitude: float | None = None
    longitude: float | None = None
    accuracy_m: float | None = Field(default=None, ge=0)
    payload: dict[str, Any] = Field(default_factory=dict)

# Status yang dihitung sebagai "sudah disurvei" (reconnaissance tidak dihitung).
DONE_STATUS = {"Survei selesai", "Survei sebagian", "Terverifikasi", "Diganti"}
TAXA = ["Burung", "Reptil", "Amfibi", "Mamalia", "Kelelawar"]

def check_write_token(value: str | None) -> None:
    if FIELD_WRITE_TOKEN and (not value or not secrets.compare_digest(value, FIELD_WRITE_TOKEN)):
        raise HTTPException(401, "Field write token required")

def is_admin(value: str | None) -> bool:
    return bool(ADMIN_TOKEN and value and secrets.compare_digest(value, ADMIN_TOKEN))

def check_admin_token(value: str | None) -> None:
    if not ADMIN_TOKEN:
        raise HTTPException(503, "ADMIN_TOKEN belum diset di server")
    if not is_admin(value):
        raise HTTPException(401, "Admin token required")

@app.get("/api/health")
def health():
    with pool.connection() as conn, conn.cursor() as cur:
        cur.execute("SELECT PostGIS_Version()")
        postgis = cur.fetchone()[0]
        cur.execute("SELECT to_regclass('gis.final_sites')")
        final_sites = cur.fetchone()[0] is not None
    return {
        "ok": True,
        "postgis": postgis,
        "final_sites_loaded": final_sites,
        "write_protected": bool(FIELD_WRITE_TOKEN),
    }

@app.get("/api/sites")
def sites():
    sql = """
    SELECT jsonb_build_object(
      'type','Feature',
      'id', site_id::text,
      'geometry', ST_AsGeoJSON(ST_Transform(geometry,4326), 6)::jsonb,
      'properties', to_jsonb(t) - 'geometry'
    )
    FROM gis.final_sites t
    ORDER BY site_id
    """
    try:
        with pool.connection() as conn, conn.cursor() as cur:
            cur.execute(sql)
            features = [r[0] for r in cur.fetchall()]
    except Exception as exc:
        raise HTTPException(503, f"Final GIS layer belum diimport: {exc}") from exc
    return {"type": "FeatureCollection", "features": features}

@app.get("/api/site/{site_id}")
def site_detail(site_id: str):
    sql = """
    SELECT jsonb_build_object(
      'type','Feature',
      'geometry', ST_AsGeoJSON(ST_Transform(geometry,4326), 6)::jsonb,
      'properties', to_jsonb(t) - 'geometry'
    )
    FROM gis.final_sites t
    WHERE site_id = %s
    LIMIT 1
    """
    with pool.connection() as conn, conn.cursor() as cur:
        cur.execute(sql, (site_id,))
        row = cur.fetchone()
    if not row:
        raise HTTPException(404, "Site not found")
    return row[0]

@app.get("/api/progress")
def progress():
    sql = """
    SELECT
      fs.site_id,
      o.survey_status,
      o.detection_status,
      o.observed_at
    FROM gis.final_sites fs
    LEFT JOIN LATERAL (
      SELECT survey_status, detection_status, observed_at
      FROM field.site_observation
      WHERE site_id = fs.site_id
      ORDER BY observed_at DESC
      LIMIT 1
    ) o ON TRUE
    ORDER BY fs.site_id
    """
    try:
        with pool.connection() as conn, conn.cursor() as cur:
            cur.execute(sql)
            rows = cur.fetchall()
    except Exception as exc:
        raise HTTPException(503, f"Progress belum tersedia: {exc}") from exc

    latest = []
    status_counts: dict[str, int] = {}
    visited = 0
    for site_id, survey_status, detection_status, observed_at in rows:
        status = survey_status or "Belum dikunjungi"
        if status in DONE_STATUS:
            visited += 1
        status_counts[status] = status_counts.get(status, 0) + 1
        latest.append({
            "site_id": site_id,
            "survey_status": status,
            "detection_status": detection_status,
            "observed_at": observed_at,
        })

    return {
        "total": len(rows),
        "visited": visited,
        "remaining": max(len(rows) - visited, 0),
        "status_counts": status_counts,
        "latest": latest,
    }

@app.post("/api/observations")
def create_observation(
    body: ObservationIn,
    x_field_token: str | None = Header(default=None),
):
    check_write_token(x_field_token)

    sql = """
      INSERT INTO field.site_observation
      (
        client_id, site_id, surveyor_name, survey_status, detection_status,
        effort_minutes, notes, latitude, longitude, accuracy_m, location, payload
      )
      VALUES (
        %s,%s,%s,%s,%s,%s,%s,%s,%s,%s,
        CASE
          WHEN %s IS NOT NULL AND %s IS NOT NULL
          THEN ST_SetSRID(ST_MakePoint(%s,%s),4326)
          ELSE NULL
        END,
        %s::jsonb
      )
      ON CONFLICT (client_id) DO UPDATE SET
        surveyor_name = EXCLUDED.surveyor_name,
        survey_status = EXCLUDED.survey_status,
        detection_status = EXCLUDED.detection_status,
        effort_minutes = EXCLUDED.effort_minutes,
        notes = EXCLUDED.notes,
        latitude = EXCLUDED.latitude,
        longitude = EXCLUDED.longitude,
        accuracy_m = EXCLUDED.accuracy_m,
        location = EXCLUDED.location,
        payload = EXCLUDED.payload,
        observed_at = now()
      WHERE COALESCE(field.site_observation.payload->>'admin_edited', 'false') <> 'true'
      RETURNING id, observed_at
    """
    cid = str(body.client_id) if body.client_id else None
    payload = json.dumps(body.payload)

    with pool.connection() as conn, conn.cursor() as cur:
        cur.execute("SELECT 1 FROM gis.final_sites WHERE site_id = %s LIMIT 1", (body.site_id,))
        if not cur.fetchone():
            raise HTTPException(404, "Unknown final survey site")

        cur.execute(sql, (
            cid,
            body.site_id,
            body.surveyor_name,
            body.survey_status,
            body.detection_status,
            body.effort_minutes,
            body.notes,
            body.latitude,
            body.longitude,
            body.accuracy_m,
            body.longitude,
            body.latitude,
            body.longitude,
            body.latitude,
            payload,
        ))
        row = cur.fetchone()
        if not row and cid:
            # Catatan ini sudah dikoreksi admin: versi perangkat tidak menimpa,
            # tetapi tetap disimpan di riwayat agar tidak ada data yang hilang.
            cur.execute("SELECT id FROM field.site_observation WHERE client_id = %s", (cid,))
            existing = cur.fetchone()
            if existing:
                cur.execute(
                    """INSERT INTO field.observation_revision (observation_id, editor, reason, source, after)
                       VALUES (%s, %s, %s, 'field_resync_ignored', %s::jsonb)""",
                    (existing[0], body.surveyor_name, "Sinkron ulang dari perangkat setelah dikoreksi admin",
                     json.dumps(body.model_dump(mode="json"))),
                )
                conn.commit()
                return {"id": str(existing[0]), "client_id": cid, "status": "kept_admin_edit"}
        conn.commit()

    if not row:
        raise HTTPException(500, "Failed to save observation")
    return {"id": str(row[0]), "observed_at": row[1], "client_id": cid}


@app.get("/api/observations.csv")
def export_observations(
    x_field_token: str | None = Header(default=None),
):
    """Export semua catatan lapangan (form v02 diratakan) sebagai CSV untuk QA/QC harian."""
    if not is_admin(x_field_token):
        check_write_token(x_field_token)
    sql = """
      SELECT id, client_id, site_id, surveyor_name, survey_status, detection_status,
             effort_minutes, notes, latitude, longitude, accuracy_m, observed_at, payload
      FROM field.site_observation
      ORDER BY site_id, observed_at
    """
    with pool.connection() as conn, conn.cursor() as cur:
        cur.execute(sql)
        rows = cur.fetchall()

    head = [
        "id", "client_id", "site_id", "kunjungan", "survey_status", "tanggal", "tim", "observer", "cuaca",
        "mulai", "selesai", "akses", "izin", "safety", "keputusan", "pengganti", "alasan_ganti",
        "tutupan", "kanopi", "gangguan", "kesesuaian_hsi",
    ]
    for t in TAXA:
        head += [f"{t}_metode", f"{t}_status", f"{t}_effort", f"{t}_jml_spesies"]
    head += [
        "detection_status", "effort_total", "effort_lengkap", "effort_kurang", "spesies",
        "wawancara", "foto", "surveyor", "catatan", "latitude", "longitude", "akurasi_m", "observed_at", "form_version",
        "qa_status", "qa_catatan", "qa_oleh", "dikoreksi_admin",
    ]

    buf = io.StringIO()
    w = csv.writer(buf)
    w.writerow(head)
    for (oid, cid, site_id, surveyor, status, det, effort, notes, lat, lon, acc, observed_at, payload) in rows:
        p = payload or {}
        v = p.get("visit") or {}
        d = p.get("decision") or {}
        h = p.get("habitat") or {}
        tx = p.get("taxa") or {}
        row = [
            oid, cid, site_id, v.get("type"), status, v.get("date"), v.get("team"), v.get("observers"), v.get("weather"),
            v.get("start"), v.get("end"), d.get("access"), d.get("permit"), d.get("safety"), d.get("decision"),
            d.get("replacement_site_id"), d.get("replace_reason"),
            h.get("landcover"), h.get("canopy"), h.get("disturbance"), h.get("hsi_fit"),
        ]
        for t in TAXA:
            x = tx.get(t) or {}
            row += [x.get("method"), x.get("status"), x.get("effort"), x.get("species_count")]
        species = "; ".join(
            f"{s.get('taxon')}: {s.get('local_name') or s.get('scientific_name')} ({s.get('count') or '?'})"
            for s in (p.get("species") or [])
        )
        row += [
            det, effort, {True: "Ya", False: "Tidak"}.get(p.get("effort_complete"), ""),
            ", ".join(p.get("effort_missing") or []), species,
            p.get("interview_codes"), p.get("photo_numbers"), surveyor, notes, lat, lon, acc, observed_at,
            p.get("form_version") or "v01",
            (p.get("qa") or {}).get("status"), (p.get("qa") or {}).get("note"), (p.get("qa") or {}).get("by"),
            "Ya" if p.get("admin_edited") else "",
        ]
        w.writerow(["" if x is None else x for x in row])

    return Response(
        content="\ufeff" + buf.getvalue(),
        media_type="text/csv; charset=utf-8",
        headers={"Content-Disposition": "attachment; filename=field_observations.csv"},
    )


# ---------------------------------------------------------------------------
# Admin / QA
# ---------------------------------------------------------------------------

OBS_COLUMNS = """
  o.id, o.client_id, o.site_id, o.surveyor_name, o.survey_status, o.detection_status,
  o.effort_minutes, o.notes, o.latitude, o.longitude, o.accuracy_m, o.observed_at, o.payload
"""

def obs_dict(r, revisions: int | None = None) -> dict[str, Any]:
    keys = ["id", "client_id", "site_id", "surveyor_name", "survey_status", "detection_status",
            "effort_minutes", "notes", "latitude", "longitude", "accuracy_m", "observed_at", "payload"]
    d = dict(zip(keys, r))
    d["id"] = str(d["id"])
    d["client_id"] = str(d["client_id"]) if d["client_id"] else None
    d["effort_minutes"] = float(d["effort_minutes"]) if d["effort_minutes"] is not None else None
    d["payload"] = d["payload"] or {}
    if revisions is not None:
        d["revisions"] = revisions
    return d

class QAIn(BaseModel):
    status: str | None = None   # OK | Perlu cek | Ditolak
    note: str | None = None

class AdminEditIn(BaseModel):
    editor: str = Field(min_length=1)
    reason: str = Field(min_length=3)
    surveyor_name: str | None = None
    survey_status: str | None = None
    detection_status: str | None = None
    effort_minutes: float | None = Field(default=None, ge=0)
    notes: str | None = None
    payload: dict[str, Any] | None = None   # payload lengkap pengganti; None = tidak diubah
    qa: QAIn | None = None

class AdminCreateIn(AdminEditIn):
    site_id: str

@app.get("/api/admin/observations")
def admin_list(x_admin_token: str | None = Header(default=None)):
    check_admin_token(x_admin_token)
    sql = f"""
      SELECT {OBS_COLUMNS},
             (SELECT count(*) FROM field.observation_revision r WHERE r.observation_id = o.id) AS revisions
      FROM field.site_observation o
      ORDER BY o.site_id, o.observed_at
    """
    with pool.connection() as conn, conn.cursor() as cur:
        cur.execute(sql)
        rows = cur.fetchall()
        cur.execute("SELECT site_id FROM gis.final_sites ORDER BY site_id")
        sites = [r[0] for r in cur.fetchall()]
    return {"sites": sites, "observations": [obs_dict(r[:13], r[13]) for r in rows]}

@app.get("/api/admin/observations/{obs_id}/revisions")
def admin_revisions(obs_id: UUID, x_admin_token: str | None = Header(default=None)):
    check_admin_token(x_admin_token)
    with pool.connection() as conn, conn.cursor() as cur:
        cur.execute(
            """SELECT id, edited_at, editor, reason, source, before, after
               FROM field.observation_revision WHERE observation_id = %s ORDER BY edited_at DESC""",
            (str(obs_id),),
        )
        rows = cur.fetchall()
    return [
        {"id": str(r[0]), "edited_at": r[1], "editor": r[2], "reason": r[3], "source": r[4], "before": r[5], "after": r[6]}
        for r in rows
    ]

def _apply_edit(cur, current: dict[str, Any], body: AdminEditIn) -> dict[str, Any]:
    from datetime import datetime, timezone
    now = datetime.now(timezone.utc).isoformat()
    new = dict(current)
    for k in ("surveyor_name", "survey_status", "detection_status", "effort_minutes", "notes"):
        if k in body.model_fields_set:
            new[k] = getattr(body, k)
    payload = dict(body.payload) if body.payload is not None else dict(current.get("payload") or {})
    if body.qa is not None:
        payload["qa"] = {"status": body.qa.status, "note": body.qa.note, "by": body.editor, "at": now}
    elif "qa" in (current.get("payload") or {}):
        payload["qa"] = current["payload"]["qa"]
    payload["admin_edited"] = True
    payload["admin_edited_at"] = now
    payload["admin_edited_by"] = body.editor
    new["payload"] = payload
    return new

@app.patch("/api/admin/observations/{obs_id}")
def admin_edit(obs_id: UUID, body: AdminEditIn, x_admin_token: str | None = Header(default=None)):
    check_admin_token(x_admin_token)
    with pool.connection() as conn, conn.cursor() as cur:
        cur.execute(f"SELECT {OBS_COLUMNS} FROM field.site_observation o WHERE o.id = %s FOR UPDATE", (str(obs_id),))
        r = cur.fetchone()
        if not r:
            raise HTTPException(404, "Catatan tidak ditemukan")
        before = obs_dict(r)
        after = _apply_edit(cur, before, body)
        cur.execute(
            """UPDATE field.site_observation
               SET surveyor_name = %s, survey_status = %s, detection_status = %s,
                   effort_minutes = %s, notes = %s, payload = %s::jsonb
               WHERE id = %s""",
            (after["surveyor_name"], after["survey_status"], after["detection_status"],
             after["effort_minutes"], after["notes"], json.dumps(after["payload"]), str(obs_id)),
        )
        cur.execute(
            """INSERT INTO field.observation_revision (observation_id, editor, reason, source, before, after)
               VALUES (%s, %s, %s, 'admin', %s::jsonb, %s::jsonb)""",
            (str(obs_id), body.editor, body.reason, json.dumps(before, default=str), json.dumps(after, default=str)),
        )
        conn.commit()
    return {"ok": True, "observation": after}

@app.post("/api/admin/observations")
def admin_create(body: AdminCreateIn, x_admin_token: str | None = Header(default=None)):
    """Input catatan dari form kertas (cadangan) oleh admin."""
    check_admin_token(x_admin_token)
    base = {"surveyor_name": None, "survey_status": None, "detection_status": None,
            "effort_minutes": None, "notes": None, "payload": {}}
    new = _apply_edit(None, base, body)
    new["payload"]["source"] = "admin_entry"
    with pool.connection() as conn, conn.cursor() as cur:
        cur.execute("SELECT 1 FROM gis.final_sites WHERE site_id = %s LIMIT 1", (body.site_id,))
        if not cur.fetchone():
            raise HTTPException(404, "Unknown final survey site")
        cur.execute(
            """INSERT INTO field.site_observation
               (client_id, site_id, surveyor_name, survey_status, detection_status, effort_minutes, notes, payload)
               VALUES (gen_random_uuid(), %s, %s, %s, %s, %s, %s, %s::jsonb)
               RETURNING id""",
            (body.site_id, new["surveyor_name"], new["survey_status"], new["detection_status"],
             new["effort_minutes"], new["notes"], json.dumps(new["payload"])),
        )
        oid = cur.fetchone()[0]
        cur.execute(
            """INSERT INTO field.observation_revision (observation_id, editor, reason, source, after)
               VALUES (%s, %s, %s, 'admin_entry', %s::jsonb)""",
            (oid, body.editor, body.reason, json.dumps(new, default=str)),
        )
        conn.commit()
    return {"ok": True, "id": str(oid)}
