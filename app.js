/* ============================================
   ALARM OPS CONSOLE — App Logic
   ============================================ */

// ---------- CONFIG: Google Sheets publish-to-web CSV links ----------
// Link "Publish to web" (format CSV) dari spreadsheet kamu.
// Cara ganti link ini kalau perlu: File > Share > Publish to web > pilih sheet yang benar > format CSV > Publish.
//
// ⚠️ CATATAN KEAMANAN — JANGAN TAMBAH KOLOM SENSITIF DI mapMainDbRows() / mapLogMaterialRows() DI BAWAH:
// Link CSV di bawah ini bisa diakses siapa pun yang memegang link (read-only, tanpa login).
// Kolom-kolom berikut SENGAJA TIDAK diambil dari sheet asli karena sensitif:
//   - WA FSE / NO FSE (nomor pribadi staf)
//   - Allowance / Claim Date (nominal pembayaran)
//   - Lat / Long (koordinat GPS persis lokasi mesin)
// Kalau nanti perlu menambah kolom baru, pastikan bukan salah satu di atas.
const SHEET_CONFIG = {
  mainDb: {
    csvUrl: "https://docs.google.com/spreadsheets/d/e/2PACX-1vQj8Dobd5q5i9X1AHPPeoKzHnaL2V6ddg0HdpcIoZcJWo3zU4XmzO1-hA_7U81ThjbHWcMgkTCKCweQ/pub?gid=295414924&single=true&output=csv",
  },
  logMaterial: {
    csvUrl: "https://docs.google.com/spreadsheets/d/e/2PACX-1vSkdbQKTXhFx2542lMVoVompFmqLmiV-zg0SwpJYt7TzYyp-nQ7i4VD0eBWUO0QPyvLO1q0Ve9psR5M/pub?gid=1094177379&single=true&output=csv",
  },
  autoRefreshMinutes: 5,
};

// ---------- STATE ----------
const state = {
  theme: "dark",
  activeMainTab: "alarm", // 'alarm' | 'material'
  mainDb: [],
  logMaterial: [],
  lastSync: null,
  isSyncing: false,
  usingLiveData: false,

  // drilldown state for alarm tab
  selectedStatus: null, // 'CONNECTED' | 'OFFLINE' | null
  pivotKey: "operator", // 'operator' | 'area_kota' | 'kelolaan'
  selectedPivotValue: null,

  // table filters
  searchQuery: "",
  filterOperator: "all",
  filterKelolaan: "all",
  filterArea: "all",

  // modal
  modalMachine: null,
};

const OPERATOR_COLORS = {
  TELKOMSEL: "#ff4d5e",
  XL: "#4d9fff",
  UNKNOWN: "#8b9bb0",
};

function operatorColor(op) {
  return OPERATOR_COLORS[op] || "#8b9bb0";
}

// ---------- UTIL ----------
function escapeHtml(str) {
  if (str === null || str === undefined) return "";
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function parseCSV(text) {
  // Simple robust CSV parser handling quoted fields with commas/newlines
  const rows = [];
  let row = [];
  let field = "";
  let inQuotes = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inQuotes) {
      if (c === '"') {
        if (text[i + 1] === '"') { field += '"'; i++; }
        else { inQuotes = false; }
      } else {
        field += c;
      }
    } else {
      if (c === '"') inQuotes = true;
      else if (c === ',') { row.push(field); field = ""; }
      else if (c === '\n') { row.push(field); rows.push(row); row = []; field = ""; }
      else if (c === '\r') { /* skip */ }
      else field += c;
    }
  }
  if (field.length > 0 || row.length > 0) { row.push(field); rows.push(row); }
  return rows;
}

function relativeTimeFromDDMMYYYY(str) {
  // formats like "26-06-2026 10:03:30" or "30-04-2025 15:52:28"
  if (!str) return null;
  const m = str.match(/(\d{2})-(\d{2})-(\d{4})\s+(\d{2}):(\d{2}):(\d{2})/);
  if (!m) return null;
  const [, dd, mm, yyyy, hh, mi, ss] = m;
  return new Date(`${yyyy}-${mm}-${dd}T${hh}:${mi}:${ss}`);
}

function formatRelative(date) {
  if (!date || isNaN(date.getTime())) return "—";
  const now = new Date(NOW_OVERRIDE || Date.now());
  const diffMs = now - date;
  const diffMin = Math.floor(diffMs / 60000);
  if (diffMin < 1) return "Baru saja";
  if (diffMin < 60) return `${diffMin} menit lalu`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr} jam lalu`;
  const diffDay = Math.floor(diffHr / 24);
  if (diffDay < 30) return `${diffDay} hari lalu`;
  const diffMonth = Math.floor(diffDay / 30);
  if (diffMonth < 12) return `${diffMonth} bulan lalu`;
  return `${Math.floor(diffMonth / 12)} tahun lalu`;
}

// Use a fixed "now" anchored to the data's most recent timestamp context if needed.
// We'll just use real current time; dashboard is meant to run live.
let NOW_OVERRIDE = null;

function debounce(fn, ms) {
  let t;
  return (...args) => {
    clearTimeout(t);
    t = setTimeout(() => fn(...args), ms);
  };
}

// ---------- DATA MAPPING (raw CSV row arrays -> objects) ----------
function mapMainDbRows(rows) {
  // rows: array of arrays from parseCSV, raw including title rows.
  // We look for the header row containing "TID MESIN" to anchor column positions.
  let headerIdx = -1;
  for (let i = 0; i < Math.min(rows.length, 10); i++) {
    if (rows[i].includes("TID MESIN")) { headerIdx = i; break; }
  }
  if (headerIdx === -1) return [];
  const header = rows[headerIdx];
  const idx = (name) => header.indexOf(name);

  const col = {
    tid_mesin: idx("TID MESIN"),
    lokasi: idx("MESIN_LOCATION"),
    tid_module: idx("TID_MODULE"),
    gsm_no: idx("GSM_NO"),
    operator: idx("GSM_OPERATOR"),
    area_kota: idx("Luar Kota/Dalam Kota"),
    status_network: idx("NETWORK_STATE"),
    last_connected: idx("LAST_CONNECTED"),
    kelolaan: idx("KELOLAAN_MESIN"),
    status_tiket: idx("STATUS"),
    kategori_issue: idx("KATEGORI ISSUE"),
    province: idx("PROVINCE"),
    city: idx("CITY"),
  };

  const out = [];
  for (let r = headerIdx + 1; r < rows.length; r++) {
    const row = rows[r];
    if (!row || row.length < 2) continue;
    const tid = row[col.tid_mesin];
    if (!tid || !tid.trim()) continue;

    const rawOp = (row[col.operator] || "").trim().toUpperCase();
    let operator = rawOp || "UNKNOWN";
    if (["TSEL", "TELKOSMEL"].includes(operator)) operator = "TELKOMSEL";
    if (operator === "EXCE") operator = "XL";

    out.push({
      tid_mesin: tid.trim(),
      lokasi: (row[col.lokasi] || "").trim(),
      tid_module: (row[col.tid_module] || "").trim(),
      gsm_no: (row[col.gsm_no] || "").trim(),
      operator,
      area_kota: (row[col.area_kota] || "").trim() || "Tidak Diketahui",
      status_network: (row[col.status_network] || "").trim().toUpperCase() || "UNKNOWN",
      last_connected: (row[col.last_connected] || "").trim(),
      kelolaan: (row[col.kelolaan] || "").trim() || "Lainnya",
      status_tiket: (row[col.status_tiket] || "").trim(),
      kategori_issue: (row[col.kategori_issue] || "").trim(),
      province: (row[col.province] || "").trim(),
      city: (row[col.city] || "").trim(),
    });
  }
  return out;
}

function mapLogMaterialRows(rows) {
  if (!rows.length) return [];
  const header = rows[0];
  const idx = (name) => header.indexOf(name);
  const col = {
    tanggal: idx("Tanggal"),
    type_modul: idx("Type Modul"),
    tid_modul: idx("TID Modul"),
    type_material: idx("Type Material"),
    type_simcard: idx("Type Simcard"),
    simcard_no: idx("MSSIDN/ICCID Simcard"),
    kondisi: idx("Kondisi"),
    jenis_log: idx("Log Penerimaan / Pengiriman"),
    nama_fse: idx("Nama FSE"),
    site: idx("Material untuk Site"),
    tarikan_site: idx("Tarikan dari Site"),
    resi: idx("Resi"),
    remark: idx(" Remark "),
  };
  const out = [];
  for (let r = 1; r < rows.length; r++) {
    const row = rows[r];
    if (!row) continue;
    const tanggal = (row[col.tanggal] || "").trim();
    const nama_fse = (row[col.nama_fse] || "").trim();
    if (!tanggal && !nama_fse) continue;
    out.push({
      tanggal,
      type_modul: (row[col.type_modul] || "").trim(),
      tid_modul: (row[col.tid_modul] || "").trim(),
      type_material: (row[col.type_material] || "").trim(),
      type_simcard: (row[col.type_simcard] || "").trim(),
      simcard_no: (row[col.simcard_no] || "").trim(),
      kondisi: (row[col.kondisi] || "").trim(),
      jenis_log: (row[col.jenis_log] || "").trim(),
      nama_fse,
      site: (row[col.site] || "").trim(),
      tarikan_site: (row[col.tarikan_site] || "").trim(),
      resi: (row[col.resi] || "").trim(),
      remark: (row[col.remark] || "").trim(),
    });
  }
  return out;
}

// ---------- DATA LOADING ----------
async function fetchSheetCsv(url) {
  const res = await fetch(url, { cache: "no-store" });
  if (!res.ok) throw new Error("Fetch failed: " + res.status);
  return await res.text();
}

async function loadLiveData() {
  const hasMain = SHEET_CONFIG.mainDb.csvUrl && SHEET_CONFIG.mainDb.csvUrl.trim();
  const hasLog = SHEET_CONFIG.logMaterial.csvUrl && SHEET_CONFIG.logMaterial.csvUrl.trim();
  if (!hasMain && !hasLog) return false;

  state.isSyncing = true;
  renderSyncStatus();

  try {
    if (hasMain) {
      const text = await fetchSheetCsv(SHEET_CONFIG.mainDb.csvUrl);
      const rows = parseCSV(text);
      const mapped = mapMainDbRows(rows);
      if (mapped.length) state.mainDb = mapped;
    }
    if (hasLog) {
      const text2 = await fetchSheetCsv(SHEET_CONFIG.logMaterial.csvUrl);
      const rows2 = parseCSV(text2);
      const mapped2 = mapLogMaterialRows(rows2);
      if (mapped2.length) state.logMaterial = mapped2;
    }
    state.usingLiveData = true;
    state.lastSync = new Date();
    state.isSyncing = false;
    return true;
  } catch (e) {
    console.error("Live data fetch failed, falling back to embedded snapshot.", e);
    state.isSyncing = false;
    return false;
  }
}

async function loadSnapshotData() {
  // Loads the local JSON snapshot files (data/main_db.json, data/log_material.json)
  // These act as the fallback / initial-load dataset before live Google Sheets sync kicks in.
  try {
    const [mainRes, logRes] = await Promise.all([
      fetch("data/main_db.json", { cache: "no-store" }),
      fetch("data/log_material.json", { cache: "no-store" }),
    ]);
    state.mainDb = mainRes.ok ? await mainRes.json() : [];
    state.logMaterial = logRes.ok ? await logRes.json() : [];
  } catch (e) {
    console.error("Failed to load local snapshot JSON files.", e);
    state.mainDb = [];
    state.logMaterial = [];
  }
}

async function initData() {
  // Start with local snapshot (instant render, works fully offline)
  await loadSnapshotData();
  state.lastSync = new Date();
  renderAll();

  // Then attempt live fetch from Google Sheets (silently no-ops if URLs not configured in SHEET_CONFIG)
  const ok = await loadLiveData();
  if (ok) renderAll();
  else renderSyncStatus();
}

function scheduleAutoRefresh() {
  const ms = (SHEET_CONFIG.autoRefreshMinutes || 5) * 60 * 1000;
  setInterval(async () => {
    const ok = await loadLiveData();
    if (ok) renderAll();
  }, ms);
}

// ---------- COMPUTED HELPERS ----------
function getFilteredBySelectedStatus(list) {
  if (!state.selectedStatus) return list;
  return list.filter((r) => r.status_network === state.selectedStatus);
}

function getPivotBreakdown(list, key) {
  const counts = {};
  list.forEach((r) => {
    const v = r[key] || "Tidak Diketahui";
    counts[v] = (counts[v] || 0) + 1;
  });
  return Object.entries(counts).sort((a, b) => b[1] - a[1]);
}

function applyTableFilters(list) {
  let out = list;
  if (state.selectedStatus) out = out.filter((r) => r.status_network === state.selectedStatus);
  if (state.selectedPivotValue) {
    out = out.filter((r) => r[state.pivotKey] === state.selectedPivotValue);
  }
  if (state.filterOperator !== "all") out = out.filter((r) => r.operator === state.filterOperator);
  if (state.filterKelolaan !== "all") out = out.filter((r) => r.kelolaan === state.filterKelolaan);
  if (state.filterArea !== "all") out = out.filter((r) => r.area_kota === state.filterArea);
  if (state.searchQuery.trim()) {
    const q = state.searchQuery.trim().toLowerCase();
    out = out.filter((r) =>
      (r.tid_mesin || "").toLowerCase().includes(q) ||
      (r.tid_module || "").toLowerCase().includes(q) ||
      (r.lokasi || "").toLowerCase().includes(q) ||
      (r.gsm_no || "").toLowerCase().includes(q) ||
      (r.city || "").toLowerCase().includes(q)
    );
  }
  return out;
}

// ---------- RENDER: TOPBAR / SYNC ----------
function renderSyncStatus() {
  const el = document.getElementById("syncPill");
  if (!el) return;
  const dot = el.querySelector(".sync-dot");
  const label = el.querySelector(".sync-label");
  if (state.isSyncing) {
    dot.classList.add("syncing");
    label.textContent = "Menyinkronkan…";
  } else {
    dot.classList.remove("syncing");
    const timeStr = state.lastSync
      ? state.lastSync.toLocaleTimeString("id-ID", { hour: "2-digit", minute: "2-digit" })
      : "—";
    const sourceLabel = state.usingLiveData ? "Live dari Sheet" : "Data snapshot";
    label.textContent = `${sourceLabel} · ${timeStr}`;
  }
  const refreshBtn = document.getElementById("refreshBtn");
  if (refreshBtn) refreshBtn.classList.toggle("spinning", state.isSyncing);
}

// ---------- RENDER: MAIN TABS ----------
function renderMainTabs() {
  document.querySelectorAll(".main-tab").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.tab === state.activeMainTab);
  });
  document.getElementById("alarmTabPanel").style.display = state.activeMainTab === "alarm" ? "" : "none";
  document.getElementById("materialTabPanel").style.display = state.activeMainTab === "material" ? "" : "none";
}

// ---------- RENDER: HERO STATUS CARDS ----------
function signalGridSvg(seed, color, density) {
  // small decorative dot grid, deterministic-ish pattern
  let dots = "";
  const cols = 6, rowsN = 8;
  let i = 0;
  for (let c = 0; c < cols; c++) {
    for (let r = 0; r < rowsN; r++) {
      i++;
      const on = ((seed + c * 3 + r * 7) % 10) < density;
      if (!on) continue;
      const x = 8 + c * 16;
      const y = 6 + r * 14;
      dots += `<circle cx="${x}" cy="${y}" r="2.2" fill="${color}" opacity="${0.25 + ((i % 5) * 0.1)}"/>`;
    }
  }
  return `<svg class="signal-grid-bg" viewBox="0 0 110 120" preserveAspectRatio="xMaxYMid meet">${dots}</svg>`;
}

function renderHeroCards() {
  const list = state.mainDb;
  const total = list.length;
  const online = list.filter((r) => r.status_network === "CONNECTED").length;
  const offline = list.filter((r) => r.status_network === "OFFLINE").length;
  const pct = total ? Math.round((online / total) * 100) : 0;

  const container = document.getElementById("heroGrid");
  container.innerHTML = `
    <button class="status-card status-card-total ${state.selectedStatus === null ? "selected" : ""}" data-status="null">
      ${signalGridSvg(3, "var(--signal-info)", 6)}
      <div class="status-card-label"><span class="dot"></span> Total Mesin</div>
      <div class="status-card-value">${total}<span class="unit">unit</span></div>
      <div class="status-card-sub">Terpasang di seluruh wilayah</div>
      <div class="status-card-expand-hint">Lihat semua →</div>
    </button>

    <button class="status-card status-card-online ${state.selectedStatus === "CONNECTED" ? "selected" : ""}" data-status="CONNECTED">
      ${signalGridSvg(1, "var(--signal-online)", 8)}
      <div class="status-card-label"><span class="dot"></span> Online</div>
      <div class="status-card-value">${online}<span class="unit">unit</span></div>
      <div class="status-card-sub"><strong>${pct}%</strong> dari total mesin</div>
      <div class="status-card-expand-hint">Breakdown →</div>
    </button>

    <button class="status-card status-card-offline ${state.selectedStatus === "OFFLINE" ? "selected" : ""}" data-status="OFFLINE">
      ${signalGridSvg(5, "var(--signal-offline)", 7)}
      <div class="status-card-label"><span class="dot"></span> Offline</div>
      <div class="status-card-value">${offline}<span class="unit">unit</span></div>
      <div class="status-card-sub">Butuh perhatian tim FSE</div>
      <div class="status-card-expand-hint">Breakdown →</div>
    </button>

    <div class="status-card status-card-ratio" style="cursor:default;">
      <div class="status-card-label"><span class="dot"></span> Rasio Uptime</div>
      <div class="status-card-value">${pct}<span class="unit">%</span></div>
      <div class="ratio-bar"><div class="ratio-bar-fill" style="width:${pct}%"></div></div>
    </div>
  `;

  container.querySelectorAll(".status-card[data-status]").forEach((card) => {
    card.addEventListener("click", () => {
      const val = card.dataset.status === "null" ? null : card.dataset.status;
      if (state.selectedStatus === val && val !== null) {
        // clicking same card again collapses drilldown
        state.selectedStatus = null;
      } else {
        state.selectedStatus = val;
      }
      state.selectedPivotValue = null;
      renderHeroCards();
      renderDrilldown();
      renderTable();
    });
  });
}

// ---------- RENDER: DRILLDOWN BREAKDOWN ----------
const PIVOT_LABELS = {
  operator: "Operator GSM",
  area_kota: "Area",
  kelolaan: "Kelolaan Mesin",
};

function renderDrilldown() {
  const panel = document.getElementById("drilldownPanel");
  if (!state.selectedStatus) {
    panel.style.display = "none";
    panel.innerHTML = "";
    return;
  }
  panel.style.display = "";

  const base = getFilteredBySelectedStatus(state.mainDb);
  const statusLabel = state.selectedStatus === "CONNECTED" ? "Online" : "Offline";
  const statusColor = state.selectedStatus === "CONNECTED" ? "var(--signal-online)" : "var(--signal-offline)";

  let html = `
    <div class="drilldown-header">
      <div class="drilldown-title">
        <span class="dot" style="background:${statusColor}; box-shadow:0 0 8px ${statusColor};"></span>
        Breakdown mesin ${statusLabel} <span style="color:var(--text-tertiary); font-weight:500;">(${base.length} unit)</span>
      </div>
      <div class="breadcrumb">
        ${state.selectedPivotValue ? `
          <button id="clearPivotBtn">${statusLabel}</button>
          <span>/</span>
          <span style="color:var(--text-secondary)">${escapeHtml(state.selectedPivotValue)}</span>
        ` : `<span>Pilih kategori untuk melihat rincian</span>`}
      </div>
    </div>
    <div class="pivot-tabs">
      ${Object.entries(PIVOT_LABELS).map(([key, label]) => `
        <button class="pivot-tab ${state.pivotKey === key ? "active" : ""}" data-pivot="${key}">${label}</button>
      `).join("")}
    </div>
    <div class="breakdown-grid" id="breakdownGrid"></div>
  `;
  panel.innerHTML = html;

  // pivot tab clicks
  panel.querySelectorAll(".pivot-tab").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.pivotKey = btn.dataset.pivot;
      state.selectedPivotValue = null;
      renderDrilldown();
      renderTable();
    });
  });

  const clearBtn = panel.querySelector("#clearPivotBtn");
  if (clearBtn) {
    clearBtn.addEventListener("click", () => {
      state.selectedPivotValue = null;
      renderDrilldown();
      renderTable();
    });
  }

  // breakdown chips
  const breakdown = getPivotBreakdown(base, state.pivotKey);
  const maxCount = breakdown.length ? breakdown[0][1] : 1;
  const grid = panel.querySelector("#breakdownGrid");
  grid.innerHTML = breakdown.map(([value, count]) => {
    const pct = Math.round((count / base.length) * 100);
    const barPct = Math.round((count / maxCount) * 100);
    let swatch = "";
    let barColor = statusColor;
    if (state.pivotKey === "operator") {
      swatch = `<span class="operator-swatch" style="background:${operatorColor(value)}"></span>`;
      barColor = operatorColor(value);
    }
    return `
      <button class="breakdown-chip" data-pivot-value="${escapeHtml(value)}">
        <div class="breakdown-chip-label">${swatch}${escapeHtml(value)}</div>
        <div class="breakdown-chip-value">${count} <span style="font-size:12px;color:var(--text-tertiary);font-weight:500;">(${pct}%)</span></div>
        <div class="breakdown-chip-bar"><div class="breakdown-chip-bar-fill" style="width:${barPct}%; background:${barColor};"></div></div>
      </button>
    `;
  }).join("");

  grid.querySelectorAll(".breakdown-chip").forEach((chip) => {
    chip.addEventListener("click", () => {
      const v = chip.dataset.pivotValue;
      state.selectedPivotValue = state.selectedPivotValue === v ? null : v;
      renderDrilldown();
      renderTable();
      document.getElementById("tablePanelAnchor").scrollIntoView({ behavior: "smooth", block: "start" });
    });
  });
}

// ---------- RENDER: TABLE TOOLBAR (filter dropdown population) ----------
function uniqueSorted(list, key) {
  return [...new Set(list.map((r) => r[key]).filter(Boolean))].sort();
}

function renderTableToolbar() {
  const opSelect = document.getElementById("filterOperator");
  const kelSelect = document.getElementById("filterKelolaan");
  const areaSelect = document.getElementById("filterArea");

  const ops = uniqueSorted(state.mainDb, "operator");
  const kels = uniqueSorted(state.mainDb, "kelolaan");
  const areas = uniqueSorted(state.mainDb, "area_kota");

  opSelect.innerHTML = `<option value="all">Semua Operator</option>` + ops.map((o) => `<option value="${escapeHtml(o)}">${escapeHtml(o)}</option>`).join("");
  kelSelect.innerHTML = `<option value="all">Semua Kelolaan</option>` + kels.map((o) => `<option value="${escapeHtml(o)}">${escapeHtml(o)}</option>`).join("");
  areaSelect.innerHTML = `<option value="all">Semua Area</option>` + areas.map((o) => `<option value="${escapeHtml(o)}">${escapeHtml(o)}</option>`).join("");

  opSelect.value = state.filterOperator;
  kelSelect.value = state.filterKelolaan;
  areaSelect.value = state.filterArea;
}

// ---------- RENDER: TABLE ----------
function renderTable() {
  const filtered = applyTableFilters(state.mainDb);
  const countEl = document.getElementById("tableCount");
  countEl.textContent = `${filtered.length} / ${state.mainDb.length} mesin`;

  const tbody = document.getElementById("tableBody");

  if (!filtered.length) {
    tbody.innerHTML = `<tr><td colspan="9"><div class="empty-state">Tidak ada mesin yang cocok dengan filter ini. Coba ubah pencarian atau reset filter.</div></td></tr>`;
    return;
  }

  // Cap rendering for performance; show first 400 rows, rest accessible via search narrowing.
  const RENDER_CAP = 400;
  const rows = filtered.slice(0, RENDER_CAP);

  tbody.innerHTML = rows.map((r, i) => {
    const isOnline = r.status_network === "CONNECTED";
    return `
      <tr data-row-index="${i}">
        <td class="mono">${escapeHtml(r.tid_mesin)}</td>
        <td>${escapeHtml(r.lokasi)}</td>
        <td class="mono">${escapeHtml(r.tid_module)}</td>
        <td class="mono">${escapeHtml(r.gsm_no)}</td>
        <td><span class="operator-swatch" style="background:${operatorColor(r.operator)}; display:inline-block; margin-right:6px;"></span>${escapeHtml(r.operator)}</td>
        <td>${escapeHtml(r.area_kota)}</td>
        <td><span class="status-pill ${isOnline ? "online" : "offline"}"><span class="dot"></span>${isOnline ? "Online" : "Offline"}</span></td>
        <td>${escapeHtml(r.last_connected) || "—"}</td>
        <td><span class="kelolaan-tag ${r.kelolaan === "CITIUS" ? "citius" : r.kelolaan === "UG" ? "ug" : ""}">${escapeHtml(r.kelolaan)}</span></td>
      </tr>
    `;
  }).join("") + (filtered.length > RENDER_CAP ? `
    <tr><td colspan="9"><div class="empty-state">Menampilkan ${RENDER_CAP} dari ${filtered.length} hasil. Persempit pencarian untuk melihat lebih spesifik.</div></td></tr>
  ` : "");

  tbody.querySelectorAll("tr[data-row-index]").forEach((tr) => {
    tr.addEventListener("click", () => {
      const idx = parseInt(tr.dataset.rowIndex, 10);
      openMachineModal(rows[idx]);
    });
  });
}

// ---------- MODAL ----------
function openMachineModal(machine) {
  state.modalMachine = machine;
  renderModal();
}

function closeMachineModal() {
  state.modalMachine = null;
  renderModal();
}

function renderModal() {
  const root = document.getElementById("modalRoot");
  if (!state.modalMachine) {
    root.innerHTML = "";
    return;
  }
  const m = state.modalMachine;
  const isOnline = m.status_network === "CONNECTED";
  const lastConnDate = relativeTimeFromDDMMYYYY(m.last_connected);

  const fields = [
    ["TID Mesin", m.tid_mesin, true],
    ["TID Module", m.tid_module, true],
    ["Lokasi Mesin", m.lokasi, false],
    ["GSM Number", m.gsm_no, true],
    ["Operator", m.operator, false],
    ["Area", m.area_kota, false],
    ["Provinsi", m.province, false],
    ["Kota", m.city, false],
    ["Kelolaan", m.kelolaan, false],
    ["Last Connected", m.last_connected ? `${m.last_connected}${lastConnDate ? " · " + formatRelative(lastConnDate) : ""}` : "—", false],
    ["Status Tiket", m.status_tiket || "—", false],
    ["Kategori Issue", m.kategori_issue || "—", false],
  ];

  root.innerHTML = `
    <div class="modal-overlay" id="modalOverlay">
      <div class="modal-card" role="dialog" aria-modal="true" aria-labelledby="modalTitle">
        <div class="modal-header">
          <div>
            <div class="modal-title" id="modalTitle">${escapeHtml(m.tid_mesin)}</div>
            <div class="modal-sub">${escapeHtml(m.lokasi)}</div>
          </div>
          <button class="icon-btn" id="modalCloseBtn" aria-label="Tutup">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M18 6L6 18M6 6l12 12"/></svg>
          </button>
        </div>
        <span class="status-pill ${isOnline ? "online" : "offline"}" style="font-size:12px; padding:6px 12px;">
          <span class="dot"></span>${isOnline ? "ONLINE" : "OFFLINE"}
        </span>
        <div class="modal-grid">
          ${fields.map(([label, value, mono]) => `
            <div>
              <div class="modal-field-label">${label}</div>
              <div class="modal-field-value ${mono ? "mono" : ""}">${escapeHtml(value) || "—"}</div>
            </div>
          `).join("")}
        </div>
      </div>
    </div>
  `;

  document.getElementById("modalOverlay").addEventListener("click", (e) => {
    if (e.target.id === "modalOverlay") closeMachineModal();
  });
  document.getElementById("modalCloseBtn").addEventListener("click", closeMachineModal);

  document.addEventListener("keydown", escCloseModalOnce);
}

function escCloseModalOnce(e) {
  if (e.key === "Escape") {
    closeMachineModal();
    document.removeEventListener("keydown", escCloseModalOnce);
  }
}

// ---------- MATERIAL TAB ----------
function renderMaterialTab() {
  const list = state.logMaterial;
  const masuk = list.filter((r) => /diterima/i.test(r.jenis_log)).length;
  const keluar = list.filter((r) => /dikirim/i.test(r.jenis_log)).length;
  const goodCount = list.filter((r) => /good/i.test(r.kondisi)).length;
  const badCount = list.filter((r) => /bad/i.test(r.kondisi)).length;

  const summaryEl = document.getElementById("materialSummaryGrid");
  summaryEl.innerHTML = `
    <div class="mini-stat">
      <div class="mini-stat-label">Total Log</div>
      <div class="mini-stat-value" style="color:var(--signal-info)">${list.length}</div>
    </div>
    <div class="mini-stat">
      <div class="mini-stat-label">Diterima FSE</div>
      <div class="mini-stat-value" style="color:var(--signal-online)">${masuk}</div>
    </div>
    <div class="mini-stat">
      <div class="mini-stat-label">Dikirim ke FSE</div>
      <div class="mini-stat-value" style="color:var(--signal-warn)">${keluar}</div>
    </div>
    <div class="mini-stat">
      <div class="mini-stat-label">Kondisi Baik / Rusak</div>
      <div class="mini-stat-value"><span style="color:var(--signal-online)">${goodCount}</span> <span style="color:var(--text-tertiary); font-size:14px;">/</span> <span style="color:var(--signal-offline)">${badCount}</span></div>
    </div>
  `;

  const timelineEl = document.getElementById("materialTimeline");
  if (!list.length) {
    timelineEl.innerHTML = `<div class="empty-state">Belum ada data log material.</div>`;
    return;
  }

  // newest first if parseable, else keep order
  const sorted = [...list]; // keep as-is (sheet order), most logs already roughly chronological

  timelineEl.innerHTML = sorted.map((r) => {
    const isIn = /diterima/i.test(r.jenis_log);
    const color = isIn ? "var(--signal-online)" : "var(--signal-info)";
    return `
      <div class="timeline-row">
        <div class="timeline-date-col">${escapeHtml(r.tanggal) || "—"}</div>
        <div class="timeline-line-col"><div class="node" style="background:${color}"></div></div>
        <div class="timeline-content-col">
          <div class="material-row-title">${escapeHtml(r.type_material || r.type_simcard || r.type_modul || "Material")} ${r.tid_modul && r.tid_modul !== "-" ? `<span class="mono" style="font-weight:500; color:var(--text-tertiary); font-size:12px;">· ${escapeHtml(r.tid_modul)}</span>` : ""}</div>
          <div class="material-row-meta">
            <span class="jenis-log-pill ${isIn ? "in" : "out"}">${escapeHtml(r.jenis_log || "—")}</span>
            <span>👤 ${escapeHtml(r.nama_fse) || "—"}</span>
            ${r.site ? `<span>📍 ${escapeHtml(r.site)}</span>` : ""}
            ${r.kondisi ? `<span>${/bad/i.test(r.kondisi) ? "🔴" : "🟢"} ${escapeHtml(r.kondisi)}</span>` : ""}
          </div>
          ${r.remark ? `<div style="margin-top:4px; font-size:12px; color:var(--text-tertiary);">${escapeHtml(r.remark)}</div>` : ""}
        </div>
      </div>
    `;
  }).join("");
}

// ---------- THEME ----------
function applyTheme() {
  document.documentElement.setAttribute("data-theme", state.theme === "light" ? "light" : "dark");
  const icon = document.getElementById("themeIcon");
  if (icon) {
    icon.innerHTML = state.theme === "light"
      ? `<path d="M12 3v1m0 16v1m9-9h-1M4 12H3m15.36 6.36l-.7-.7M6.34 6.34l-.7-.7m12.02 0l-.7.7M6.34 17.66l-.7.7M12 7a5 5 0 100 10 5 5 0 000-10z" stroke="currentColor" stroke-width="2" fill="none" stroke-linecap="round"/>`
      : `<path d="M21 12.79A9 9 0 1111.21 3 7 7 0 0021 12.79z" fill="currentColor"/>`;
  }
}

function toggleTheme() {
  state.theme = state.theme === "dark" ? "light" : "dark";
  applyTheme();
}

// ---------- WIRE UP STATIC EVENTS ----------
function wireEvents() {
  document.querySelectorAll(".main-tab").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.activeMainTab = btn.dataset.tab;
      renderMainTabs();
    });
  });

  document.getElementById("themeToggleBtn").addEventListener("click", toggleTheme);

  document.getElementById("refreshBtn").addEventListener("click", async () => {
    const ok = await loadLiveData();
    renderAll();
    if (!ok) renderSyncStatus();
  });

  const searchInput = document.getElementById("searchInput");
  searchInput.addEventListener("input", debounce((e) => {
    state.searchQuery = e.target.value;
    renderTable();
  }, 200));

  document.getElementById("filterOperator").addEventListener("change", (e) => {
    state.filterOperator = e.target.value;
    renderTable();
  });
  document.getElementById("filterKelolaan").addEventListener("change", (e) => {
    state.filterKelolaan = e.target.value;
    renderTable();
  });
  document.getElementById("filterArea").addEventListener("change", (e) => {
    state.filterArea = e.target.value;
    renderTable();
  });

  document.getElementById("resetFiltersBtn").addEventListener("click", () => {
    state.searchQuery = "";
    state.filterOperator = "all";
    state.filterKelolaan = "all";
    state.filterArea = "all";
    state.selectedPivotValue = null;
    searchInput.value = "";
    renderTableToolbar();
    renderTable();
    renderDrilldown();
  });
}

// ---------- RENDER ALL ----------
function renderAll() {
  renderSyncStatus();
  renderMainTabs();
  renderHeroCards();
  renderDrilldown();
  renderTableToolbar();
  renderTable();
  renderMaterialTab();
}

// ---------- INIT ----------
document.addEventListener("DOMContentLoaded", () => {
  applyTheme();
  wireEvents();
  initData();
  scheduleAutoRefresh();
});
