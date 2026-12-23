# Udara Kita — Dashboard Kualitas Udara Kota Besar Indonesia

> Dashboard interaktif yang memvisualisasikan PM2.5, PM10, dan indeks kualitas udara (US AQI) per jam di 8 kota besar Indonesia, dengan data dari Open-Meteo Air Quality API (model CAMS Copernicus) dan Open-Meteo Weather API.

🌐 Demo: https://udara-kita-kelompok3.vercel.app
📦 Repository: https://github.com/JeffryVisnu/udara-kita-kelompok3

## Isi Dashboard

- KPI (4 kartu): AQI saat ini, rata-rata PM2.5 7 hari dibanding batas WHO, kota paling bersih, kota paling berpolusi
- Chart 1: Line Chart: tren PM2.5 & PM10 per jam (7 hari terakhir + prakiraan 2 hari) dengan garis batas WHO 15 µg/m³
- Chart 2: Bar Chart horizontal: peringkat rata-rata US AQI 7 hari di 8 kota, berwarna sesuai kategori AQI
- Chart 3: Doughnut Chart: komposisi jam per kategori AQI di kota terpilih
- Chart 4: Scatter Plot: hubungan kecepatan angin dengan PM2.5, dilengkapi garis tren regresi linear dan korelasi Pearson
- Chart 5: Bar Chart: rata-rata PM2.5 per jam dalam sehari (00–23) untuk menemukan jam terbaik beraktivitas di luar ruangan
- Insight otomatis: setiap chart memiliki teks insight yang dihitung langsung dari data
- Fitur interaktif: tooltip berbahasa Indonesia, dropdown pilih kota, filter rentang waktu (24 jam / 3 hari / 7 hari), klik legend untuk menyembunyikan seri, tombol muat ulang data, kota terakhir tersimpan di browser
- Animasi: entrance Chart.js (line digambar progresif), count-up angka KPI, CSS fade-in bertahap, transisi chart saat ganti kota, skeleton loading

## Sumber Data

- Nama dataset: Open-Meteo Air Quality API (PM2.5, PM10, US AQI, NO₂, O₃, CO) dan Open-Meteo Weather Forecast API (suhu, kelembapan, kecepatan angin)
- URL sumber: https://open-meteo.com/en/docs/air-quality-api dan https://open-meteo.com/en/docs
- Model data kualitas udara: CAMS (Copernicus Atmosphere Monitoring Service). Data hasil model, bukan pengukuran stasiun.
- Lisensi: CC BY 4.0
- Jumlah data: 8 kota × 216 jam (7 hari historis + 2 hari prakiraan) = 1.728 baris per pengambilan

### Strategi Data (Live + Snapshot)

Dashboard mengambil data **live** dari API saat halaman dibuka. Jika gagal atau lebih dari 8 detik, dashboard otomatis memakai **snapshot** di `data.js`. Badge di header menunjukkan sumber yang sedang dipakai (hijau = Live, kuning = Snapshot).
Snapshot diperbarui otomatis setiap hari pukul 05.17 WIB oleh GitHub Action (`.github/workflows/update-snapshot.yml`), dengan validasi supaya data rusak tidak menimpa snapshot lama.

## Cara Jalankan di Lokal

# Jalur A (static):

Buka index.html langsung di browser (atau pakai Live Server di VS Code)

# Memperbarui snapshot secara manual (opsional, Node.js 18+):

node scripts/fetch-snapshot.mjs

## Struktur Folder

```
udara-kita-kelompok3/
├── index.html                  ← halaman utama
├── style.css                   ← tampilan (tema gelap, responsif)
├── app.js                      ← logika data, chart, interaktivitas, animasi
├── data.js                     ← snapshot data cadangan
├── scripts/fetch-snapshot.mjs  ← script pengambil snapshot
├── .github/workflows/          ← GitHub Action pembaruan snapshot harian
└── README.md
```

## Teknologi

- Chart.js v4 (visualisasi, via CDN)
- HTML + CSS + JavaScript (vanilla)
- Open-Meteo API (sumber data)
- GitHub Actions (pembaruan snapshot otomatis)
- Vercel (deployment)

## Anggota — Kelompok 3

- Jeffry Kurniawan Visnu (103012300186)
- Alexandra Yohana Junita Suhastuti (103012430049)
- Fransisca Anggraeni Hartakaadi (103012300366)
- Naufal Raja Pradiptya Pribadi (103012300235)
- Godwin Halley Wattimena (103012580020)

---

CAK4XBB3 Visualisasi Data · Fakultas Informatika · Telkom University
Pengembangan dibantu AI generatif (Claude / Claude Code); rincian penggunaan tercantum pada lembar deklarasi AI di laporan.
