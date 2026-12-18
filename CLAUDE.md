# Konteks Proyek
Proyek Akhir mata kuliah CAK4XBB3 Visualisasi Data, Telkom University. Kelompok 3.
Membuat dashboard visualisasi data interaktif satu halaman yang di-deploy ke Vercel.

## Aturan wajib dari dosen (JANGAN dilanggar)
- Teknologi: HTML + CSS + JavaScript murni (vanilla). Chart.js v4 dari CDN (cdn.jsdelivr.net). Tanpa framework, tanpa bundler, tanpa npm untuk website.
- Struktur file utama: index.html, style.css, app.js, README.md (boleh tambah data.js untuk snapshot data dan folder scripts/ untuk utilitas).
- Data harus NYATA, minimal 10 baris, dan nama + URL sumber data wajib tampil di halaman.
- Minimal 3 chart Chart.js, wajib ada tooltip, minimal 1 fitur interaktif (filter/dropdown, toggle legend) dan minimal 1 animasi (entrance, count-up, CSS fade-in).
- Harus bisa dibuka di HP dan laptop (responsif).

## Topik & data
Kualitas udara kota besar Indonesia memakai Open-Meteo (gratis, tanpa API key, lisensi CC BY 4.0):
- Air Quality API: https://air-quality-api.open-meteo.com/v1/air-quality (variabel hourly: pm2_5, pm10, us_aqi, nitrogen_dioxide, ozone, carbon_monoxide)
- Weather Forecast API: https://api.open-meteo.com/v1/forecast (variabel hourly: temperature_2m, relative_humidity_2m, wind_speed_10m)
- Pakai parameter past_days=7 dan forecast_days=2, timezone=auto. Cek dokumentasi resmi open-meteo.com/en/docs untuk memastikan nama parameter benar.
- Data air quality berasal dari model CAMS (Copernicus), bukan stasiun ukur; ini harus disebut di halaman.

Kota (nama, lat, lon): Jakarta (-6.2088, 106.8456), Bandung (-6.9175, 107.6191), Surabaya (-7.2575, 112.7521), Medan (3.5952, 98.6722), Semarang (-6.9667, 110.4167), Makassar (-5.1477, 119.4327), Yogyakarta (-7.7956, 110.3695), Denpasar (-8.6705, 115.2126).

Strategi data GABUNGAN: coba fetch live dari API saat halaman dibuka; kalau gagal/timeout (8 detik), pakai snapshot di data.js. Tampilkan badge status: "Data Live · diperbarui HH:MM" atau "Data Snapshot · tanggal".

Kategori US AQI (label Indonesia, warna):
0–50 Baik (hijau), 51–100 Sedang (kuning), 101–150 Tidak Sehat bagi Kelompok Sensitif (oranye), 151–200 Tidak Sehat (merah), 201–300 Sangat Tidak Sehat (ungu), >300 Berbahaya (merah marun).
Batas pedoman WHO PM2.5 rata-rata 24 jam: 15 µg/m³.

## Gaya
- Tema GELAP modern (background sekitar #0f1117, kartu sedikit lebih terang, aksen satu warna utama), font Inter dari Google Fonts.
- Semua teks UI dalam Bahasa Indonesia, format angka Indonesia (toLocaleString('id-ID')).
- Setiap chart wajib punya judul, subjudul pertanyaan yang dijawab, legend, label sumbu dengan satuan, dan teks insight singkat 1–2 kalimat di bawahnya yang dihitung otomatis dari data (bukan teks statis).
- Titik tertinggi/terendah atau outlier di chart diberi label (nama kota/jam + nilainya) memakai plugin Chart.js kecil buatan sendiri di app.js (tanpa library tambahan).

## Cara kerja
- Kerjakan per fase sesuai instruksi saya. Di akhir setiap fase: ringkas apa yang dibuat, beri checklist uji manual, lalu BERHENTI dan tunggu konfirmasi.
- Beri komentar kode dalam Bahasa Indonesia yang menjelaskan "kenapa", karena anggota kelompok harus bisa menjelaskan kode saat presentasi.
- Kode rapi, dibagi per fungsi (fetchData, olahData, buatChartX, updateDashboard, dst).
