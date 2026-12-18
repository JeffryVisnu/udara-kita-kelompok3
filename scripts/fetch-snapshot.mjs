// =============================================================
// fetch-snapshot.mjs — Utilitas pembuat data.js (snapshot cadangan)
// Jalankan dari root proyek:  node scripts/fetch-snapshot.mjs
// Butuh Node 18+ karena memakai fetch bawaan (tanpa npm install).
//
// Kenapa perlu snapshot? Dashboard selalu mencoba data live dulu,
// tapi kalau API down / internet mati saat presentasi, halaman tetap
// harus tampil dengan data NYATA. Snapshot ini adalah salinan data
// asli dari Open-Meteo pada waktu script dijalankan.
// =============================================================

import { writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

// Daftar kota sama persis dengan yang dipakai di app.js
const CITIES = [
  { name: 'Jakarta',    lat: -6.2088, lon: 106.8456 },
  { name: 'Bandung',    lat: -6.9175, lon: 107.6191 },
  { name: 'Surabaya',   lat: -7.2575, lon: 112.7521 },
  { name: 'Medan',      lat:  3.5952, lon:  98.6722 },
  { name: 'Semarang',   lat: -6.9667, lon: 110.4167 },
  { name: 'Makassar',   lat: -5.1477, lon: 119.4327 },
  { name: 'Yogyakarta', lat: -7.7956, lon: 110.3695 },
  { name: 'Denpasar',   lat: -8.6705, lon: 115.2126 },
];

const AQ_URL = 'https://air-quality-api.open-meteo.com/v1/air-quality';
const WX_URL = 'https://api.open-meteo.com/v1/forecast';
const AQ_VARS = 'pm2_5,pm10,us_aqi,nitrogen_dioxide,ozone,carbon_monoxide';
const WX_VARS = 'temperature_2m,relative_humidity_2m,wind_speed_10m';
// 7 hari ke belakang + 2 hari ramalan = 9 hari x 24 jam = 216 baris per kota
const COMMON = 'past_days=7&forecast_days=2&timezone=auto';

// Ubah nilai apa pun menjadi angka atau null.
// Kenapa: API kadang mengirim null untuk jam yang belum dihitung model;
// kita simpan sebagai null (bukan 0) supaya rata-rata tidak bias ke bawah.
function toNum(v) {
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

async function getJSON(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`HTTP ${res.status} untuk ${url}`);
  return res.json();
}

// Gabungkan data kualitas udara + cuaca berdasarkan string waktu yang sama.
// Kenapa pakai Map berdasarkan waktu, bukan indeks array: kedua API terpisah,
// jadi lebih aman mencocokkan per jam daripada berasumsi urutannya identik.
function mergeHourly(aq, wx) {
  const wxByTime = new Map();
  wx.hourly.time.forEach((t, i) => wxByTime.set(t, i));

  return aq.hourly.time.map((t, i) => {
    const j = wxByTime.get(t);
    const h = aq.hourly;
    const w = wx.hourly;
    return {
      time: t,
      pm2_5: toNum(h.pm2_5[i]),
      pm10: toNum(h.pm10[i]),
      us_aqi: toNum(h.us_aqi[i]),
      no2: toNum(h.nitrogen_dioxide[i]),
      o3: toNum(h.ozone[i]),
      co: toNum(h.carbon_monoxide[i]),
      temp: j === undefined ? null : toNum(w.temperature_2m[j]),
      humidity: j === undefined ? null : toNum(w.relative_humidity_2m[j]),
      wind: j === undefined ? null : toNum(w.wind_speed_10m[j]),
    };
  });
}

async function fetchCity(city) {
  const loc = `latitude=${city.lat}&longitude=${city.lon}`;
  const [aq, wx] = await Promise.all([
    getJSON(`${AQ_URL}?${loc}&hourly=${AQ_VARS}&${COMMON}`),
    getJSON(`${WX_URL}?${loc}&hourly=${WX_VARS}&${COMMON}`),
  ]);
  return { ...city, timezone: aq.timezone, rows: mergeHourly(aq, wx) };
}

// Minimal baris per kota agar snapshot dianggap layak. Normalnya 216 (9 hari × 24 jam);
// 100 memberi ruang kalau API sedikit berubah, tapi tetap menolak respons yang kosong/terpotong.
const MIN_ROWS = 100;

// Validasi SEBELUM data.js ditulis. Kalau ada yang tidak beres, lempar error →
// script keluar dengan kode 1 → GitHub Action gagal dan data.js lama TIDAK tertimpa.
function validateSnapshot(cities) {
  const errors = [];
  const names = cities.map((c) => c.name);
  CITIES.forEach((c) => {
    if (!names.includes(c.name)) errors.push(`kota ${c.name} tidak ada`);
  });
  cities.forEach((c) => {
    if (c.rows.length < MIN_ROWS) errors.push(`${c.name}: hanya ${c.rows.length} baris (minimal ${MIN_ROWS})`);
    // Baris ada tapi isinya null semua juga dianggap rusak
    const valid = c.rows.filter((r) => r.pm2_5 !== null && r.us_aqi !== null).length;
    if (valid < MIN_ROWS) errors.push(`${c.name}: hanya ${valid} baris berisi PM2.5 & AQI (minimal ${MIN_ROWS})`);
  });
  if (errors.length) throw new Error('Validasi snapshot gagal:\n  - ' + errors.join('\n  - '));
}

async function main() {
  console.log('Mengambil data Open-Meteo untuk 8 kota...');
  const cities = await Promise.all(CITIES.map(fetchCity));
  cities.forEach((c) => console.log(`  ${c.name.padEnd(11)} ${c.rows.length} baris (${c.timezone})`));

  validateSnapshot(cities);
  console.log('Validasi lolos: 8 kota, masing-masing ≥ ' + MIN_ROWS + ' baris berisi data.');

  const snapshot = { generatedAt: new Date().toISOString(), cities };

  // Satu baris per jam supaya data.js tetap bisa dibaca manusia
  // dan diff git-nya jelas saat snapshot diperbarui.
  const citiesText = cities.map((c) => {
    const rows = c.rows.map((r) => '      ' + JSON.stringify(r)).join(',\n');
    const head = JSON.stringify({ name: c.name, lat: c.lat, lon: c.lon, timezone: c.timezone }).slice(0, -1);
    return `    ${head},"rows":[\n${rows}\n    ]}`;
  }).join(',\n');

  const out =
    `// File ini DIBUAT OTOMATIS oleh scripts/fetch-snapshot.mjs — jangan diedit manual.\n` +
    `// Sumber: Open-Meteo Air Quality API & Weather Forecast API (CC BY 4.0).\n` +
    `// Data kualitas udara berasal dari model CAMS (Copernicus), bukan stasiun ukur.\n` +
    `const SNAPSHOT = {\n  "generatedAt": ${JSON.stringify(snapshot.generatedAt)},\n  "cities": [\n${citiesText}\n  ]\n};\n`;

  const here = path.dirname(fileURLToPath(import.meta.url));
  const target = path.join(here, '..', 'data.js');
  await writeFile(target, out, 'utf8');
  console.log(`Selesai: ${target}`);
}

main().catch((err) => {
  console.error('Gagal membuat snapshot:', err.message);
  process.exit(1);
});
