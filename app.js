// =============================================================
// Udara Kita — app.js
// Alur besar:
//   1. loadData()        : ambil data live (paralel, timeout 8 dtk) → kalau gagal pakai SNAPSHOT
//   2. olahData()        : hitung angka turunan untuk kota & rentang waktu terpilih
//   3. updateDashboard() : isi KPI (count-up) + perbarui 5 chart via chart.update()
//   4. Kontrol (dropdown kota, rentang waktu, muat ulang) memanggil updateDashboard() lagi
// =============================================================

// ---------- Konfigurasi ----------
// Koordinat pusat kota. Harus sama dengan scripts/fetch-snapshot.mjs
// supaya data live dan snapshot sebanding.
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

const API = {
  aq: 'https://air-quality-api.open-meteo.com/v1/air-quality',
  wx: 'https://api.open-meteo.com/v1/forecast',
  aqVars: 'pm2_5,pm10,us_aqi,nitrogen_dioxide,ozone,carbon_monoxide',
  wxVars: 'temperature_2m,relative_humidity_2m,wind_speed_10m',
  // 7 hari lalu + 2 hari prakiraan = 216 jam. timezone=auto → jam lokal kota (WIB/WITA).
  common: 'past_days=7&forecast_days=2&timezone=auto',
};

// Batas waktu fetch. Lebih dari ini, pengguna sudah terlalu lama menunggu,
// jadi lebih baik langsung tampilkan snapshot.
const FETCH_TIMEOUT_MS = 8000;

// Batas pedoman WHO untuk PM2.5 rata-rata 24 jam (WHO Air Quality Guidelines 2021).
const WHO_PM25 = 15;

// Pilihan rentang data historis (dalam jam). Prakiraan 2 hari selalu ikut di chart 1.
const RANGES = {
  24:  { label: '24 Jam', teks: '24 jam terakhir' },
  72:  { label: '3 Hari', teks: '3 hari terakhir' },
  168: { label: '7 Hari', teks: '7 hari terakhir' },
};

// Rentang tetap 7 hari (168 jam) untuk chart pola jam, apa pun filter yang dipilih.
const RANGE_7D = 168;

const STORAGE_KEY = 'udaraKita.kota';

// Pengguna yang mengaktifkan "kurangi gerakan" di sistem operasi tidak diberi animasi.
const REDUCED_MOTION = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
const ANIM = { duration: 1000, easing: 'easeOutQuart', countUpMs: 1200 };

// State global dashboard.
const state = {
  source: null,            // 'live' | 'snapshot'
  updatedAt: null,         // Date: kapan data diambil
  cities: [],              // [{ name, lat, lon, timezone, rows: [...] }]
  selectedCity: 'Bandung', // default; ditimpa nilai localStorage kalau ada
  rangeHours: 168,         // 24 | 72 | 168
};

// ---------- Utilitas ----------

// Ubah nilai menjadi angka valid atau null.
// Kenapa null dan bukan 0: nilai kosong dari API berarti "tidak ada data",
// bukan "udara bersih". Kalau diisi 0, rata-rata jadi terlihat lebih baik dari aslinya.
// Chart.js juga otomatis memutus garis pada null, jadi celah data terlihat jujur.
function toNum(v) {
  const n = typeof v === 'string' ? Number(v) : v;
  return typeof n === 'number' && Number.isFinite(n) ? n : null;
}

// fetch JSON dengan dukungan pembatalan (AbortSignal).
async function getJSON(url, signal) {
  const res = await fetch(url, { signal });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

// Format jam:menit gaya Indonesia, mis. "14.05".
function formatJam(date) {
  return date.toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' });
}

// Format tanggal gaya Indonesia, mis. "18 Des 2026".
function formatTanggal(date) {
  return date.toLocaleDateString('id-ID', { day: 'numeric', month: 'short', year: 'numeric' });
}

// localStorage bisa melempar error (mode privat Safari, storage diblokir, kuota penuh).
// Karena menyimpan kota hanya "nice to have", error cukup diabaikan agar dashboard tetap jalan.
function simpanKota(name) {
  try { localStorage.setItem(STORAGE_KEY, name); } catch (e) { /* abaikan */ }
}
function bacaKota() {
  try { return localStorage.getItem(STORAGE_KEY); } catch (e) { return null; }
}

// ---------- Normalisasi ----------

// Satu format baris untuk seluruh aplikasi, apa pun sumbernya (live/snapshot).
// Dengan begitu fungsi chart tidak perlu tahu data datang dari mana.
function normalizeRow(r) {
  return {
    time: String(r.time),
    pm2_5: toNum(r.pm2_5),
    pm10: toNum(r.pm10),
    us_aqi: toNum(r.us_aqi),
    no2: toNum(r.no2),
    o3: toNum(r.o3),
    co: toNum(r.co),
    temp: toNum(r.temp),
    humidity: toNum(r.humidity),
    wind: toNum(r.wind),
  };
}

// Gabungkan respons API kualitas udara + cuaca menjadi baris per jam.
// Dicocokkan lewat string waktu (bukan indeks) karena dua API terpisah
// tidak dijamin selalu mengembalikan rentang jam yang identik.
function mergeHourly(aq, wx) {
  const wxIndex = new Map(wx.hourly.time.map((t, i) => [t, i]));
  const h = aq.hourly;
  const w = wx.hourly;

  return h.time.map((t, i) => {
    const j = wxIndex.get(t); // undefined kalau jam ini tidak ada di data cuaca
    return normalizeRow({
      time: t,
      pm2_5: h.pm2_5[i],
      pm10: h.pm10[i],
      us_aqi: h.us_aqi[i],
      no2: h.nitrogen_dioxide[i],
      o3: h.ozone[i],
      co: h.carbon_monoxide[i],
      temp: j === undefined ? null : w.temperature_2m[j],
      humidity: j === undefined ? null : w.relative_humidity_2m[j],
      wind: j === undefined ? null : w.wind_speed_10m[j],
    });
  });
}

// ---------- Pengambilan data ----------

// Ambil data satu kota (2 request paralel: kualitas udara + cuaca).
async function fetchCity(city, signal) {
  const loc = `latitude=${city.lat}&longitude=${city.lon}`;
  const [aq, wx] = await Promise.all([
    getJSON(`${API.aq}?${loc}&hourly=${API.aqVars}&${API.common}`, signal),
    getJSON(`${API.wx}?${loc}&hourly=${API.wxVars}&${API.common}`, signal),
  ]);
  return { ...city, timezone: aq.timezone, rows: mergeHourly(aq, wx) };
}

// Ambil data live semua kota secara paralel dengan batas waktu 8 detik.
// Kenapa all-or-nothing (satu kota gagal = semua pakai snapshot):
// supaya perbandingan antar kota selalu dari waktu pengambilan yang sama,
// dan badge status tidak menyesatkan (tidak ada campuran live + snapshot).
async function fetchLive() {
  const controller = new AbortController();
  // AbortController membatalkan SEMUA request sekaligus saat waktu habis,
  // jadi tidak ada request "yatim" yang terus berjalan di latar belakang.
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  try {
    return await Promise.all(CITIES.map((c) => fetchCity(c, controller.signal)));
  } finally {
    clearTimeout(timer);
  }
}

// Baca snapshot dari data.js dan normalisasi ke format yang sama.
function loadSnapshot() {
  // typeof dipakai agar tidak error kalau data.js gagal dimuat.
  if (typeof SNAPSHOT === 'undefined' || !Array.isArray(SNAPSHOT.cities)) {
    throw new Error('Snapshot tidak tersedia (data.js tidak termuat).');
  }
  return SNAPSHOT.cities.map((c) => ({
    name: c.name,
    lat: c.lat,
    lon: c.lon,
    timezone: c.timezone,
    rows: (c.rows || []).map(normalizeRow),
  }));
}

function alasanGagal(err) {
  return err.name === 'AbortError' ? `timeout ${FETCH_TIMEOUT_MS / 1000} detik` : err.message;
}

// Strategi gabungan: live dulu, snapshot kalau gagal.
async function loadData() {
  // Kalau browser tahu sedang offline, tidak perlu menunggu fetch gagal.
  if (navigator.onLine !== false) {
    try {
      state.cities = await fetchLive();
      state.source = 'live';
      state.updatedAt = new Date();
      return;
    } catch (err) {
      console.warn(`[Udara Kita] Data live gagal (${alasanGagal(err)}), memakai snapshot.`);
    }
  } else {
    console.warn('[Udara Kita] Browser offline, langsung memakai snapshot.');
  }

  state.cities = loadSnapshot();
  state.source = 'snapshot';
  state.updatedAt = new Date(SNAPSHOT.generatedAt);
}

// ---------- Badge status ----------

// "18 Desember 2026 pukul 15.06" — untuk keterangan lengkap di bagian Tentang Data
function formatTanggalJam(date) {
  return date.toLocaleString('id-ID', { dateStyle: 'long', timeStyle: 'short' });
}

// Perbarui badge di header + keterangan "Waktu data" di bagian Tentang Data.
function renderStatusBadge() {
  const badge = document.getElementById('statusBadge');
  const info = document.getElementById('dataInfo');
  if (state.source === 'live') {
    badge.className = 'badge badge--live';
    badge.textContent = `Data Live · diperbarui ${formatJam(state.updatedAt)}`;
    badge.title = 'Diambil langsung dari Open-Meteo';
    info.textContent = `data live diambil ${formatTanggalJam(state.updatedAt)} (jam perangkat Anda).`;
  } else {
    badge.className = 'badge badge--snapshot';
    badge.textContent = `Data Snapshot · ${formatTanggal(state.updatedAt)}`;
    badge.title = `Data cadangan yang diambil pada ${state.updatedAt.toLocaleString('id-ID')}`;
    info.textContent = `data live gagal dimuat, jadi ditampilkan snapshot cadangan yang diambil ${formatTanggalJam(state.updatedAt)}.`;
  }
}

function renderLoadingBadge() {
  const badge = document.getElementById('statusBadge');
  badge.className = 'badge badge--loading';
  badge.textContent = 'Memuat data…';
}

function renderError(message) {
  const badge = document.getElementById('statusBadge');
  badge.className = 'badge badge--snapshot';
  badge.textContent = 'Data tidak tersedia';
  badge.title = message;
}

// Log ringkasan agar mudah diverifikasi saat demo (buka DevTools → Console).
function logSummary() {
  console.group(`[Udara Kita] Sumber: ${state.source.toUpperCase()} · ${state.updatedAt.toLocaleString('id-ID')}`);
  console.table(state.cities.map((c) => ({
    kota: c.name,
    baris: c.rows.length,
    'null PM2.5': c.rows.filter((r) => r.pm2_5 === null).length,
    'jam pertama': c.rows[0]?.time,
    'jam terakhir': c.rows[c.rows.length - 1]?.time,
  })));
  const total = state.cities.reduce((sum, c) => sum + c.rows.length, 0);
  console.log(`Total: ${state.cities.length} kota × ~${Math.round(total / state.cities.length)} baris = ${total.toLocaleString('id-ID')} baris`);
  console.groupEnd();
}

// =============================================================
// Pengolahan data
// =============================================================

// ---------- Warna & kategori ----------

// Baca warna dari variabel CSS supaya warna chart dan warna UI selalu sama
// (cukup ubah di style.css, chart ikut berubah).
function cssVar(name) {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
}

let COLORS = {};      // diisi di setupChartDefaults()
let AQI_CATEGORIES = [];

// Kategori US AQI (EPA) dengan label Indonesia.
// textColor dipilih agar teks tetap terbaca di atas warna latarnya.
function buildAqiCategories() {
  return [
    { max: 50,       label: 'Baik',                                color: cssVar('--aqi-good'),      textColor: '#0f1117' },
    { max: 100,      label: 'Sedang',                              color: cssVar('--aqi-moderate'),  textColor: '#0f1117' },
    { max: 150,      label: 'Tidak Sehat bagi Kelompok Sensitif', color: cssVar('--aqi-usg'),       textColor: '#0f1117' },
    { max: 200,      label: 'Tidak Sehat',                         color: cssVar('--aqi-unhealthy'), textColor: '#ffffff' },
    { max: 300,      label: 'Sangat Tidak Sehat',                  color: cssVar('--aqi-very'),      textColor: '#ffffff' },
    { max: Infinity, label: 'Berbahaya',                           color: cssVar('--aqi-hazard'),    textColor: '#ffffff' },
  ];
}

// AQI dibulatkan dulu karena batas kategori EPA berupa bilangan bulat
// (mis. rata-rata 50,4 tetap "Baik", bukan jatuh di celah 50–51).
function getAqiCategory(aqi) {
  const v = Math.round(aqi);
  return AQI_CATEGORIES.find((c) => v <= c.max);
}

function aqiPill(cat) {
  return `<span class="aqi-pill" style="background:${cat.color};color:${cat.textColor}">${cat.label}</span>`;
}

// Ubah warna hex "#rrggbb" menjadi rgba dengan transparansi tertentu.
function withAlpha(hex, alpha) {
  const n = parseInt(hex.replace('#', ''), 16);
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${alpha})`;
}

// ---------- Format angka & waktu (Indonesia) ----------

function fmt(n, digits = 1) {
  if (n === null || n === undefined || Number.isNaN(n)) return '–';
  return n.toLocaleString('id-ID', { minimumFractionDigits: digits, maximumFractionDigits: digits });
}

const HARI = ['Min', 'Sen', 'Sel', 'Rab', 'Kam', 'Jum', 'Sab'];
const HARI_PANJANG = ['Minggu', 'Senin', 'Selasa', 'Rabu', 'Kamis', 'Jumat', 'Sabtu'];
const BULAN = ['Jan', 'Feb', 'Mar', 'Apr', 'Mei', 'Jun', 'Jul', 'Agu', 'Sep', 'Okt', 'Nov', 'Des'];

// Waktu dari API berbentuk "2026-12-14T14:00" dan SUDAH dalam jam lokal kota.
// Sengaja diurai manual (bukan new Date(t)) supaya browser tidak menggeser
// jamnya ke zona waktu laptop pengguna.
function parseTime(t) {
  const [y, m, d] = t.slice(0, 10).split('-').map(Number);
  const hour = Number(t.slice(11, 13));
  const dow = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  return { y, m, d, hour, dow };
}
const pad2 = (n) => String(n).padStart(2, '0');

// "Sen 14:00" — untuk label sumbu x
function labelShort(t) {
  const p = parseTime(t);
  return `${HARI[p.dow]} ${pad2(p.hour)}:00`;
}
// "Senin, 14 Des · 14:00" — untuk judul tooltip
function labelLong(t) {
  const p = parseTime(t);
  return `${HARI_PANJANG[p.dow]}, ${p.d} ${BULAN[p.m - 1]} · ${pad2(p.hour)}:00`;
}

function tzAbbr(tz) {
  return { 'Asia/Jakarta': 'WIB', 'Asia/Pontianak': 'WIB', 'Asia/Makassar': 'WITA', 'Asia/Jayapura': 'WIT' }[tz] || tz;
}

// ---------- Statistik sederhana ----------

// Rata-rata yang mengabaikan null (lihat alasan di toNum).
function mean(values) {
  const v = values.filter((x) => x !== null);
  return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null;
}

// Indeks nilai maksimum/minimum, mengabaikan null.
function argMax(values) {
  let best = -1;
  values.forEach((v, i) => { if (v !== null && (best < 0 || v > values[best])) best = i; });
  return best;
}
function argMin(values) {
  let best = -1;
  values.forEach((v, i) => { if (v !== null && (best < 0 || v < values[best])) best = i; });
  return best;
}

// Regresi linear (kuadrat terkecil) + korelasi Pearson, dihitung manual.
// y = a + b·x ; b = Σ(x−x̄)(y−ȳ) / Σ(x−x̄)² ; r = Σ(x−x̄)(y−ȳ) / √(Σ(x−x̄)²·Σ(y−ȳ)²)
function linearRegression(points) {
  const n = points.length;
  if (n < 3) return null;
  const mx = points.reduce((s, p) => s + p.x, 0) / n;
  const my = points.reduce((s, p) => s + p.y, 0) / n;
  let sxy = 0, sxx = 0, syy = 0;
  points.forEach((p) => {
    const dx = p.x - mx, dy = p.y - my;
    sxy += dx * dy; sxx += dx * dx; syy += dy * dy;
  });
  if (sxx === 0 || syy === 0) return null; // semua x atau y sama → tidak ada tren
  const b = sxy / sxx;
  return { a: my - b * mx, b, r: sxy / Math.sqrt(sxx * syy), n };
}

// Persentase dengan metode largest remainder (metode Hamilton), supaya totalnya SELALU 100.
// Masalahnya: kalau tiap persen dibulatkan sendiri-sendiri, totalnya bisa 99% atau 101%
// (mis. 33,5 + 33,5 + 33,0 → 34 + 34 + 33 = 101). Caranya:
//   1. Hitung persen mentah, ambil bagian bulat ke bawahnya (floor).
//   2. Sisa yang kurang dari 100 dibagikan +1 satu per satu ke item
//      dengan sisa pecahan TERBESAR.
// decimals: jumlah angka di belakang koma (0 → 65%, 1 → 64,9%).
function percentLargestRemainder(counts, decimals = 0) {
  const total = counts.reduce((a, b) => a + b, 0);
  if (!total) return counts.map(() => 0);
  const scale = 10 ** decimals;            // bekerja dalam satuan 0,1% kalau decimals = 1
  const target = 100 * scale;
  const raw = counts.map((n) => (n / total) * target);
  const result = raw.map(Math.floor);
  let sisa = target - result.reduce((a, b) => a + b, 0);
  raw
    .map((v, i) => ({ i, pecahan: v - result[i] }))
    .sort((a, b) => b.pecahan - a.pecahan)
    .forEach(({ i }) => { if (sisa > 0) { result[i] += 1; sisa -= 1; } });
  return result.map((v) => v / scale);
}

function describeCorrelation(r) {
  const a = Math.abs(r);
  if (a < 0.2) return 'sangat lemah';
  if (a < 0.4) return 'lemah';
  if (a < 0.6) return 'sedang';
  if (a < 0.8) return 'kuat';
  return 'sangat kuat';
}

// ---------- Pembagian jendela waktu ----------

// Kunci jam "sekarang" dalam zona waktu kota, format sama dengan data ("YYYY-MM-DDTHH:00").
// Mode live: sekarang = saat data diambil. Mode snapshot: sekarang = saat snapshot diambil,
// karena jam-jam setelah itu di snapshot memang masih berupa prakiraan.
function nowKeyFor(tz, date) {
  try {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23',
    }).formatToParts(date);
    const p = Object.fromEntries(parts.map((x) => [x.type, x.value]));
    return `${p.year}-${p.month}-${p.day}T${p.hour}:00`;
  } catch {
    return date.toISOString().slice(0, 13) + ':00';
  }
}

// Bagi data kota menjadi:
//   past     : N jam terakhir sesuai filter rentang (24 jam / 3 hari / 7 hari)
//   past7    : 168 jam terakhir, SELALU 7 hari (dipakai chart pola jam, lihat updateChartHarian)
//   forecast : jam-jam sesudah sekarang (prakiraan)
// Perbandingan string aman karena formatnya seragam dan berurutan (ISO).
function splitWindow(city, hours) {
  const key = nowKeyFor(city.timezone || 'Asia/Jakarta', state.updatedAt);
  let nowIndex = -1;
  city.rows.forEach((r, i) => { if (r.time <= key) nowIndex = i; });
  const history = city.rows.slice(0, nowIndex + 1);
  return {
    past: history.slice(-hours),
    past7: history.slice(-RANGE_7D),
    forecast: city.rows.slice(nowIndex + 1),
  };
}

// olahData: hitung semua angka turunan sekali, lalu dipakai oleh KPI, chart, dan insight.
function olahData() {
  const hours = state.rangeHours;
  const perCity = state.cities.map((c) => {
    const win = splitWindow(c, hours);
    return {
      name: c.name,
      timezone: c.timezone,
      win,
      avgAqi: mean(win.past.map((r) => r.us_aqi)),
      avgPm25: mean(win.past.map((r) => r.pm2_5)),
    };
  });
  const ranked = perCity.filter((c) => c.avgAqi !== null).sort((a, b) => b.avgAqi - a.avgAqi);
  const selected = perCity.find((c) => c.name === state.selectedCity) || perCity[0];
  return { perCity, ranked, selected, range: RANGES[hours], tz: tzAbbr(selected.timezone) };
}

// =============================================================
// Plugin Chart.js buatan sendiri
// =============================================================

// Gambar persegi panjang bersudut bulat (roundRect belum ada di browser lama).
function drawRoundRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  if (ctx.roundRect) ctx.roundRect(x, y, w, h, r);
  else ctx.rect(x, y, w, h);
}

// Plugin 1: label sorotan untuk titik/batang tertentu (tertinggi, terendah, outlier).
// Pemakaian: options.plugins.highlightLabels.items = [{ datasetIndex, index, text, color, position, marker }]
//   text     : string atau array string (multi-baris)
//   position : 'top' (di atas titik/batang) atau 'right' (kanan ujung batang horizontal)
// Kenapa buat sendiri: aturan dosen melarang library tambahan seperti chartjs-plugin-datalabels.
const highlightPlugin = {
  id: 'highlightLabels',
  afterDatasetsDraw(chart, args, opts) {
    const items = opts.items || [];
    if (!items.length) return;
    const { ctx, chartArea } = chart;
    const lineH = 14, padX = 7, padY = 4;
    const placed = []; // kotak label yang sudah digambar, untuk cek tabrakan

    ctx.save();
    ctx.font = `600 11px ${COLORS.font}`;
    ctx.textBaseline = 'middle';

    items.forEach((item) => {
      // Jangan gambar label kalau dataset-nya disembunyikan lewat legend
      if (!chart.isDatasetVisible(item.datasetIndex)) return;
      const el = chart.getDatasetMeta(item.datasetIndex).data[item.index];
      if (!el) return;
      // Posisi elemen saat ini (ikut bergerak selama animasi)
      const { x, y } = el;
      if (!Number.isFinite(x) || !Number.isFinite(y)) return; // titik belum "lahir" di animasi progresif

      const lines = Array.isArray(item.text) ? item.text : [item.text];
      const w = Math.max(...lines.map((l) => ctx.measureText(l).width)) + padX * 2;
      const h = lines.length * lineH + padY * 2;
      let bx, by;

      if (item.position === 'right') {
        bx = x + 8;
        by = y - h / 2;
        if (bx + w > chartArea.right) bx = x - w - 8; // tidak muat → taruh di dalam batang
      } else {
        bx = x - w / 2;
        by = y - h - 10;
        if (by < chartArea.top) by = y + 10;          // mentok atas → taruh di bawah titik
      }
      // Jaga label tetap di dalam area chart (penting di layar HP yang sempit)
      bx = Math.min(Math.max(bx, chartArea.left), chartArea.right - w);

      // Hindari tabrakan: kalau menimpa label yang sudah digambar, geser ke bawahnya
      placed.forEach((o) => {
        const overlap = bx < o.x + o.w && bx + w > o.x && by < o.y + o.h && by + h > o.y;
        if (overlap) by = o.y + o.h + 4;
      });
      placed.push({ x: bx, y: by, w, h });

      if (item.marker) {
        ctx.beginPath();
        ctx.arc(x, y, 5, 0, Math.PI * 2);
        ctx.fillStyle = item.color;
        ctx.fill();
        ctx.lineWidth = 2;
        ctx.strokeStyle = COLORS.bg;
        ctx.stroke();
      }

      drawRoundRect(ctx, bx, by, w, h, 6);
      ctx.fillStyle = 'rgba(11, 13, 18, 0.92)';
      ctx.fill();
      ctx.lineWidth = 1.5;
      ctx.strokeStyle = item.color;
      ctx.stroke();

      ctx.fillStyle = COLORS.text;
      ctx.textAlign = 'left';
      lines.forEach((l, i) => ctx.fillText(l, bx + padX, by + padY + lineH * i + lineH / 2));
    });
    ctx.restore();
  },
};

// Plugin 2: arsir area prakiraan + garis "sekarang" pada chart garis.
// Pemakaian: options.plugins.forecastZone = { startIndex, pastLabel }
const forecastZonePlugin = {
  id: 'forecastZone',
  beforeDatasetsDraw(chart, args, opts) {
    if (opts.startIndex === undefined || opts.startIndex < 0) return;
    const { ctx, chartArea: { top, bottom, right, left } } = chart;
    const x0 = chart.scales.x.getPixelForValue(opts.startIndex);
    if (x0 >= right || x0 <= left) return;

    ctx.save();
    ctx.fillStyle = 'rgba(255, 255, 255, 0.04)';
    ctx.fillRect(x0, top, right - x0, bottom - top);

    ctx.beginPath();
    ctx.setLineDash([3, 3]);
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.35)';
    ctx.moveTo(x0, top);
    ctx.lineTo(x0, bottom);
    ctx.stroke();

    // Teks ditaruh di bagian BAWAH area chart, karena bagian atas sering dipakai
    // label puncak (highlightLabels) dan keduanya bisa bertabrakan.
    ctx.font = `500 11px ${COLORS.font}`;
    ctx.fillStyle = COLORS.muted;
    ctx.textBaseline = 'bottom';
    ctx.textAlign = 'left';
    ctx.fillText('Prakiraan →', x0 + 6, bottom - 4);
    ctx.textAlign = 'right';
    ctx.fillText(`← ${opts.pastLabel || 'historis'}`, x0 - 6, bottom - 4);
    ctx.restore();
  },
};

// Plugin 3: teks di tengah doughnut = total jam dari kategori yang SEDANG tampil.
// Jadi saat kategori disembunyikan lewat legend, angkanya ikut menyesuaikan.
// Pemakaian: options.plugins.centerText = { label: 'jam' }
const centerTextPlugin = {
  id: 'centerText',
  afterDatasetsDraw(chart, args, opts) {
    const meta = chart.getDatasetMeta(0);
    if (!meta.data.length) return;
    const values = chart.data.datasets[0].data;
    const visible = values.reduce((s, v, i) => s + (chart.getDataVisibility(i) ? v : 0), 0);
    const { x, y } = meta.data[0]; // pusat lingkaran doughnut
    const { ctx } = chart;
    ctx.save();
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = COLORS.text;
    ctx.font = `700 26px ${COLORS.font}`;
    ctx.fillText(visible.toLocaleString('id-ID'), x, y - 8);
    ctx.fillStyle = COLORS.muted;
    ctx.font = `500 12px ${COLORS.font}`;
    ctx.fillText(opts.label || '', x, y + 14);
    ctx.restore();
  },
};

// =============================================================
// Tema & animasi Chart.js
// =============================================================

function setupChartDefaults() {
  COLORS = {
    bg: cssVar('--bg'),
    card: cssVar('--card'),
    text: cssVar('--text'),
    muted: cssVar('--muted'),
    accent: cssVar('--accent'),
    border: cssVar('--card-border'),
    who: '#f87171',                         // merah muda untuk garis batas WHO
    secondary: '#a8b3c7',                   // abu kebiruan untuk seri pembanding (PM10)
    neutralBar: 'rgba(148, 163, 184, 0.35)',
    font: "'Inter', system-ui, sans-serif",
  };
  AQI_CATEGORIES = buildAqiCategories();

  // Pengaturan global: berlaku untuk semua chart, jadi tiap chart tidak perlu mengulang.
  Chart.defaults.font.family = COLORS.font;
  Chart.defaults.font.size = 12;
  Chart.defaults.color = COLORS.muted;
  Chart.defaults.borderColor = 'rgba(255, 255, 255, 0.06)'; // grid tipis
  Chart.defaults.maintainAspectRatio = false;               // tinggi diatur oleh .chart-box di CSS

  // Animasi entrance & transisi update: 1 detik, melambat di akhir (easeOutQuart).
  // Kalau pengguna minta "kurangi gerakan", semua animasi chart dimatikan.
  if (REDUCED_MOTION) {
    Chart.defaults.animation = false;
  } else {
    Chart.defaults.animation.duration = ANIM.duration;
    Chart.defaults.animation.easing = ANIM.easing;
  }

  const tt = Chart.defaults.plugins.tooltip;
  tt.backgroundColor = 'rgba(11, 13, 18, 0.95)';
  tt.borderColor = COLORS.border;
  tt.borderWidth = 1;
  tt.padding = 10;
  tt.titleColor = COLORS.text;
  tt.bodyColor = COLORS.text;
  tt.titleFont = { weight: '600' };
  tt.boxPadding = 4;
  tt.usePointStyle = true;

  const lg = Chart.defaults.plugins.legend.labels;
  lg.usePointStyle = true;
  lg.boxHeight = 8;
  lg.padding = 14;
}

// Animasi "digambar dari kiri ke kanan" untuk chart garis.
// Caranya: tiap titik diberi jeda (delay) sebanding urutannya, dan mulai dari
// posisi y titik sebelumnya, sehingga garis tampak "tumbuh" ke kanan.
// Ini hanya untuk tampilan pertama; update berikutnya (ganti kota/rentang)
// memakai transisi biasa supaya garis bergeser halus, bukan digambar ulang.
function progressiveLineAnimation() {
  const SPREAD = 700;   // total waktu jeda dari titik pertama ke terakhir (ms)
  const PER_POINT = 300; // durasi animasi tiap titik (ms) → total ±1000 ms
  const isFirstDraw = (ctx) => ctx.type === 'data' && !ctx.chart.$progressiveDone;
  const delay = (ctx) => (isFirstDraw(ctx) ? (ctx.index * SPREAD) / Math.max(ctx.chart.data.labels.length, 1) : 0);
  const previousY = (ctx) => {
    if (ctx.index === 0) return ctx.chart.scales.y.getPixelForValue(0);
    return ctx.chart.getDatasetMeta(ctx.datasetIndex).data[ctx.index - 1].getProps(['y'], true).y;
  };
  return {
    x: { type: 'number', easing: ANIM.easing, duration: PER_POINT, delay,
         from: (ctx) => (isFirstDraw(ctx) ? NaN : undefined) }, // NaN = titik belum terlihat
    y: { type: 'number', easing: ANIM.easing, duration: PER_POINT, delay,
         from: (ctx) => (isFirstDraw(ctx) ? previousY(ctx) : undefined) },
  };
}

// Judul sumbu seragam
function axisTitle(text) {
  return { display: true, text, color: COLORS.muted, font: { weight: '500' } };
}

// Legend dengan item tambahan (keterangan warna) yang tidak boleh di-klik.
// Item asli (punya datasetIndex) tetap bisa di-klik untuk menyembunyikan dataset.
function legendClickSafe(e, item, legend) {
  if (item.datasetIndex === undefined) return;
  Chart.defaults.plugins.legend.onClick.call(this, e, item, legend);
}
function legendSwatch(text, color) {
  return { text, fillStyle: color, strokeStyle: color, lineWidth: 0, pointStyle: 'circle', fontColor: COLORS.muted };
}

// Pasangan paragraf insight → canvas chart-nya, beserta jenis grafik untuk pembaca layar.
const ARIA_CHART = {
  insightTrend:    { canvas: 'chartTrend',    jenis: 'Grafik garis PM2.5 dan PM10 per jam' },
  insightRank:     { canvas: 'chartRank',     jenis: 'Grafik batang horizontal rata-rata US AQI per kota' },
  insightCategory: { canvas: 'chartCategory', jenis: 'Grafik donat jumlah jam per kategori AQI' },
  insightWind:     { canvas: 'chartWind',     jenis: 'Grafik sebar PM2.5 terhadap kecepatan angin' },
  insightDaily:    { canvas: 'chartDaily',    jenis: 'Grafik batang rata-rata PM2.5 per jam dalam sehari' },
};

// Tulis insight, lalu salin versi teks polosnya ke aria-label canvas.
// Kenapa: canvas hanya berisi piksel, pembaca layar tidak bisa "melihat" chart.
// Dengan cara ini ringkasan chart untuk tunanetra selalu sama dengan insight terbaru.
function setInsight(id, html) {
  const el = document.getElementById(id);
  el.innerHTML = html;
  const meta = ARIA_CHART[id];
  if (meta) document.getElementById(meta.canvas).setAttribute('aria-label', `${meta.jenis}. ${el.textContent}`);
}

// =============================================================
// Pola chart: dibuat SEKALI (buatChartX), lalu diperbarui (updateChartX).
// Kenapa update, bukan destroy + buat ulang:
//   - Chart.js bisa menganimasikan perpindahan dari nilai lama ke nilai baru
//     (batang naik/turun, garis bergeser) → perubahan antar kota terlihat jelas.
//   - Status legend (seri yang disembunyikan pengguna) tetap terjaga.
//   - Lebih hemat: canvas & event listener tidak dibuat ulang.
// Callback tooltip/tick dibuat sekali, jadi mereka membaca data terkini dari objek V.
// =============================================================

const charts = {};
const V = {}; // "view": data turunan terkini per chart, dibaca oleh callback

// ---------- KPI + animasi count-up ----------

// Angka naik dari 0 ke nilai akhir memakai requestAnimationFrame
// (sinkron dengan refresh layar, berhenti otomatis saat tab tidak aktif).
// easeOutCubic: cepat di awal, melambat di akhir → terasa "mendarat" di angka akhir.
function countUp(el, to, { decimals = 0, suffix = '' } = {}) {
  cancelAnimationFrame(el._countRaf); // batalkan count-up sebelumnya kalau kota diganti cepat
  if (to === null || to === undefined) { el.textContent = '–'; return; }
  if (REDUCED_MOTION) { el.textContent = fmt(to, decimals) + suffix; return; }

  // Waktu dibaca dengan performance.now() di DALAM tiap frame (bukan timestamp argumen rAF),
  // dan waktu mulai diambil di frame pertama. Kenapa: timestamp rAF adalah awal frame dan bisa
  // lebih kecil dari waktu mulai → t negatif → easing menghasilkan angka negatif besar.
  // t juga dijepit ke rentang 0–1 untuk jaga-jaga.
  let start = null;
  const step = () => {
    const now = performance.now();
    if (start === null) start = now;
    const t = Math.min(Math.max((now - start) / ANIM.countUpMs, 0), 1);
    const eased = 1 - Math.pow(1 - t, 3); // easeOutCubic
    el.textContent = fmt(to * eased, decimals) + suffix;
    if (t < 1) el._countRaf = requestAnimationFrame(step);
  };
  el._countRaf = requestAnimationFrame(step);
}

function updateKPI(d) {
  const { selected, ranked, tz } = d;

  // 1) AQI saat ini: jam terakhir yang punya nilai (mundur kalau jam terkini null)
  const nowRow = [...selected.win.past].reverse().find((r) => r.us_aqi !== null);
  const elNow = document.getElementById('kpiNow');
  if (nowRow) {
    const cat = getAqiCategory(nowRow.us_aqi);
    elNow.style.color = cat.color;
    countUp(elNow, nowRow.us_aqi);
    document.getElementById('kpiNowNote').innerHTML =
      `${aqiPill(cat)} pukul ${pad2(parseTime(nowRow.time).hour)}:00 ${tz}`;
  } else {
    countUp(elNow, null);
  }

  // 2) Rata-rata PM2.5 pada rentang terpilih vs WHO
  const avg = selected.avgPm25;
  countUp(document.getElementById('kpiPm25'), avg, { decimals: 1, suffix: ' µg/m³' });
  const ratio = avg / WHO_PM25;
  document.getElementById('kpiPm25Note').textContent = avg === null ? 'data tidak tersedia'
    : ratio >= 1 ? `${fmt(ratio)}× batas WHO (${WHO_PM25} µg/m³)`
    : `di bawah batas WHO (${WHO_PM25} µg/m³)`;

  // 3 & 4) Kota paling bersih / berpolusi berdasarkan rata-rata AQI
  [['kpiClean', ranked[ranked.length - 1]], ['kpiWorst', ranked[0]]].forEach(([id, c]) => {
    if (!c) return;
    const cat = getAqiCategory(c.avgAqi);
    const el = document.getElementById(id);
    el.textContent = c.name;
    el.classList.add('kpi__value--text');
    const note = document.getElementById(id + 'Note');
    note.innerHTML = `${aqiPill(cat)} rata-rata AQI <span class="js-count"></span>`;
    countUp(note.querySelector('.js-count'), c.avgAqi);
  });
}

// ---------- Chart 1: Line PM2.5 & PM10 per jam ----------

function buatChartTren() {
  // Segmen setelah jam sekarang digambar putus-putus & lebih pudar → tanda prakiraan
  const isForecast = (ctx) => ctx.p1DataIndex > V.trend.nowIndex;
  const forecastSegment = (solidColor, fadedColor) => ({
    borderDash: (ctx) => (isForecast(ctx) ? [5, 4] : undefined),
    borderColor: (ctx) => (isForecast(ctx) ? fadedColor : solidColor),
  });

  charts.trend = new Chart(document.getElementById('chartTrend'), {
    type: 'line',
    data: {
      labels: [],
      datasets: [
        {
          label: 'PM2.5',
          data: [],
          borderColor: COLORS.accent,
          backgroundColor: withAlpha(COLORS.accent, 0.12),
          fill: 'origin',
          borderWidth: 2,
          segment: forecastSegment(COLORS.accent, withAlpha(COLORS.accent, 0.55)),
        },
        {
          label: 'PM10',
          data: [],
          // Nilai PM10 model CAMS di kota-kota ini nyaris sama dengan PM2.5, jadi garisnya
          // digambar DI ATAS PM2.5 (order lebih kecil = digambar belakangan) agar tetap terlihat.
          order: -1,
          borderColor: COLORS.secondary,
          borderWidth: 1.5,
          segment: forecastSegment(COLORS.secondary, withAlpha(COLORS.secondary, 0.45)),
        },
        {
          // Garis WHO dibuat sebagai dataset tersendiri agar muncul di legend & bisa disembunyikan
          id: 'who',
          label: `Batas WHO (${WHO_PM25} µg/m³)`,
          data: [],
          borderColor: COLORS.who,
          borderDash: [6, 6],
          borderWidth: 1.5,
          pointStyle: 'line',
        },
      ],
    },
    options: {
      animations: REDUCED_MOTION ? {} : progressiveLineAnimation(),
      interaction: { mode: 'index', intersect: false }, // tooltip muncul di mana pun sepanjang sumbu x
      elements: { point: { radius: 0, hoverRadius: 4 }, line: { tension: 0.25 } },
      scales: {
        x: {
          title: axisTitle('Waktu'),
          grid: { display: false },
          ticks: {
            autoSkip: false,
            maxRotation: 0,
            // Pilih jarak label (6/12/24/48/72 jam) terkecil yang masih muat:
            // tiap label "Sen 14:00" butuh ±90 px. Di HP otomatis jadi lebih jarang.
            callback(value, index) {
              const times = V.trend.times;
              const step = [6, 12, 24, 48, 72].find((s) => (times.length / s) * 90 <= this.chart.width) || 72;
              const p = parseTime(times[index]);
              if (step < 24) return p.hour % step === 0 ? labelShort(times[index]) : null;
              // Jarak ≥ 24 jam: tampilkan pukul 00:00 setiap (step/24) hari sekali
              const dayNo = Math.floor((index + parseTime(times[0]).hour) / 24);
              return p.hour === 0 && dayNo % (step / 24) === 0 ? labelShort(times[index]) : null;
            },
          },
        },
        y: { beginAtZero: true, title: axisTitle('Konsentrasi (µg/m³)') },
      },
      plugins: {
        // `order` di atas ikut mengubah urutan legend/tooltip; dikembalikan ke urutan dataset asli.
        // Klik legend (bawaan Chart.js) menyembunyikan/menampilkan seri.
        legend: { position: 'top', align: 'end', labels: { sort: (a, b) => a.datasetIndex - b.datasetIndex } },
        tooltip: {
          itemSort: (a, b) => a.datasetIndex - b.datasetIndex,
          filter: (item) => item.dataset.id !== 'who', // garis WHO konstan, tidak perlu di tooltip
          callbacks: {
            title: (items) => {
              const i = items[0].dataIndex;
              return `${labelLong(V.trend.times[i])} ${V.tz}${i > V.trend.nowIndex ? ' (prakiraan)' : ''}`;
            },
            label: (item) => `${item.dataset.label}: ${fmt(item.parsed.y)} µg/m³`,
            afterBody: (items) => {
              const v = V.trend.pm25[items[0].dataIndex];
              return v === null ? '' : `${fmt(v / WHO_PM25)}× batas WHO`;
            },
          },
        },
        forecastZone: { startIndex: -1 },
        highlightLabels: { items: [] },
      },
    },
    plugins: [forecastZonePlugin, highlightPlugin],
  });
}

function updateChartTren(d) {
  const { selected, range, tz } = d;
  const { past, forecast } = selected.win;
  // Data chart = riwayat sesuai rentang + seluruh prakiraan
  const rows = past.concat(forecast);
  const times = rows.map((r) => r.time);
  const pm25 = rows.map((r) => r.pm2_5);
  const nowIndex = past.length - 1;
  const peak = argMax(pm25);
  V.trend = { times, pm25, nowIndex };

  const c = charts.trend;
  // Tampilan pertama: animasi progresif. Setelah itu: transisi biasa.
  if (c.$filledOnce) c.$progressiveDone = true;
  c.$filledOnce = true;

  c.data.labels = times;
  c.data.datasets[0].data = pm25;
  c.data.datasets[1].data = rows.map((r) => r.pm10);
  c.data.datasets[2].data = rows.map(() => WHO_PM25);
  c.options.scales.x.title.text = `Waktu (${tz})`;
  c.options.plugins.forecastZone = { startIndex: nowIndex, pastLabel: range.teks };
  c.options.plugins.highlightLabels.items = peak < 0 ? [] : [{
    datasetIndex: 0, index: peak, marker: true, color: COLORS.accent,
    text: `Tertinggi ${fmt(pm25[peak])} µg/m³ · ${labelShort(times[peak])} ${tz}`,
  }];
  c.update();

  // Insight otomatis
  const validPast = past.filter((r) => r.pm2_5 !== null);
  const above = validPast.filter((r) => r.pm2_5 > WHO_PM25).length;
  const avgPast = mean(past.map((r) => r.pm2_5));
  const avgFc = mean(forecast.map((r) => r.pm2_5));
  let html = '';
  if (peak >= 0) {
    html += `PM2.5 di <strong>${selected.name}</strong> memuncak <strong>${fmt(pm25[peak])} µg/m³</strong> pada ` +
      `<strong>${labelLong(times[peak])} ${tz}</strong>${peak > nowIndex ? ' (prakiraan)' : ''}, ` +
      `setara <strong>${fmt(pm25[peak] / WHO_PM25)}× batas WHO</strong>. `;
  }
  if (validPast.length) {
    html += `Dalam ${range.teks}, <strong>${above} dari ${validPast.length} jam ` +
      `(${fmt((above / validPast.length) * 100, 0)}%)</strong> berada di atas ${WHO_PM25} µg/m³.`;
  }
  if (avgFc !== null && avgPast !== null) {
    const naik = avgFc > avgPast;
    html += ` Prakiraan ${forecast.length} jam ke depan rata-rata <strong>${fmt(avgFc)} µg/m³</strong>, ` +
      `${naik ? 'lebih tinggi' : 'lebih rendah'} dari rata-rata ${range.teks} (${fmt(avgPast)} µg/m³).`;
  }
  // Rasio PM10/PM2.5 mendekati 1 berarti hampir semua partikel adalah partikel halus (≤ 2,5 µm),
  // yang paling berbahaya karena bisa masuk jauh ke paru-paru.
  const avgPm10 = mean(past.map((r) => r.pm10));
  if (avgPm10 !== null && avgPast) {
    const lebih = (avgPm10 / avgPast - 1) * 100;
    if (lebih < 10) {
      html += ` Garis PM10 hampir berimpit dengan PM2.5 (rata-rata hanya ${fmt(lebih)}% lebih tinggi): ` +
        `hampir semua partikel di udara adalah partikel halus yang bisa masuk jauh ke paru-paru.`;
    }
  }
  setInsight('insightTrend', html || 'Data PM2.5 tidak tersedia.');
}

// ---------- Chart 2: Bar horizontal rata-rata AQI per kota ----------

function buatChartPeringkat() {
  // Optional chaining (?.) karena Chart.js sudah memanggil callback ini saat chart
  // baru dibuat dan V.rank belum terisi.
  const isSelected = (index) => V.rank?.ranked[index]?.name === V.selectedName;

  charts.rank = new Chart(document.getElementById('chartRank'), {
    type: 'bar',
    data: { labels: [], datasets: [{ label: 'Rata-rata US AQI', data: [], borderRadius: 6, barPercentage: 0.75 }] },
    options: {
      indexAxis: 'y', // batang horizontal: nama kota mudah dibaca, terutama di HP
      scales: {
        x: {
          beginAtZero: true,
          grace: '18%', // ruang ekstra di kanan untuk label nilai
          title: axisTitle('Rata-rata US AQI (indeks)'),
        },
        y: {
          grid: { display: false },
          title: axisTitle('Kota'),
          ticks: {
            autoSkip: false, // semua 8 nama kota wajib tampil, termasuk di layar HP
            // Kota terpilih ditebalkan & diberi warna aksen
            color: (ctx) => (isSelected(ctx.index) ? COLORS.accent : COLORS.muted),
            font: (ctx) => ({ weight: isSelected(ctx.index) ? '700' : '400' }),
          },
        },
      },
      plugins: {
        legend: {
          position: 'bottom',
          onClick: legendClickSafe,
          // Legend berisi kategori yang benar-benar muncul (bukan nama dataset),
          // karena warna batang di chart ini berarti kategori AQI.
          labels: { generateLabels: () => (V.rank?.usedCats || []).map((c) => legendSwatch(c.label, c.color)) },
        },
        tooltip: {
          callbacks: {
            label: (item) => `Rata-rata AQI: ${fmt(item.parsed.x, 0)}`,
            afterLabel: (item) => `Kategori: ${V.rank.cats[item.dataIndex].label}`,
          },
        },
        highlightLabels: { items: [] },
      },
    },
    plugins: [highlightPlugin],
  });
}

function updateChartPeringkat(d) {
  const { ranked, selected, range } = d;
  const values = ranked.map((c) => c.avgAqi);
  const cats = values.map(getAqiCategory);
  const last = ranked.length - 1;
  const selIdx = ranked.findIndex((c) => c.name === selected.name);
  V.rank = { ranked, cats, usedCats: AQI_CATEGORIES.filter((c) => cats.includes(c)) };
  V.selectedName = selected.name;

  const c = charts.rank;
  const ds = c.data.datasets[0];
  c.data.labels = ranked.map((r) => r.name);
  ds.data = values;
  // Sorotan kota terpilih: warna penuh + garis tepi putih; kota lain sedikit diredupkan.
  ds.backgroundColor = cats.map((cat, i) => (i === selIdx ? cat.color : withAlpha(cat.color, 0.5)));
  ds.borderColor = cats.map((_, i) => (i === selIdx ? COLORS.text : 'transparent'));
  ds.borderWidth = cats.map((_, i) => (i === selIdx ? 2 : 0));
  ds.borderSkipped = false; // garis tepi di keempat sisi batang
  c.options.scales.x.title.text = `Rata-rata US AQI ${range.label} (indeks)`;
  c.options.plugins.highlightLabels.items = ranked.length < 2 ? [] : [
    { datasetIndex: 0, index: 0, position: 'right', color: cats[0].color, text: `${fmt(values[0], 0)} · tertinggi` },
    { datasetIndex: 0, index: last, position: 'right', color: cats[last].color, text: `${fmt(values[last], 0)} · terendah` },
  ];
  c.update();

  if (ranked.length < 2) return setInsight('insightRank', 'Data antar kota tidak cukup.');
  const top = ranked[0], bot = ranked[last];
  const over100 = ranked.filter((r) => Math.round(r.avgAqi) > 100).length;
  setInsight('insightRank',
    `Selama ${range.teks}, <strong>${top.name}</strong> memiliki rata-rata AQI tertinggi ` +
    `(<strong>${fmt(top.avgAqi, 0)}</strong>, ${cats[0].label}), sekitar <strong>${fmt(top.avgAqi / bot.avgAqi)}×</strong> ` +
    `lipat <strong>${bot.name}</strong> yang paling bersih (${fmt(bot.avgAqi, 0)}). ` +
    `${over100} dari ${ranked.length} kota rata-ratanya di atas 100 (tidak sehat bagi kelompok sensitif); ` +
    `<strong>${selected.name}</strong> berada di peringkat ke-${selIdx + 1}.`);
}

// ---------- Chart 3: Doughnut komposisi kategori AQI ----------

function buatChartKategori() {
  charts.category = new Chart(document.getElementById('chartCategory'), {
    type: 'doughnut',
    data: {
      // Keenam kategori selalu ada (urutan tetap), supaya status "disembunyikan" di legend
      // tetap menunjuk kategori yang sama saat kota/rentang diganti.
      labels: AQI_CATEGORIES.map((c) => c.label),
      datasets: [{
        label: 'Jumlah jam',
        data: AQI_CATEGORIES.map(() => 0),
        backgroundColor: AQI_CATEGORIES.map((c) => c.color),
        borderColor: COLORS.card,
        borderWidth: 2,
        hoverOffset: 6,
      }],
    },
    options: {
      cutout: '62%',
      plugins: {
        legend: {
          position: 'bottom',
          // Sembunyikan kategori 0 jam dari legend agar tidak penuh (klik legend tetap bawaan Chart.js)
          labels: { filter: (item, data) => data.datasets[0].data[item.index] > 0 },
        },
        tooltip: {
          callbacks: {
            // Persen diambil dari hasil largest remainder (bukan dihitung ulang di sini)
            // supaya angka di tooltip selalu berjumlah 100% dan sama dengan insight.
            label: (item) => ` ${item.label}: ${item.parsed} jam (${fmt(V.cat.pct1[item.dataIndex])}%)`,
          },
        },
        centerText: { label: 'jam diamati' },
      },
    },
    plugins: [centerTextPlugin],
  });
}

function updateChartKategori(d) {
  const { selected, range } = d;
  const aqiValues = selected.win.past.map((r) => r.us_aqi).filter((v) => v !== null);
  const total = aqiValues.length;
  const counts = AQI_CATEGORIES.map((cat) => aqiValues.filter((v) => getAqiCategory(v) === cat).length);
  // Dua versi persen: 1 desimal untuk tooltip, bulat untuk insight. Keduanya total = 100.
  const pct1 = percentLargestRemainder(counts, 1);
  const pct0 = percentLargestRemainder(counts, 0);
  V.cat = { total, pct1 };

  const c = charts.category;
  c.data.datasets[0].data = counts;
  c.update();

  if (!total) return setInsight('insightCategory', 'Data AQI tidak tersedia.');
  const domIdx = argMax(counts);
  // Indeks kategori: 0 Baik, 1 Sedang, 2 TSBKS, 3 Tidak Sehat, 4 Sangat Tidak Sehat, 5 Berbahaya.
  // Jumlah jam & persen "AQI > 100" = jumlah kategori indeks 2–5, diambil dari pct0
  // supaya konsisten dengan persen per kategori (tidak dibulatkan ulang).
  const sumFrom = (arr, start) => arr.slice(start).reduce((a, b) => a + b, 0);
  const usgPlus = sumFrom(counts, 2);
  const unhealthyPlus = sumFrom(counts, 3);
  let html = `Dari ${total} jam (${range.teks}), udara <strong>${selected.name}</strong> paling sering berkategori ` +
    `<strong>${AQI_CATEGORIES[domIdx].label}</strong> (${counts[domIdx]} jam, ${fmt(pct0[domIdx], 0)}%). `;
  html += usgPlus === 0
    ? 'Tidak ada satu jam pun yang masuk kategori tidak sehat (AQI > 100).'
    : `Udara masuk kategori tidak sehat bagi kelompok sensitif atau lebih buruk (AQI > 100) selama ` +
      `<strong>${usgPlus} jam (${fmt(sumFrom(pct0, 2), 0)}%)</strong>` +
      (unhealthyPlus ? `, termasuk <strong>${unhealthyPlus} jam</strong> "Tidak Sehat" untuk semua orang (AQI > 150).` : '.');
  setInsight('insightCategory', html);
}

// ---------- Chart 4: Scatter angin vs PM2.5 + regresi ----------

function buatChartAngin() {
  charts.wind = new Chart(document.getElementById('chartWind'), {
    type: 'scatter',
    data: {
      datasets: [
        {
          label: 'Pengamatan per jam',
          data: [],
          backgroundColor: withAlpha(COLORS.accent, 0.45),
          borderColor: withAlpha(COLORS.accent, 0.8),
          pointRadius: 3.5,
          pointHoverRadius: 6,
        },
        {
          id: 'trend',
          type: 'line',
          label: 'Garis tren (regresi linear)',
          data: [],
          borderColor: COLORS.text,
          borderWidth: 2,
          pointRadius: 0,
          pointStyle: 'line',
        },
      ],
    },
    options: {
      scales: {
        x: { title: axisTitle('Kecepatan angin (km/jam)'), beginAtZero: true },
        y: { title: axisTitle('PM2.5 (µg/m³)'), beginAtZero: true },
      },
      plugins: {
        legend: { position: 'top', align: 'end' },
        tooltip: {
          filter: (item) => item.dataset.id !== 'trend',
          callbacks: {
            // Waktu disimpan di tiap titik (raw.t) supaya tooltip bisa menampilkan kapan diamati
            title: (items) => `${labelLong(items[0].raw.t)} ${V.tz}`,
            label: (item) => [`Angin: ${fmt(item.parsed.x)} km/jam`, `PM2.5: ${fmt(item.parsed.y)} µg/m³`],
          },
        },
        highlightLabels: { items: [] },
      },
    },
    plugins: [highlightPlugin],
  });
}

function updateChartAngin(d) {
  const { selected, range } = d;
  const points = selected.win.past
    .filter((r) => r.wind !== null && r.pm2_5 !== null)
    .map((r) => ({ x: r.wind, y: r.pm2_5, t: r.time }));
  const reg = linearRegression(points);
  const peak = argMax(points.map((p) => p.y));

  const c = charts.wind;
  c.data.datasets[0].data = points;
  if (reg) {
    const xs = points.map((p) => p.x);
    const x0 = Math.min(...xs), x1 = Math.max(...xs);
    c.data.datasets[1].data = [{ x: x0, y: reg.a + reg.b * x0 }, { x: x1, y: reg.a + reg.b * x1 }];
  } else {
    c.data.datasets[1].data = [];
  }
  c.options.plugins.highlightLabels.items = peak < 0 ? [] : [{
    datasetIndex: 0, index: peak, marker: true, color: COLORS.who,
    text: `Tertinggi ${fmt(points[peak].y)} µg/m³ · angin ${fmt(points[peak].x)} km/jam`,
  }];
  c.update();

  if (!reg) return setInsight('insightWind', 'Data tidak cukup untuk menghitung korelasi.');
  const arah = reg.r < 0
    ? 'saat angin lebih kencang, PM2.5 cenderung <strong>lebih rendah</strong>'
    : 'saat angin lebih kencang, PM2.5 justru cenderung <strong>lebih tinggi</strong>';
  setInsight('insightWind',
    `Korelasi Pearson <strong>r = ${fmt(reg.r, 2)}</strong> (${describeCorrelation(reg.r)}, ${reg.r < 0 ? 'negatif' : 'positif'}) ` +
    `dari ${reg.n} jam pengamatan (${range.teks}): ${arah}. Menurut garis tren, setiap kenaikan 1 km/jam kecepatan angin ` +
    `diikuti perubahan PM2.5 sekitar <strong>${fmt(reg.b)} µg/m³</strong>. Ingat, korelasi belum tentu sebab-akibat.`);
}

// ---------- Chart 5: Bar vertikal pola PM2.5 per jam dalam sehari ----------

function buatChartHarian() {
  charts.daily = new Chart(document.getElementById('chartDaily'), {
    type: 'bar',
    data: {
      labels: Array.from({ length: 24 }, (_, h) => pad2(h)),
      datasets: [
        { label: 'Rata-rata PM2.5', data: [], borderRadius: 4 },
        {
          id: 'who',
          type: 'line',
          label: `Batas WHO (${WHO_PM25} µg/m³)`,
          data: Array(24).fill(WHO_PM25),
          borderColor: COLORS.who,
          borderDash: [6, 6],
          borderWidth: 1.5,
          pointRadius: 0,
          pointStyle: 'line',
        },
      ],
    },
    options: {
      scales: {
        x: { title: axisTitle('Jam dalam sehari'), grid: { display: false } },
        y: { beginAtZero: true, grace: '25%', title: axisTitle('Rata-rata PM2.5 (µg/m³)') },
      },
      plugins: {
        legend: {
          position: 'top',
          align: 'end',
          onClick: legendClickSafe,
          labels: {
            // Ganti swatch bawaan dengan keterangan arti warna batang
            generateLabels: (chart) => {
              const base = Chart.defaults.plugins.legend.labels.generateLabels(chart);
              base[0].fillStyle = base[0].strokeStyle = COLORS.neutralBar;
              return [base[0], legendSwatch('Jam terendah', COLORS.accent), legendSwatch('Jam tertinggi', COLORS.who), base[1]];
            },
          },
        },
        tooltip: {
          filter: (item) => item.dataset.id !== 'who',
          callbacks: {
            title: (items) => `Pukul ${items[0].label}:00–${items[0].label}:59 ${V.tz}`,
            label: (item) => `Rata-rata PM2.5: ${fmt(item.parsed.y)} µg/m³`,
            afterLabel: (item) => `dari ${V.daily.counts[item.dataIndex]} hari pengamatan`,
          },
        },
        highlightLabels: { items: [] },
      },
    },
    plugins: [highlightPlugin],
  });
}

function updateChartHarian(d) {
  const { selected, tz } = d;
  // Kelompokkan jam-jam historis ke dalam 24 "ember" jam (00–23), lalu rata-ratakan.
  // Sengaja SELALU memakai 7 hari (past7), tidak ikut filter rentang: dengan filter 24 jam
  // tiap ember hanya berisi 1 nilai, jadi "rata-rata" dan "jam terbaik" tidak bermakna
  // (hanya kebetulan satu hari). 7 hari memberi 7 sampel per jam.
  const buckets = Array.from({ length: 24 }, () => []);
  selected.win.past7.forEach((r) => buckets[parseTime(r.time).hour].push(r.pm2_5));
  const avgs = buckets.map(mean);
  const best = argMin(avgs);
  const worst = argMax(avgs);
  V.daily = { counts: buckets.map((b) => b.filter((v) => v !== null).length) };

  const c = charts.daily;
  c.data.datasets[0].data = avgs;
  c.data.datasets[0].backgroundColor = avgs.map((_, h) =>
    (h === best ? COLORS.accent : h === worst ? COLORS.who : COLORS.neutralBar));
  c.options.scales.x.title.text = `Jam dalam sehari (${tz})`;
  c.options.plugins.highlightLabels.items = best < 0 ? [] : [
    { datasetIndex: 0, index: best, color: COLORS.accent,
      text: ['Jam terbaik olahraga outdoor', `${pad2(best)}:00 ${tz} · ${fmt(avgs[best])} µg/m³`] },
    { datasetIndex: 0, index: worst, color: COLORS.who,
      text: [`Tertinggi · ${pad2(worst)}:00 ${tz}`, `${fmt(avgs[worst])} µg/m³`] },
  ];
  c.update();

  if (best < 0) return setInsight('insightDaily', 'Data PM2.5 tidak tersedia.');
  const safeHours = avgs.filter((v) => v !== null && v <= WHO_PM25).length;
  const jamBest = `${pad2(best)}:00 ${tz}`;
  // Normalnya tiap jam punya 7 sampel; kalau ada data kosong jumlahnya bisa berbeda (mis. "6–7")
  const nMin = Math.min(...V.daily.counts), nMax = Math.max(...V.daily.counts);
  const sampel = nMin === nMax ? `${nMax}` : `${nMin}–${nMax}`;
  setInsight('insightDaily',
    `Dari pola 7 hari terakhir (${sampel} sampel per jam), ` +
    `rata-rata PM2.5 di <strong>${selected.name}</strong> paling rendah pukul <strong>${jamBest}</strong> ` +
    `(${fmt(avgs[best])} µg/m³) dan paling tinggi pukul <strong>${pad2(worst)}:00 ${tz}</strong> ` +
    `(${fmt(avgs[worst])} µg/m³), selisih <strong>${fmt(avgs[worst] / avgs[best])}×</strong>. ` +
    (safeHours === 0
      ? `Tidak ada jam yang rata-ratanya di bawah batas WHO, jadi pukul ${jamBest} adalah pilihan paling aman untuk olahraga di luar.`
      : `${safeHours} dari 24 jam rata-ratanya di bawah batas WHO; pukul ${jamBest} paling aman untuk olahraga di luar.`));
}

// =============================================================
// Orkestrasi
// =============================================================

// updateDashboard: hitung ulang data lalu perbarui KPI + semua chart.
// Dipanggil saat pertama kali, saat kota/rentang diganti, dan setelah muat ulang data.
function updateDashboard() {
  const d = olahData();
  V.tz = d.tz;

  document.querySelectorAll('.js-city').forEach((el) => { el.textContent = d.selected.name; });
  document.querySelectorAll('.js-range').forEach((el) => { el.textContent = d.range.label; });
  document.querySelectorAll('.js-range-text').forEach((el) => { el.textContent = d.range.teks; });

  // Chart dibuat sekali saja; panggilan berikutnya hanya memperbarui datanya.
  if (!charts.trend) {
    buatChartTren();
    buatChartPeringkat();
    buatChartKategori();
    buatChartAngin();
    buatChartHarian();
  }

  updateKPI(d);
  updateChartTren(d);
  updateChartPeringkat(d);
  updateChartKategori(d);
  updateChartAngin(d);
  updateChartHarian(d);
}

// ---------- Kontrol ----------

function setLoading(on) {
  document.body.classList.toggle('is-loading', on);
  document.querySelectorAll('#citySelect, .segmented__btn, #reloadBtn').forEach((el) => { el.disabled = on; });
}

function isiDropdownKota() {
  const select = document.getElementById('citySelect');
  select.innerHTML = state.cities
    .map((c) => `<option value="${c.name}"${c.name === state.selectedCity ? ' selected' : ''}>${c.name}</option>`)
    .join('');
}

function tandaiRentangAktif() {
  document.querySelectorAll('.segmented__btn').forEach((btn) => {
    btn.setAttribute('aria-pressed', String(Number(btn.dataset.range) === state.rangeHours));
  });
}

// Tombol "Muat Ulang Data": coba ambil data live lagi.
// Kalau gagal, data yang sedang tampil DIPERTAHANKAN (lebih baik daripada tiba-tiba
// turun ke snapshot lama) dan pengguna diberi tahu lewat pesan di bawah kontrol.
async function muatUlangData() {
  const msg = document.getElementById('reloadMsg');
  const btn = document.getElementById('reloadBtn');
  msg.textContent = '';
  setLoading(true);
  renderLoadingBadge();
  btn.textContent = 'Memuat…';
  try {
    state.cities = await fetchLive();
    state.source = 'live';
    state.updatedAt = new Date();
    logSummary();
  } catch (err) {
    msg.textContent = `Gagal mengambil data live (${alasanGagal(err)}). Data sebelumnya tetap ditampilkan.`;
  }
  renderStatusBadge();
  btn.textContent = '↻ Muat Ulang Data';
  setLoading(false); // skeleton hilang dulu, baru angka & chart beranimasi
  updateDashboard();
}

function pasangEventKontrol() {
  document.getElementById('citySelect').addEventListener('change', (e) => {
    state.selectedCity = e.target.value;
    simpanKota(state.selectedCity);
    updateDashboard();
  });

  document.querySelectorAll('.segmented__btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const hours = Number(btn.dataset.range);
      if (hours === state.rangeHours) return;
      state.rangeHours = hours;
      tandaiRentangAktif();
      updateDashboard();
    });
  });

  document.getElementById('reloadBtn').addEventListener('click', muatUlangData);
}

// ---------- Titik masuk ----------
async function init() {
  try {
    if (typeof Chart === 'undefined') throw new Error('Chart.js gagal dimuat dari CDN.');
    // Tunggu font Inter siap; canvas tidak menggambar ulang otomatis saat font
    // selesai dimuat, jadi tanpa ini teks chart bisa memakai font cadangan.
    if (document.fonts?.ready) await document.fonts.ready;
    setupChartDefaults();
    pasangEventKontrol();

    await loadData();

    // Pulihkan kota terakhir, tapi hanya kalau namanya memang ada di data
    const saved = bacaKota();
    if (saved && state.cities.some((c) => c.name === saved)) state.selectedCity = saved;

    renderStatusBadge();
    logSummary();
    isiDropdownKota();
    tandaiRentangAktif();
    setLoading(false); // hapus skeleton & aktifkan kontrol sebelum chart mulai beranimasi
    updateDashboard();
  } catch (err) {
    console.error('[Udara Kita]', err);
    renderError(err.message);
    document.body.classList.remove('is-loading');
  }
}

document.addEventListener('DOMContentLoaded', init);
