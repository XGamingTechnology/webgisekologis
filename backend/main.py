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

pool = ConnectionPool(DATABASE_URL, min_size=1, max_size=8)

app = FastAPI(title="WebGIS Ekologis API", version="0.4.0")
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
        conn.commit()

    if not row:
        raise HTTPException(500, "Failed to save observation")
    return {"id": str(row[0]), "observed_at": row[1], "client_id": cid}


@app.get("/api/observations.csv")
def export_observations(
    x_field_token: str | None = Header(default=None),
):
    """Export semua catatan lapangan (form v02 diratakan) sebagai CSV untuk QA/QC harian."""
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
        ]
        w.writerow(["" if x is None else x for x in row])

    return Response(
        content="\ufeff" + buf.getvalue(),
        media_type="text/csv; charset=utf-8",
        headers={"Content-Disposition": "attachment; filename=field_observations.csv"},
    )
