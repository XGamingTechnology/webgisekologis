# Field survey v02 — sesuai "Rencana Skema Survei Lapangan" (Des 2026)

## Yang berubah

**Frontend**

- Form survei baru (6 bagian): kunjungan & effort, keputusan titik (Keep/Conditional/Replace + pengganti), kondisi habitat, deteksi per taksa (Burung, Reptil, Amfibi, Mamalia, Kelelawar opsional) dengan metode/status/effort/jumlah spesies, daftar perjumpaan spesies, wawancara/foto/catatan.
- Jenis kunjungan terpisah: Reconnaissance (H1), Survei utama (H2–H5), Ulang malam (H6). Tiap kunjungan = record sendiri, tidak saling menimpa.
- Peringatan effort: bila ada taksa "Tidak terdeteksi" tanpa observer/jam/cuaca/effort/metode, data tetap disimpan tetapi ditandai `effort_complete=false`.
- Rencana survei di `frontend/config.js` (`surveyPlan`): Tim A/B per hari, titik hitung kelelawar senja, titik ulang malam, effort standar.
- Filter baru: Tim, Hari survei (termasuk H6), Modul khusus (kelelawar / ulang malam). Chip rencana tampil di kartu titik dan form.
- Tombol "Download data server CSV (QA harian)" di Setelan (butuh token).
- Rencana titik dioptimasi (3 Des 2026): total jarak tempuh dua tim ±31 → ±24,5 km. Urutan kunjungan per hari ditampilkan sebagai chip (#1/4 …).
- Filter Tim + Hari (atau modul H6 / kelelawar) menampilkan daftar urutan dan tombol "Buka rute di Google Maps".
- Cache PWA naik ke `webgis-shell-v7-survey-v02` agar perangkat mengambil versi baru.

**Backend (API 0.4.0)**

- `GET /api/observations.csv` — export semua catatan lapangan (payload v02 diratakan), wajib header `X-Field-Token` bila token diset.
- `/api/progress` — hanya status "Survei selesai/sebagian", "Terverifikasi", "Diganti" yang dihitung sebagai dikunjungi (reconnaissance tidak dihitung).

**Database** — tidak ada perubahan skema. Semua isian v02 disimpan di kolom `field.site_observation.payload` (jsonb).

## Deploy ke VPS (host Caddy)

```bash
cd /opt/webgisekologis
git status            # pastikan tidak ada perubahan lokal yang belum di-commit
git log -1 --oneline  # harus cccb94e (Fix iPad responsive layout and stale PWA assets)
bash ops/backup.sh    # backup database dulu

git checkout -b feat/survey-v02
git am ~/survey-v02.patch

docker compose -f docker-compose.yml -f docker-compose.external.yml up -d --build api
curl -s http://127.0.0.1:8010/api/health
```

Frontend langsung aktif karena host Caddy menyajikan `/opt/webgisekologis/frontend`.
Di perangkat surveyor: buka ulang aplikasi (tarik refresh) agar service worker v7 aktif.

## Rollback

```bash
cd /opt/webgisekologis
git checkout main     # atau branch sebelumnya
docker compose -f docker-compose.yml -f docker-compose.external.yml up -d --build api
```

Data observasi yang sudah masuk tetap aman (skema tidak berubah).
