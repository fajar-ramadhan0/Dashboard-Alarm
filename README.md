# Alarm Ops Console

Dashboard monitoring mesin alarm (online/offline) dan log keluar-masuk material, dengan tampilan drill-down interaktif dan dukungan auto-sync dari Google Sheets.

## Struktur Folder

```
alarm-ops-console/
├── index.html          ← buka file ini di browser untuk menjalankan dashboard
├── styles.css           ← semua styling (warna, layout, dark/light theme)
├── app.js                ← semua logic (render, filter, drilldown, fetch data)
└── data/
    ├── main_db.json       ← snapshot data mesin (dari Main DB sheet)
    └── log_material.json  ← snapshot data log material (dari Log Material sheet)
```

## Cara Menjalankan

Browser tidak mengizinkan `fetch()` membaca file lokal langsung dari `file://`, jadi project ini **harus dijalankan lewat local server**, bukan dibuka langsung dobel klik `index.html`.

### Opsi 1 — VSCode Live Server (paling mudah)
1. Buka folder project ini di VSCode
2. Install extension **Live Server** (oleh Ritwick Dey) dari Extensions Marketplace
3. Klik kanan `index.html` → **Open with Live Server**
4. Dashboard akan terbuka otomatis di browser

### Opsi 2 — Python (kalau sudah ada Python terinstall)
```bash
cd alarm-ops-console
python3 -m http.server 8000
```
Lalu buka `http://localhost:8000` di browser.

### Opsi 3 — Node.js
```bash
npx serve .
```

## Cara Mengaktifkan Auto-Sync dari Google Sheets

**Status: link sudah terisi di `app.js`** — dashboard versi ini sudah dikonfigurasi untuk fetch live dari Google Sheets kamu secara otomatis. Folder `data/` tetap dipertahankan sebagai **fallback offline**: kalau koneksi internet putus atau link Sheets bermasalah, dashboard otomatis jatuh balik ke snapshot lokal alih-alih kosong total.

Cara kerja saat dashboard dibuka:
1. Render dulu data dari `data/main_db.json` & `data/log_material.json` (instan, walau offline)
2. Coba fetch live dari link di `SHEET_CONFIG` (lihat bagian atas `app.js`)
3. Kalau berhasil → tampilan ter-update ke data live, label pojok kanan atas berubah jadi **"Live dari Sheet"**
4. Kalau gagal (no internet / link bermasalah) → tetap pakai snapshot, label tetap **"Data snapshot"**
5. Auto refresh ulang setiap 5 menit (bisa diubah di `autoRefreshMinutes`)

> ⚠️ **Catatan keamanan**: link CSV publish-to-web bisa diakses siapa pun yang memegang link tersebut (read-only, tanpa login). Jangan sebarkan link itu ke luar tim. Kolom sensitif (nomor WA FSE, nominal pembayaran/Allowance, koordinat GPS persis) **sengaja tidak diambil** oleh dashboard ini — jangan tambahkan kolom itu ke `mapMainDbRows()` di `app.js` tanpa pertimbangan ulang.

### Kalau perlu ganti link di kemudian hari (sheet baru / re-publish)
1. Buka spreadsheet → **File → Share → Publish to web**
2. Pilih tab spesifik (bukan "Entire Document") → format **CSV** → **Publish**
3. Copy link yang formatnya: `https://docs.google.com/.../pub?gid=XXXXX&single=true&output=csv`
4. Tempel ke `SHEET_CONFIG` di `app.js`, ganti nilai `csvUrl` yang sesuai

## Catatan Kolom yang Dibaca dari Main DB

Dashboard membaca kolom berikut dari sheet Main DB (nama kolom harus sama persis dengan header di spreadsheet):

| Kolom Spreadsheet | Dipakai untuk |
|---|---|
| `TID MESIN` | ID unik mesin |
| `MESIN_LOCATION` | Nama lokasi mesin |
| `TID_MODULE` | ID modul |
| `GSM_NO` | Nomor GSM |
| `GSM_OPERATOR` | Operator (Telkomsel/XL) |
| `Luar Kota/Dalam Kota` | Klasifikasi area |
| `NETWORK_STATE` | Status online (CONNECTED) / offline (OFFLINE) |
| `LAST_CONNECTED` | Waktu terakhir konek |
| `KELOLAAN_MESIN` | CITIUS / UG |
| `STATUS` | Status tiket |
| `KATEGORI ISSUE` | Kategori masalah |
| `PROVINCE`, `CITY` | Lokasi administratif |

Kalau nanti kamu menambah/mengganti nama kolom di spreadsheet, sesuaikan juga bagian `mapMainDbRows()` dan `mapLogMaterialRows()` di `app.js`.

## Kustomisasi Cepat

- **Warna tema**: edit variabel CSS di bagian atas `styles.css` (`:root` untuk dark mode, `[data-theme="light"]` untuk light mode)
- **Kolom tabel**: edit `<thead>` di `index.html` dan bagian render baris di fungsi `renderTable()` pada `app.js`
- **Kategori breakdown** (saat ini: Operator / Area / Kelolaan): edit objek `PIVOT_LABELS` di `app.js`
