# Admin QA — cek & koreksi hasil survei

Halaman: `https://<domain>/admin.html` (login dengan `ADMIN_TOKEN`, terpisah dari token surveyor).

## Fitur
- **Ringkasan**: survei utama selesai (total & per tim), reconnaissance, ulang malam H6, kelelawar senja, effort belum lengkap, belum di-QA, perlu cek/ditolak, Replace.
- **Matriks kelengkapan 30 titik** urut rencana tim–hari–rute: Recon H1, Survei utama, Ulang H6 (hanya titik non-detection), Kelelawar (titik modul), status QA. Hijau = selesai & effort lengkap, kuning = sebagian / effort kurang, merah = tidak bisa / Replace / QA ditolak. Klik sel untuk membuka catatan; sel kosong membuka input baru.
- **Tabel catatan** dengan filter tim, kunjungan, status QA, masalah (effort kurang / Replace / pernah dikoreksi), dan pencarian.
- **Periksa / koreksi**: semua isian form v02 bisa diubah + status QA (OK / Perlu cek / Ditolak) dan catatan QA. **Alasan perubahan wajib.** Deteksi, total effort, dan kelengkapan effort dihitung ulang dengan aturan yang sama seperti form lapangan.
- **Input form kertas**: tombol "+ Input form kertas" atau klik sel kosong di matriks.
- **Download CSV** semua catatan (termasuk kolom QA dan penanda koreksi).

## Audit trail
- Setiap koreksi / input admin disimpan di `field.observation_revision` (versi sebelum, sesudah, editor, alasan, waktu). Riwayat tampil di editor sebagai daftar perubahan per kolom.
- Catatan yang sudah dikoreksi admin **tidak tertimpa** bila perangkat surveyor menyinkronkan ulang versi lamanya. Versi perangkat itu tetap disimpan di riwayat (`field_resync_ignored`) dan perangkat menerima status `kept_admin_edit` sehingga antreannya bersih.
- Tidak ada hapus permanen. Catatan yang salah ditandai QA **Ditolak** beserta alasannya.

## Deploy
1. Tambah `ADMIN_TOKEN=<string acak panjang>` ke `.env` (contoh: `openssl rand -hex 24`).
2. Jalankan migrasi dan rebuild API:
   ```bash
   cd /opt/webgisekologis
   bash ops/backup.sh
   docker compose -f docker-compose.yml -f docker-compose.external.yml exec -T db \
     sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -f /docker-entrypoint-initdb.d/003_admin_review.sql'
   docker compose -f docker-compose.yml -f docker-compose.external.yml up -d --build api
   curl -s http://127.0.0.1:8010/api/health
   ```
   (`ops/deploy-external-caddy.sh` juga sudah menjalankan migrasi 003.)
3. Buka `https://<domain>/admin.html`, isi nama editor dan ADMIN_TOKEN.
