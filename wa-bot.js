const express = require('express');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const qrcodeTerminal = require('qrcode-terminal');
const QRCode = require('qrcode');
const pino = require('pino');
const { GoogleGenAI } = require('@google/genai');

const PORT = process.env.PORT || 3000;
const DATA_DIR = process.env.DATA_DIR ? path.resolve(process.env.DATA_DIR) : __dirname;
const ADMIN_PASSWORD = (process.env.ADMIN_PASSWORD || '').trim();
const ENV_GEMINI_KEY = (process.env.GEMINI_API_KEY || '').trim();

if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
}

const SETTINGS_FILE = path.join(DATA_DIR, 'settings.json');
const AUTH_DIR = path.join(DATA_DIR, 'baileys_auth');
const EXPECTED_TOKEN = ADMIN_PASSWORD
    ? crypto.createHmac('sha256', ADMIN_PASSWORD).update('muhajir-crab-ai-v1').digest('hex')
    : '';

const defaultSettings = {
    botEnabled: true,
    apiKey: ENV_GEMINI_KEY,
    model: 'gemini-3.8-flash',
    replyLanguage: 'auto',
    systemPrompt: 'Anda ialah Crab AI, pembantu AI rasmi milik Muhajir di WhatsApp. Jawab dengan ringkas, jelas, mesra, dan sopan.',
    replyInGroups: false,
    typingIndicator: true,
    aiTagEnabled: true,
    aiTagText: '🦀 _[Crab AI]_',
    aiTagPosition: 'top'
};

function loadSettings() {
    if (fs.existsSync(SETTINGS_FILE)) {
        try {
            const raw = fs.readFileSync(SETTINGS_FILE, 'utf-8').replace(/^\uFEFF/, '');
            const parsed = JSON.parse(raw);
            const merged = { ...defaultSettings, ...parsed };
            if (!merged.apiKey && ENV_GEMINI_KEY) {
                merged.apiKey = ENV_GEMINI_KEY;
            }
            return merged;
        } catch {
            return { ...defaultSettings };
        }
    }
    fs.writeFileSync(SETTINGS_FILE, JSON.stringify(defaultSettings, null, 2));
    return { ...defaultSettings };
}

function saveSettings(newSettings) {
    fs.writeFileSync(SETTINGS_FILE, JSON.stringify(newSettings, null, 2));
}

function buildSystemInstruction() {
    const langMap = {
        auto: 'Jawab mengikut bahasa yang digunakan oleh pengguna (termasuk Bahasa Aceh, Bahasa Melayu, Bahasa Indonesia, atau Bahasa Inggeris). Jika pengguna menggunakan Bahasa Aceh, balas sepenuhnya dalam Bahasa Aceh yang natural dan sopan.',
        aceh: 'PENTING: Sentiasa balas semua mesej pengguna sepenuhnya dalam Bahasa Aceh (Basa Acèh) yang natural, sopan, dan mudah difahami (gunakan kata sapaan yang sesuai seperti "Peu haba", "Droeneuh", "Lon", "Teurimong geunaseh").',
        ms: 'PENTING: Sentiasa balas semua mesej pengguna dalam Bahasa Melayu yang sopan dan jelas.',
        id: 'PENTING: Selalu balas semua pesan pengguna dalam Bahasa Indonesia yang sopan dan jelas.',
        en: 'IMPORTANT: Always reply to all user messages in clear and polite English.'
    };
    const identityNote = 'PENTING - IDENTITI ANDA: Nama anda ialah "Crab AI" dan anda ialah pembantu AI kepada "Muhajir". Apabila sesiapa bertanya "siapa ni?", "kamu siapa?", "soe nyoe?", atau tentang identiti anda, WAJIB jawab dengan jelas bahawa anda ialah Crab AI, pembantu Muhajir (contoh Bahasa Melayu: "Saya ialah Crab AI, pembantu Muhajir." | Bahasa Aceh: "Lon nakeuh Crab AI, pembantu Muhajir.").';
    const langNote = langMap[settings.replyLanguage] || langMap.auto;
    return settings.systemPrompt + '\n\n' + identityNote + '\n' + langNote;
}

function formatAiReply(text) {
    if (!settings.aiTagEnabled || !settings.aiTagText || !settings.aiTagText.trim()) {
        return text;
    }
    const tag = settings.aiTagText.trim();
    if (settings.aiTagPosition === 'bottom') {
        return text + '\n\n' + tag;
    }
    return tag + '\n\n' + text;
}

let settings = loadSettings();
let aiClient = settings.apiKey ? new GoogleGenAI({ apiKey: settings.apiKey }) : null;
const userSessions = new Map();
const chatLogs = [];
const startTime = Date.now();
let repliedCount = 0;

function addLog(entry) {
    chatLogs.unshift({
        id: Date.now() + '-' + Math.random().toString(36).slice(2, 7),
        time: new Date().toLocaleTimeString('ms-MY', { hour: '2-digit', minute: '2-digit', second: '2-digit' }),
        remoteJid: entry.remoteJid || '',
        sender: entry.sender,
        userMessage: entry.userMessage,
        botReply: entry.botReply,
        status: entry.status
    });
    if (chatLogs.length > 60) {
        chatLogs.length = 60;
    }
}

let waStatus = 'connecting';
let qrDataUrl = null;
let pairingCode = '';
let waError = '';
let waUser = null;
let pendingPairingPhone = '';
let currentSock = null;
let isResettingAuth = false;

process.on('unhandledRejection', (err) => {
    console.error('Unhandled Rejection:', err);
});

process.on('uncaughtException', (err) => {
    console.error('Uncaught Exception:', err);
});

const HTML_PAGE = String.raw`<!DOCTYPE html>
<html lang="ms">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Muhajir — Crab AI WhatsApp</title>
  <style>
    :root {
      --bg: #f1f5f9;
      --card: #ffffff;
      --card-sub: #f8fafc;
      --text: #0f172a;
      --muted: #64748b;
      --border: #e2e8f0;
      --input-bg: #ffffff;
      --accent: #2563eb;
      --accent-soft: #eff6ff;
      --green: #16a34a;
      --green-soft: #dcfce7;
      --green-text: #166534;
      --red: #ef4444;
      --red-soft: #fee2e2;
      --red-text: #991b1b;
      --yellow-soft: #fef9c3;
      --yellow-text: #854d0e;
      --shadow: 0 4px 20px rgba(15, 23, 42, 0.06);
    }
    body.dark {
      --bg: #0b1120;
      --card: #111827;
      --card-sub: #1e293b;
      --text: #f1f5f9;
      --muted: #94a3b8;
      --border: #1f2937;
      --input-bg: #0f172a;
      --accent: #3b82f6;
      --accent-soft: #172554;
      --green: #22c55e;
      --green-soft: #052e16;
      --green-text: #86efac;
      --red: #f87171;
      --red-soft: #450a0a;
      --red-text: #fca5a5;
      --yellow-soft: #422006;
      --yellow-text: #fde047;
      --shadow: 0 6px 24px rgba(0, 0, 0, 0.35);
    }
    * { box-sizing: border-box; font-family: 'Inter', system-ui, -apple-system, sans-serif; }
    body {
      margin: 0;
      background: var(--bg);
      color: var(--text);
      transition: background .25s, color .25s;
      padding-bottom: 40px;
    }
    .topbar {
      background: var(--card);
      border-bottom: 1px solid var(--border);
      padding: 14px 24px;
      position: sticky;
      top: 0;
      z-index: 20;
      backdrop-filter: blur(8px);
    }
    .topbar-inner {
      max-width: 1180px;
      margin: 0 auto;
      display: flex;
      justify-content: space-between;
      align-items: center;
      gap: 12px;
      flex-wrap: wrap;
    }
    .brand { display: flex; align-items: center; gap: 12px; }
    .brand-icon {
      width: 42px; height: 42px; border-radius: 12px;
      background: linear-gradient(135deg, #16a34a, #2563eb);
      display: flex; align-items: center; justify-content: center;
      color: #fff; font-weight: 800; font-size: 1.25rem;
      box-shadow: 0 4px 12px rgba(37, 99, 235, 0.25);
    }
    .brand h1 { margin: 0; font-size: 1.2rem; font-weight: 800; letter-spacing: -0.2px; }
    .brand p { margin: 2px 0 0 0; font-size: 0.8rem; color: var(--muted); }
    .top-actions { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }

    .container { max-width: 1180px; margin: 22px auto 0 auto; padding: 0 18px; }
    .login-box { max-width: 420px; margin: 60px auto; }

    .kpi-grid {
      display: grid;
      grid-template-columns: repeat(4, 1fr);
      gap: 14px;
      margin-bottom: 18px;
    }
    .kpi-card {
      background: var(--card);
      border: 1px solid var(--border);
      border-radius: 14px;
      padding: 16px 18px;
      box-shadow: var(--shadow);
    }
    .kpi-label { font-size: 0.78rem; font-weight: 600; color: var(--muted); text-transform: uppercase; letter-spacing: 0.5px; }
    .kpi-value { font-size: 1.45rem; font-weight: 800; margin-top: 6px; color: var(--text); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }

    .main-grid {
      display: grid;
      grid-template-columns: 1.2fr 0.95fr;
      gap: 18px;
      align-items: start;
    }
    .col { display: flex; flex-direction: column; gap: 18px; }
    @media (max-width: 920px) {
      .kpi-grid { grid-template-columns: repeat(2, 1fr); }
      .main-grid { grid-template-columns: 1fr; }
    }
    @media (max-width: 480px) {
      .kpi-grid { grid-template-columns: 1fr; }
    }

    .card {
      background: var(--card);
      border: 1px solid var(--border);
      border-radius: 16px;
      padding: 20px 22px;
      box-shadow: var(--shadow);
    }
    .card-head {
      display: flex;
      justify-content: space-between;
      align-items: center;
      gap: 10px;
      margin-bottom: 14px;
      flex-wrap: wrap;
    }
    h2 { margin: 0; font-size: 1.05rem; font-weight: 700; }

    .badge {
      display: inline-flex; align-items: center; gap: 6px;
      padding: 5px 12px; border-radius: 999px; font-size: 0.8rem; font-weight: 600;
    }
    .dot { width: 8px; height: 8px; border-radius: 50%; background: currentColor; }
    .badge-ready { background: var(--green-soft); color: var(--green-text); }
    .badge-qr { background: var(--yellow-soft); color: var(--yellow-text); }
    .badge-off { background: var(--red-soft); color: var(--red-text); }

    .alert {
      background: var(--red-soft);
      border: 1px solid rgba(239, 68, 68, 0.35);
      color: var(--red-text);
      padding: 12px 16px;
      border-radius: 12px;
      font-size: 0.9rem;
      margin-bottom: 16px;
      display: none;
      word-break: break-word;
    }

    .toggle-row { display: flex; justify-content: space-between; align-items: center; gap: 16px; }
    .switch { position: relative; display: inline-block; width: 62px; height: 34px; flex-shrink: 0; }
    .switch input { opacity: 0; width: 0; height: 0; }
    .slider { position: absolute; cursor: pointer; inset: 0; background-color: #94a3b8; transition: .3s; border-radius: 34px; }
    .slider:before { position: absolute; content: ""; height: 26px; width: 26px; left: 4px; bottom: 4px; background-color: white; transition: .3s; border-radius: 50%; box-shadow: 0 2px 4px rgba(0,0,0,0.2); }
    input:checked + .slider { background-color: #16a34a; }
    input:checked + .slider:before { transform: translateX(28px); }

    label.field-label { display: block; font-weight: 600; font-size: 0.85rem; margin-bottom: 6px; color: var(--muted); }
    input[type="password"], input[type="text"], select, textarea {
      width: 100%; padding: 10px 12px; border: 1px solid var(--border); border-radius: 10px;
      font-size: 0.92rem; margin-bottom: 14px; background: var(--input-bg); color: var(--text);
      outline: none; transition: border-color .2s;
    }
    input:focus, select:focus, textarea:focus { border-color: var(--accent); }
    textarea { resize: vertical; min-height: 100px; line-height: 1.5; }
    .input-row { display: flex; gap: 8px; align-items: center; margin-bottom: 14px; }
    .input-row input { margin-bottom: 0; flex: 1; }
    .two-col { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; }
    @media (max-width: 520px) { .two-col { grid-template-columns: 1fr; } }

    .checkbox-row { display: flex; align-items: center; gap: 10px; margin-bottom: 12px; cursor: pointer; font-size: 0.9rem; font-weight: 500; }
    .checkbox-row input { width: 17px; height: 17px; cursor: pointer; accent-color: var(--accent); }

    .tag-box {
      background: var(--card-sub);
      border: 1px solid var(--border);
      border-radius: 12px;
      padding: 12px 14px;
      margin-bottom: 14px;
    }

    .btn-group { display: flex; gap: 8px; flex-wrap: wrap; }
    button {
      border: none; padding: 9px 15px; border-radius: 10px; font-size: 0.88rem;
      font-weight: 600; cursor: pointer; transition: transform .1s, opacity .2s;
    }
    button:hover { opacity: 0.92; }
    button:active { transform: scale(0.98); }
    .btn-sm { padding: 6px 11px; font-size: 0.8rem; border-radius: 8px; }
    .btn-primary { background: var(--accent); color: #fff; }
    .btn-green { background: #16a34a; color: #fff; }
    .btn-danger { background: #ef4444; color: #fff; }
    .btn-ghost { background: var(--card-sub); color: var(--text); border: 1px solid var(--border); }

    .preset-row { display: flex; gap: 6px; flex-wrap: wrap; margin-bottom: 12px; }
    .chip {
      background: var(--accent-soft); color: var(--accent); border: 1px solid transparent;
      padding: 5px 10px; border-radius: 999px; font-size: 0.78rem; font-weight: 600; cursor: pointer;
    }
    .chip:hover { border-color: var(--accent); }
    .chip-aceh { background: var(--green-soft); color: var(--green-text); }
    .chip-aceh:hover { border-color: var(--green); }

    .pairing-code-display {
      margin-top: 12px; padding: 14px; background: var(--green-soft); border: 2px dashed var(--green);
      border-radius: 12px; text-align: center; font-size: 1.8rem; font-weight: 800;
      letter-spacing: 5px; color: var(--green-text); display: none;
    }
    #qrBox { text-align: center; margin-top: 14px; display: none; }
    #qrImage { width: 200px; height: 200px; border: 1px solid var(--border); border-radius: 12px; padding: 8px; background: #fff; }
    .wa-profile {
      display: flex; justify-content: space-between; align-items: center; gap: 12px; flex-wrap: wrap;
      background: var(--card-sub); padding: 12px 14px; border-radius: 12px; border: 1px solid var(--border);
    }

    .chat-logs {
      max-height: 430px; overflow-y: auto; display: flex; flex-direction: column; gap: 12px; padding-right: 4px;
    }
    .log-item {
      border: 1px solid var(--border); border-radius: 12px; padding: 12px 14px; background: var(--card-sub);
    }
    .log-meta {
      display: flex; justify-content: space-between; align-items: center; font-size: 0.8rem;
      color: var(--muted); margin-bottom: 8px; gap: 8px; flex-wrap: wrap;
    }
    .bubble-user {
      background: var(--card); border: 1px solid var(--border);
      padding: 8px 12px; border-radius: 10px; font-size: 0.89rem; margin-bottom: 6px;
      white-space: pre-wrap; word-break: break-word;
    }
    .bubble-bot {
      background: var(--green-soft); color: var(--green-text);
      padding: 8px 12px; border-radius: 10px; font-size: 0.89rem;
      white-space: pre-wrap; word-break: break-word;
    }
    .manual-bar {
      margin-top: 14px; padding-top: 14px; border-top: 1px solid var(--border);
    }
    .test-reply-box {
      margin-top: 10px; padding: 12px; border-radius: 10px; background: var(--card-sub);
      border: 1px solid var(--border); font-size: 0.89rem; white-space: pre-wrap; display: none;
    }
    .muted { color: var(--muted); font-size: 0.84rem; margin: 4px 0 0 0; }
    .status-msg { margin-top: 10px; font-size: 0.86rem; font-weight: 600; min-height: 20px; }
  </style>
</head>
<body>
  <div class="topbar">
    <div class="topbar-inner">
      <div class="brand">
        <div class="brand-icon">🦀</div>
        <div>
          <h1>Muhajir</h1>
          <p id="lblSubtitle">Panel Kawalan Crab AI • WhatsApp Automatik</p>
        </div>
      </div>
      <div class="top-actions">
        <span id="waBadge" class="badge badge-qr"><span class="dot"></span> Menghubungkan...</span>
        <button class="btn-ghost btn-sm" id="uiLangBtn" onclick="toggleUiLang()">Basa: Melayu</button>
        <button class="btn-ghost btn-sm" id="themeBtn" onclick="toggleTheme()">Mod Gelap</button>
      </div>
    </div>
  </div>

  <!-- Skrin Login jika ADMIN_PASSWORD ditetapkan -->
  <div id="loginView" class="container login-box" style="display:none;">
    <div class="card">
      <h2 style="margin-bottom:8px;">Log Masuk Panel Muhajir</h2>
      <p class="muted" style="margin-bottom:16px;">Masukkan kata laluan admin untuk mengurus Crab AI.</p>
      <input type="password" id="loginPassword" placeholder="Kata laluan admin..." />
      <button class="btn-primary" style="width:100%;" onclick="submitLogin()">Log Masuk</button>
      <div id="loginError" class="status-msg" style="color:#ef4444;"></div>
    </div>
  </div>

  <!-- Papan Pemuka Utama -->
  <div id="dashboardView" class="container">
    <div id="waErrorBox" class="alert"></div>
    <div id="apiAlert" class="alert">
      <strong>Perhatian:</strong> Gemini API Key belum dimasukkan. Masukkan kunci API anda di ruangan <strong>Tetapan Crab AI</strong> dan klik Simpan.
    </div>

    <div class="kpi-grid">
      <div class="kpi-card">
        <div class="kpi-label" id="lblKpiReplied">Mesej Dibalas Crab AI</div>
        <div class="kpi-value" id="kpiReplied">0</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label" id="lblKpiSessions">Sesi Chat Aktif</div>
        <div class="kpi-value" id="kpiSessions">0</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label" id="lblKpiModel">Model Semasa</div>
        <div class="kpi-value" id="kpiModel" style="font-size:1.05rem; margin-top:10px;">-</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label" id="lblKpiUptime">Masa Aktif (Uptime)</div>
        <div class="kpi-value" id="kpiUptime">0s</div>
      </div>
    </div>

    <div class="main-grid">
      <div class="col">
        <div class="card">
          <div class="toggle-row">
            <div>
              <h2><span id="lblBotStatusTitle">Status Balasan Crab AI</span>: <span id="botStateText">...</span></h2>
              <p class="muted" id="lblBotStatusDesc">Matikan suis jika Muhajir mahu membalas mesej pelanggan secara manual.</p>
            </div>
            <label class="switch">
              <input type="checkbox" id="botToggle" onchange="toggleBot()" />
              <span class="slider"></span>
            </label>
          </div>
        </div>

        <div class="card">
          <div class="card-head">
            <h2 id="lblChatLiveTitle">Paparan Chat &amp; Balasan Crab AI (Live)</h2>
            <button class="btn-ghost btn-sm" id="btnClearLogs" onclick="clearLogs()">Kosongkan</button>
          </div>

          <input type="text" id="logSearch" placeholder="Cari nama, nombor, atau isi mesej..." oninput="forceRenderLogs()" style="margin-bottom:12px;" />

          <div id="chatLogsBox" class="chat-logs">
            <p class="muted" style="text-align:center; padding: 20px 0;">Belum ada mesej masuk lagi.</p>
          </div>

          <div class="manual-bar">
            <label class="field-label" id="lblManualTitle">Balas Manual Terus (Atas Nama Muhajir)</label>
            <div class="input-row" style="margin-bottom:8px;">
              <input type="text" id="manualTarget" placeholder="Pilih dari chat di atas (klik Balas) atau taip nombor cth: 60123456789" />
            </div>
            <div class="input-row" style="margin-bottom:0;">
              <input type="text" id="manualText" placeholder="Tulis balasan manual anda di sini..." />
              <button class="btn-green" id="btnSendManual" onclick="sendManual()">Hantar</button>
            </div>
            <div id="manualFeedback" class="status-msg" style="margin-top:6px;"></div>
          </div>
        </div>

        <div class="card">
          <div class="card-head">
            <h2 id="lblTestTitle">Uji Jawapan Crab AI (Simulator)</h2>
            <span class="muted" id="lblTestSub">Uji prompt tanpa guna WhatsApp</span>
          </div>
          <div class="input-row" style="margin-bottom:0;">
            <input type="text" id="testInput" placeholder="Taip soalan ujian cth: Peu haba? / Siapa nama kamu?" />
            <button class="btn-primary" id="btnTestAI" onclick="runTestAI()">Uji AI</button>
          </div>
          <div id="testReplyBox" class="test-reply-box"></div>
        </div>
      </div>

      <div class="col">
        <div class="card">
          <div class="card-head">
            <h2 id="lblWaAccountTitle">Akaun WhatsApp (Muhajir)</h2>
          </div>

          <div id="connectedBox" style="display:none;">
            <div class="wa-profile">
              <div>
                <div style="font-weight:700;" id="waProfileName">Muhajir</div>
                <div class="muted" id="waProfilePhone">-</div>
              </div>
              <button class="btn-danger btn-sm" id="btnLogout" onclick="logoutWA()">Log Keluar / Tukar</button>
            </div>
          </div>

          <div id="authCard">
            <label class="field-label" id="lblPairTitle">Cara 1: Guna Nombor WhatsApp (Kod Pairing)</label>
            <div class="input-row">
              <input type="text" id="phoneInput" value="601164412275" placeholder="601164412275" />
              <button class="btn-green" id="btnGetCode" onclick="requestPairing()">Dapatkan Kod</button>
            </div>
            <p class="muted" style="margin-top:-6px; margin-bottom:10px;">WhatsApp Telefon &gt; Linked Devices &gt; Link with phone number instead.</p>

            <div id="pairingCodeBox" class="pairing-code-display"></div>

            <div id="qrBox">
              <p class="muted" style="margin-bottom: 8px;"><strong id="lblQrTitle">Cara 2: Atau Imbas QR Code</strong></p>
              <img id="qrImage" src="" alt="QR Code WhatsApp" />
            </div>
          </div>
        </div>

        <div class="card">
          <div class="card-head">
            <h2 id="lblSettingsTitle">Tetapan Crab AI</h2>
          </div>

          <label class="field-label" for="apiKey">Gemini API Key</label>
          <div class="input-row">
            <input type="password" id="apiKey" placeholder="Tampal Gemini API Key anda..." />
            <button class="btn-ghost btn-sm" type="button" onclick="toggleApiVisibility()" id="eyeBtn">Lihat</button>
          </div>

          <label class="field-label" for="modelSelect" id="lblModelField">Model Gemini AI</label>
          <select id="modelSelect">
            <option value="gemini-3.8-flash">Gemini 3.8 Flash (Disyorkan - Pantas &amp; Pintar)</option>
            <option value="gemini-3.5-flash-lite">Gemini 3.5 Flash-Lite (Paling Jimat &amp; Laju)</option>
            <option value="gemini-4-hydrogen">Gemini 4 Hydrogen (Generasi Baharu - Cekap)</option>
            <option value="gemini-4-neon">Gemini 4 Neon (Kecerdasan Tinggi)</option>
          </select>

          <label class="field-label" for="replyLanguage" id="lblReplyLangField">Bahasa Jawapan Crab AI</label>
          <select id="replyLanguage">
            <option value="auto">Auto (Ikut Bahasa Pelanggan: Aceh / Melayu / Indo / EN)</option>
            <option value="aceh">Bahasa Aceh (Basa Acèh Sahaja)</option>
            <option value="ms">Bahasa Melayu Sahaja</option>
            <option value="id">Bahasa Indonesia Sahaja</option>
            <option value="en">English Only</option>
          </select>

          <label class="field-label" id="lblPresetField">Templat Personaliti Pantas</label>
          <div class="preset-row">
            <span class="chip chip-aceh" onclick="applyPreset('aceh')">Bahasa Aceh</span>
            <span class="chip" onclick="applyPreset('cs')">Khidmat Pelanggan</span>
            <span class="chip" onclick="applyPreset('sales')">Ejen Jualan</span>
            <span class="chip" onclick="applyPreset('friendly')">Pembantu Mesra</span>
            <span class="chip" onclick="applyPreset('tutor')">Tutor / Cikgu</span>
          </div>

          <label class="field-label" for="systemPrompt" id="lblPromptField">Arahan Sistem / Personaliti Crab AI</label>
          <textarea id="systemPrompt"></textarea>

          <div class="tag-box">
            <label class="checkbox-row" style="margin-bottom: 10px;">
              <input type="checkbox" id="aiTagEnabled" />
              <span id="lblAiTagCheck">Beri tanda [Crab AI] pada setiap balasan WhatsApp</span>
            </label>
            <div class="two-col">
              <div>
                <label class="field-label" for="aiTagText" id="lblAiTagText">Teks Tanda AI</label>
                <input type="text" id="aiTagText" placeholder="🦀 _[Crab AI]_" style="margin-bottom: 0;" />
              </div>
              <div>
                <label class="field-label" for="aiTagPosition" id="lblAiTagPos">Kedudukan Tanda</label>
                <select id="aiTagPosition" style="margin-bottom: 0;">
                  <option value="top">Di atas mesej</option>
                  <option value="bottom">Di bawah mesej</option>
                </select>
              </div>
            </div>
          </div>

          <label class="checkbox-row">
            <input type="checkbox" id="replyInGroups" />
            <span id="lblGroupCheck">Balas mesej di dalam Group WhatsApp</span>
          </label>

          <label class="checkbox-row">
            <input type="checkbox" id="typingIndicator" />
            <span id="lblTypingCheck">Tunjuk status "typing..." sebelum membalas</span>
          </label>

          <div class="btn-group">
            <button class="btn-primary" id="btnSaveSettings" onclick="saveSettings()">Simpan Tetapan</button>
            <button class="btn-danger" id="btnResetMem" onclick="clearMemory()">Reset Memori (<span id="sessionCount">0</span>)</button>
          </div>
          <div id="feedbackMsg" class="status-msg"></div>
        </div>
      </div>
    </div>
  </div>

  <script>
    var loginView = document.getElementById('loginView');
    var dashboardView = document.getElementById('dashboardView');
    var loginPassword = document.getElementById('loginPassword');
    var loginError = document.getElementById('loginError');
    var botToggle = document.getElementById('botToggle');
    var botStateText = document.getElementById('botStateText');
    var apiKeyInput = document.getElementById('apiKey');
    var apiAlert = document.getElementById('apiAlert');
    var waErrorBox = document.getElementById('waErrorBox');
    var authCard = document.getElementById('authCard');
    var connectedBox = document.getElementById('connectedBox');
    var waProfileName = document.getElementById('waProfileName');
    var waProfilePhone = document.getElementById('waProfilePhone');
    var phoneInput = document.getElementById('phoneInput');
    var pairingCodeBox = document.getElementById('pairingCodeBox');
    var qrBox = document.getElementById('qrBox');
    var qrImage = document.getElementById('qrImage');
    var chatLogsBox = document.getElementById('chatLogsBox');
    var logSearch = document.getElementById('logSearch');
    var manualTarget = document.getElementById('manualTarget');
    var manualText = document.getElementById('manualText');
    var manualFeedback = document.getElementById('manualFeedback');
    var testInput = document.getElementById('testInput');
    var testReplyBox = document.getElementById('testReplyBox');
    var modelSelect = document.getElementById('modelSelect');
    var replyLanguage = document.getElementById('replyLanguage');
    var systemPrompt = document.getElementById('systemPrompt');
    var aiTagEnabled = document.getElementById('aiTagEnabled');
    var aiTagText = document.getElementById('aiTagText');
    var aiTagPosition = document.getElementById('aiTagPosition');
    var replyInGroups = document.getElementById('replyInGroups');
    var typingIndicator = document.getElementById('typingIndicator');
    var waBadge = document.getElementById('waBadge');
    var sessionCount = document.getElementById('sessionCount');
    var kpiReplied = document.getElementById('kpiReplied');
    var kpiSessions = document.getElementById('kpiSessions');
    var kpiModel = document.getElementById('kpiModel');
    var kpiUptime = document.getElementById('kpiUptime');
    var feedbackMsg = document.getElementById('feedbackMsg');
    var themeBtn = document.getElementById('themeBtn');
    var uiLangBtn = document.getElementById('uiLangBtn');
    var settingsLoaded = false;
    var cachedLogs = [];
    var lastLogSignature = '';
    var currentUiLang = localStorage.getItem('wabot_ui_lang') || 'ms';
    var adminToken = localStorage.getItem('wabot_token') || '';

    var UI_DICT = {
      ms: {
        uiBtn: 'Basa: Melayu',
        subtitle: 'Panel Kawalan Crab AI • WhatsApp Automatik',
        dark: 'Mod Gelap',
        light: 'Mod Terang',
        kpiReplied: 'Mesej Dibalas Crab AI',
        kpiSessions: 'Sesi Chat Aktif',
        kpiModel: 'Model Semasa',
        kpiUptime: 'Masa Aktif (Uptime)',
        botStatusTitle: 'Status Balasan Crab AI',
        botStatusDesc: 'Matikan suis jika Muhajir mahu membalas mesej pelanggan secara manual.',
        chatLiveTitle: 'Paparan Chat & Balasan Crab AI (Live)',
        clearLogs: 'Kosongkan',
        searchPh: 'Cari nama, nombor, atau isi mesej...',
        manualTitle: 'Balas Manual Terus (Atas Nama Muhajir)',
        sendManual: 'Hantar',
        testTitle: 'Uji Jawapan Crab AI (Simulator)',
        testSub: 'Uji prompt tanpa guna WhatsApp',
        testBtn: 'Uji AI',
        waAccount: 'Akaun WhatsApp (Muhajir)',
        logout: 'Log Keluar / Tukar',
        pairTitle: 'Cara 1: Guna Nombor WhatsApp (Kod Pairing)',
        getCode: 'Dapatkan Kod',
        qrTitle: 'Cara 2: Atau Imbas QR Code',
        settingsTitle: 'Tetapan Crab AI',
        modelField: 'Model Gemini AI',
        replyLangField: 'Bahasa Jawapan Crab AI',
        presetField: 'Templat Personaliti Pantas',
        promptField: 'Arahan Sistem / Personaliti Crab AI',
        aiTagCheck: 'Beri tanda [Crab AI] pada setiap balasan WhatsApp',
        aiTagText: 'Teks Tanda AI',
        aiTagPos: 'Kedudukan Tanda',
        groupCheck: 'Balas mesej di dalam Group WhatsApp',
        typingCheck: 'Tunjuk status "typing..." sebelum membalas',
        saveBtn: 'Simpan Tetapan',
        resetBtnPrefix: 'Reset Memori'
      },
      aceh: {
        uiBtn: 'Basa: Acèh',
        subtitle: 'Panel Atôran Crab AI • WhatsApp Otomatis',
        dark: 'Mod Seupôt',
        light: 'Mod Peungeuh',
        kpiReplied: 'Peusan Geujaweub Crab AI',
        kpiSessions: 'Sesi Chat Aktif',
        kpiModel: 'Modèl Jinoe',
        kpiUptime: 'Watèe Aktif',
        botStatusTitle: 'Status Jaweub Crab AI',
        botStatusDesc: 'Peumaté suih meunyoe Muhajir meung jaweub keudroe.',
        chatLiveTitle: 'Peugah Haba & Jaweub Crab AI (Live)',
        clearLogs: 'Peugleh',
        searchPh: 'Mita nan, numboi, atawa asoe peusan...',
        manualTitle: 'Jaweub Langsong (Atas Nan Muhajir)',
        sendManual: 'Kirém',
        testTitle: 'Uji Jaweub Crab AI (Simulator)',
        testSub: 'Uji prompt hana peureulèe WhatsApp',
        testBtn: 'Uji AI',
        waAccount: 'Akun WhatsApp (Muhajir)',
        logout: 'Teubiet / Gantoë',
        pairTitle: 'Cara 1: Ngon Numboi WhatsApp (Kod Pairing)',
        getCode: 'Cok Kod',
        qrTitle: 'Cara 2: Atawa Imbas QR Code',
        settingsTitle: 'Atôran Crab AI',
        modelField: 'Modèl Gemini AI',
        replyLangField: 'Basa Jaweub Crab AI',
        presetField: 'Templat Gaya Basa Pantah',
        promptField: 'Peureuntah Sistem / Gaya Crab AI',
        aiTagCheck: 'Bôh tanda [Crab AI] bak tiep jaweub WhatsApp',
        aiTagText: 'Teks Tanda AI',
        aiTagPos: 'Teumpat Tanda',
        groupCheck: 'Jaweub peusan lam Group WhatsApp',
        typingCheck: 'Peuleumah status "typing..." sigohlom jaweub',
        saveBtn: 'Simpan Atôran',
        resetBtnPrefix: 'Set Ulang Memori'
      }
    };

    function apiFetch(url, options) {
      options = options || {};
      options.headers = options.headers || {};
      if (adminToken) {
        options.headers['x-admin-token'] = adminToken;
      }
      return fetch(url, options);
    }

    async function submitLogin() {
      loginError.textContent = '';
      try {
        var res = await fetch('/api/login', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ password: loginPassword.value })
        });
        var data = await res.json();
        if (!res.ok || !data.ok) {
          loginError.textContent = 'Kata laluan salah.';
          return;
        }
        adminToken = data.token;
        localStorage.setItem('wabot_token', adminToken);
        loginPassword.value = '';
        loginView.style.display = 'none';
        dashboardView.style.display = 'block';
        fetchStatus();
      } catch (err) {
        loginError.textContent = 'Gagal berhubung dengan pelayan.';
      }
    }

    function applyUiLang() {
      var t = UI_DICT[currentUiLang] || UI_DICT.ms;
      uiLangBtn.textContent = t.uiBtn;
      document.getElementById('lblSubtitle').textContent = t.subtitle;
      themeBtn.textContent = document.body.classList.contains('dark') ? t.light : t.dark;
      document.getElementById('lblKpiReplied').textContent = t.kpiReplied;
      document.getElementById('lblKpiSessions').textContent = t.kpiSessions;
      document.getElementById('lblKpiModel').textContent = t.kpiModel;
      document.getElementById('lblKpiUptime').textContent = t.kpiUptime;
      document.getElementById('lblBotStatusTitle').textContent = t.botStatusTitle;
      document.getElementById('lblBotStatusDesc').textContent = t.botStatusDesc;
      document.getElementById('lblChatLiveTitle').textContent = t.chatLiveTitle;
      document.getElementById('btnClearLogs').textContent = t.clearLogs;
      logSearch.placeholder = t.searchPh;
      document.getElementById('lblManualTitle').textContent = t.manualTitle;
      document.getElementById('btnSendManual').textContent = t.sendManual;
      document.getElementById('lblTestTitle').textContent = t.testTitle;
      document.getElementById('lblTestSub').textContent = t.testSub;
      document.getElementById('btnTestAI').textContent = t.testBtn;
      document.getElementById('lblWaAccountTitle').textContent = t.waAccount;
      document.getElementById('btnLogout').textContent = t.logout;
      document.getElementById('lblPairTitle').textContent = t.pairTitle;
      document.getElementById('btnGetCode').textContent = t.getCode;
      document.getElementById('lblQrTitle').textContent = t.qrTitle;
      document.getElementById('lblSettingsTitle').textContent = t.settingsTitle;
      document.getElementById('lblModelField').textContent = t.modelField;
      document.getElementById('lblReplyLangField').textContent = t.replyLangField;
      document.getElementById('lblPresetField').textContent = t.presetField;
      document.getElementById('lblPromptField').textContent = t.promptField;
      document.getElementById('lblAiTagCheck').textContent = t.aiTagCheck;
      document.getElementById('lblAiTagText').textContent = t.aiTagText;
      document.getElementById('lblAiTagPos').textContent = t.aiTagPos;
      document.getElementById('lblGroupCheck').textContent = t.groupCheck;
      document.getElementById('lblTypingCheck').textContent = t.typingCheck;
      document.getElementById('btnSaveSettings').textContent = t.saveBtn;
      var countVal = sessionCount ? sessionCount.textContent : '0';
      document.getElementById('btnResetMem').innerHTML = t.resetBtnPrefix + ' (<span id="sessionCount">' + escapeHtml(countVal) + '</span>)';
      sessionCount = document.getElementById('sessionCount');
    }

    function toggleUiLang() {
      currentUiLang = currentUiLang === 'ms' ? 'aceh' : 'ms';
      localStorage.setItem('wabot_ui_lang', currentUiLang);
      applyUiLang();
    }

    if (localStorage.getItem('wabot_theme') === 'dark') {
      document.body.classList.add('dark');
    }

    function toggleTheme() {
      var isDark = document.body.classList.toggle('dark');
      localStorage.setItem('wabot_theme', isDark ? 'dark' : 'light');
      applyUiLang();
    }

    function toggleApiVisibility() {
      var eyeBtn = document.getElementById('eyeBtn');
      if (apiKeyInput.type === 'password') {
        apiKeyInput.type = 'text';
        eyeBtn.textContent = 'Tutup';
      } else {
        apiKeyInput.type = 'password';
        eyeBtn.textContent = 'Lihat';
      }
    }

    function applyPreset(type) {
      var presets = {
        aceh: 'Droeneuh nakeuh Crab AI, asisten AI raseumi keu Muhajir di WhatsApp. Jaweub mandum peusan pelanggan lam Basa Aceh nyang natural, singkat, sopan, ngon mudah geuphôm. Neuguna sapaan nyang hormat lagèe "Peu haba", "Droeneuh", "Lon", ngon "Teurimong geunaseh".',
        cs: 'Anda ialah Crab AI, pegawai khidmat pelanggan milik Muhajir yang profesional, sabar, dan sopan di WhatsApp. Jawab persoalan pelanggan dengan jelas dan mesra.',
        sales: 'Anda ialah Crab AI, pembantu jualan untuk Muhajir yang mesra dan meyakinkan di WhatsApp. Terangkan kelebihan produk dengan ringkas dan bantu pelanggan membuat tempahan.',
        friendly: 'Anda ialah Crab AI, pembantu AI rasmi milik Muhajir yang mesra, santai, dan membantu di WhatsApp. Jawab secara ringkas, jelas, dan sopan.',
        tutor: 'Anda ialah Crab AI, tutor pintar milik Muhajir yang sabar menerangkan konsep rumit dengan cara mudah langkah demi langkah.'
      };
      if (presets[type]) {
        systemPrompt.value = presets[type];
        if (type === 'aceh') {
          replyLanguage.value = 'aceh';
        }
        aiTagText.value = '🦀 _[Crab AI]_';
        showFeedback('Templat dimuatkan — klik Simpan Tetapan untuk guna.', false);
      }
    }

    function escapeHtml(str) {
      return String(str || '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
    }

    function formatUptime(sec) {
      if (sec < 60) return sec + 's';
      var m = Math.floor(sec / 60);
      var s = sec % 60;
      if (m < 60) return m + 'm ' + s + 's';
      var h = Math.floor(m / 60);
      return h + 'j ' + (m % 60) + 'm';
    }

    function showFeedback(text, isError) {
      feedbackMsg.style.color = isError ? '#ef4444' : '#16a34a';
      feedbackMsg.textContent = text;
      setTimeout(function () { feedbackMsg.textContent = ''; }, 3500);
    }

    function selectReplyTarget(jid) {
      manualTarget.value = jid;
      manualText.focus();
    }

    function forceRenderLogs() {
      lastLogSignature = '';
      renderLogs(cachedLogs);
    }

    function renderLogs(logs) {
      cachedLogs = logs || [];
      var q = (logSearch.value || '').toLowerCase().trim();
      var sig = cachedLogs.length + ':' + (cachedLogs[0] ? cachedLogs[0].id : '') + ':' + q;
      if (sig === lastLogSignature) return;
      lastLogSignature = sig;

      var filtered = [];
      for (var i = 0; i < cachedLogs.length; i++) {
        var row = cachedLogs[i];
        if (!q || (row.sender + ' ' + row.userMessage + ' ' + row.botReply).toLowerCase().indexOf(q) !== -1) {
          filtered.push(row);
        }
      }

      if (filtered.length === 0) {
        chatLogsBox.innerHTML = '<p class="muted" style="text-align:center; padding: 20px 0;">Tiada rekod chat sepadan atau belum ada mesej masuk.</p>';
        return;
      }

      var html = '';
      for (var j = 0; j < filtered.length; j++) {
        var item = filtered[j];
        var statusLabel = 'Crab AI';
        var statusClass = 'badge-ready';
        var replyLabel = 'Crab AI:';
        if (item.status === 'off') { statusLabel = 'Bot OFF'; statusClass = 'badge-qr'; replyLabel = 'Status:'; }
        else if (item.status === 'manual') { statusLabel = 'Muhajir'; statusClass = 'badge-ready'; replyLabel = 'Muhajir:'; }
        else if (item.status === 'error') { statusLabel = 'Ralat'; statusClass = 'badge-off'; replyLabel = 'Ralat:'; }

        html += '<div class="log-item">';
        html += '<div class="log-meta">';
        html += '<div><strong>' + escapeHtml(item.sender) + '</strong></div>';
        html += '<div style="display:flex;align-items:center;gap:6px;">';
        html += '<span>' + escapeHtml(item.time) + '</span>';
        html += '<span class="badge ' + statusClass + '" style="padding:2px 8px;font-size:0.72rem;">' + statusLabel + '</span>';
        if (item.remoteJid) {
          html += '<button class="btn-ghost btn-sm" style="padding:2px 8px;font-size:0.72rem;" data-jid="' + escapeHtml(item.remoteJid) + '" onclick="selectReplyTarget(this.dataset.jid)">Balas</button>';
        }
        html += '</div></div>';
        html += '<div class="bubble-user"><strong>Pelanggan:</strong> ' + escapeHtml(item.userMessage) + '</div>';
        html += '<div class="bubble-bot"><strong>' + replyLabel + '</strong> ' + escapeHtml(item.botReply) + '</div>';
        html += '</div>';
      }
      chatLogsBox.innerHTML = html;
    }

    async function fetchStatus() {
      try {
        var res = await apiFetch('/api/status');
        if (res.status === 401) {
          dashboardView.style.display = 'none';
          loginView.style.display = 'block';
          waBadge.innerHTML = '<span class="dot"></span> Terkunci';
          waBadge.className = 'badge badge-qr';
          return;
        }
        loginView.style.display = 'none';
        dashboardView.style.display = 'block';

        var data = await res.json();

        botToggle.checked = data.botEnabled;
        botStateText.textContent = data.botEnabled ? 'ON (Aktif)' : 'OFF (Dimatikan)';
        botStateText.style.color = data.botEnabled ? '#16a34a' : '#ef4444';
        apiAlert.style.display = data.hasApiKey ? 'none' : 'block';

        kpiReplied.textContent = data.repliedCount || 0;
        kpiSessions.textContent = data.activeSessions || 0;
        kpiModel.textContent = data.model || '-';
        kpiUptime.textContent = formatUptime(data.uptimeSec || 0);
        if (sessionCount) sessionCount.textContent = data.activeSessions || 0;

        if (data.waError) {
          waErrorBox.innerHTML = '<strong>Ralat WhatsApp:</strong> ' + escapeHtml(data.waError);
          waErrorBox.style.display = 'block';
        } else {
          waErrorBox.style.display = 'none';
        }

        if (data.hasApiKey) {
          apiKeyInput.placeholder = 'API Key sudah disimpan (biarkan kosong jika tidak tukar)';
        }
        if (!settingsLoaded) {
          modelSelect.value = data.model;
          replyLanguage.value = data.replyLanguage || 'auto';
          systemPrompt.value = data.systemPrompt;
          aiTagEnabled.checked = data.aiTagEnabled !== false;
          aiTagText.value = data.aiTagText || '🦀 _[Crab AI]_';
          aiTagPosition.value = data.aiTagPosition || 'top';
          replyInGroups.checked = data.replyInGroups;
          typingIndicator.checked = data.typingIndicator;
          settingsLoaded = true;
        }

        renderLogs(data.logs || []);

        if (data.waStatus === 'ready') {
          waBadge.innerHTML = '<span class="dot"></span> WhatsApp Terhubung';
          waBadge.className = 'badge badge-ready';
          authCard.style.display = 'none';
          connectedBox.style.display = 'block';
          waProfileName.textContent = 'Muhajir' + ((data.waUser && data.waUser.name) ? (' (' + data.waUser.name + ')') : '');
          waProfilePhone.textContent = (data.waUser && data.waUser.phone) ? ('+' + data.waUser.phone) : 'Terhubung';
        } else {
          connectedBox.style.display = 'none';
          authCard.style.display = 'block';
          if (data.pairingCode) {
            waBadge.innerHTML = '<span class="dot"></span> Masukkan Kod Pairing';
            waBadge.className = 'badge badge-qr';
            pairingCodeBox.textContent = data.pairingCode;
            pairingCodeBox.style.display = 'block';
            qrBox.style.display = 'none';
          } else if (data.waStatus === 'qr' && data.qrDataUrl) {
            waBadge.innerHTML = '<span class="dot"></span> Sila Imbas QR / Pairing';
            waBadge.className = 'badge badge-qr';
            qrImage.src = data.qrDataUrl;
            qrBox.style.display = 'block';
            pairingCodeBox.style.display = 'none';
          } else if (data.waStatus === 'error') {
            waBadge.innerHTML = '<span class="dot"></span> Ralat WhatsApp';
            waBadge.className = 'badge badge-off';
          } else {
            waBadge.innerHTML = '<span class="dot"></span> Menghubungkan...';
            waBadge.className = 'badge badge-qr';
          }
        }
      } catch (err) {
        waBadge.innerHTML = '<span class="dot"></span> Pelayan Terputus';
        waBadge.className = 'badge badge-off';
      }
    }

    async function requestPairing() {
      var phone = phoneInput.value.replace(/[^0-9]/g, '');
      if (phone.length < 9) {
        alert('Masukkan nombor WhatsApp bermula kod negara (contoh: 601164412275).');
        return;
      }
      pairingCodeBox.textContent = 'Menjana kod...';
      pairingCodeBox.style.display = 'block';
      qrBox.style.display = 'none';
      try {
        await apiFetch('/api/pair', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ phone: phone })
        });
        setTimeout(fetchStatus, 1500);
      } catch (err) {
        pairingCodeBox.style.display = 'none';
        alert('Gagal meminta kod pairing.');
      }
    }

    async function logoutWA() {
      if (!confirm('Log keluar akaun WhatsApp ini dan sambung nombor lain?')) return;
      try {
        await apiFetch('/api/logout', { method: 'POST' });
        fetchStatus();
      } catch (err) {
        alert('Gagal log keluar.');
      }
    }

    async function toggleBot() {
      try {
        var res = await apiFetch('/api/toggle', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ botEnabled: botToggle.checked })
        });
        var data = await res.json();
        botStateText.textContent = data.botEnabled ? 'ON (Aktif)' : 'OFF (Dimatikan)';
        botStateText.style.color = data.botEnabled ? '#16a34a' : '#ef4444';
        showFeedback(data.botEnabled ? 'Crab AI dihidupkan (ON).' : 'Crab AI dimatikan (OFF).', false);
      } catch (err) {
        showFeedback('Gagal menukar status bot.', true);
      }
    }

    async function saveSettings() {
      try {
        var res = await apiFetch('/api/settings', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            apiKey: apiKeyInput.value,
            model: modelSelect.value,
            replyLanguage: replyLanguage.value,
            systemPrompt: systemPrompt.value,
            aiTagEnabled: aiTagEnabled.checked,
            aiTagText: aiTagText.value,
            aiTagPosition: aiTagPosition.value,
            replyInGroups: replyInGroups.checked,
            typingIndicator: typingIndicator.checked
          })
        });
        if (!res.ok) throw new Error('Ralat pelayan');
        apiKeyInput.value = '';
        showFeedback('Tetapan Crab AI berjaya disimpan!', false);
        fetchStatus();
      } catch (err) {
        showFeedback('Gagal menyimpan tetapan.', true);
      }
    }

    async function sendManual() {
      var target = manualTarget.value.trim();
      var text = manualText.value.trim();
      if (!target || !text) {
        manualFeedback.style.color = '#ef4444';
        manualFeedback.textContent = 'Sila isi nombor/sasaran dan mesej.';
        return;
      }
      var jid = target.indexOf('@') !== -1 ? target : (target.replace(/[^0-9]/g, '') + '@s.whatsapp.net');
      try {
        var res = await apiFetch('/api/send-manual', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ jid: jid, text: text })
        });
        var data = await res.json();
        if (!res.ok) throw new Error(data.error || 'Gagal menghantar');
        manualText.value = '';
        manualFeedback.style.color = '#16a34a';
        manualFeedback.textContent = 'Mesej manual berjaya dihantar!';
        fetchStatus();
        setTimeout(function () { manualFeedback.textContent = ''; }, 3000);
      } catch (err) {
        manualFeedback.style.color = '#ef4444';
        manualFeedback.textContent = 'Gagal: ' + err.message;
      }
    }

    async function runTestAI() {
      var msg = testInput.value.trim();
      if (!msg) return;
      testReplyBox.style.display = 'block';
      testReplyBox.textContent = 'Crab AI sedang berfikir...';
      try {
        var res = await apiFetch('/api/test-ai', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ message: msg })
        });
        var data = await res.json();
        if (!res.ok) throw new Error(data.error || 'Ralat AI');
        testReplyBox.textContent = data.reply;
      } catch (err) {
        testReplyBox.textContent = 'Ralat: ' + err.message;
      }
    }

    async function clearMemory() {
      try {
        await apiFetch('/api/clear-memory', { method: 'POST' });
        showFeedback('Semua memori chat telah dikosongkan.', false);
        fetchStatus();
      } catch (err) {
        showFeedback('Gagal mengosongkan memori.', true);
      }
    }

    async function clearLogs() {
      try {
        await apiFetch('/api/clear-logs', { method: 'POST' });
        lastLogSignature = '';
        fetchStatus();
      } catch (err) {}
    }

    applyUiLang();
    fetchStatus();
    setInterval(fetchStatus, 2500);
  </script>
</body>
</html>`;

const app = express();
app.use(express.json());

function requireAuth(req, res, next) {
    if (!ADMIN_PASSWORD) return next();
    const token = req.headers['x-admin-token'] || '';
    if (token === EXPECTED_TOKEN) return next();
    return res.status(401).json({ ok: false, authRequired: true });
}

app.get('/healthz', (req, res) => {
    res.status(200).send('OK');
});

app.get('/', (req, res) => {
    res.type('html').send(HTML_PAGE);
});

app.post('/api/login', (req, res) => {
    if (!ADMIN_PASSWORD) {
        return res.json({ ok: true, token: '' });
    }
    const pass = String(req.body.password || '');
    if (pass === ADMIN_PASSWORD) {
        return res.json({ ok: true, token: EXPECTED_TOKEN });
    }
    return res.status(401).json({ ok: false });
});

app.get('/api/status', requireAuth, (req, res) => {
    res.json({
        waStatus,
        waError,
        waUser,
        qrDataUrl,
        pairingCode,
        repliedCount,
        uptimeSec: Math.floor((Date.now() - startTime) / 1000),
        activeSessions: userSessions.size,
        botEnabled: settings.botEnabled,
        hasApiKey: Boolean(settings.apiKey && settings.apiKey.trim()),
        model: settings.model,
        replyLanguage: settings.replyLanguage || 'auto',
        systemPrompt: settings.systemPrompt,
        aiTagEnabled: settings.aiTagEnabled !== false,
        aiTagText: settings.aiTagText || '🦀 _[Crab AI]_',
        aiTagPosition: settings.aiTagPosition || 'top',
        replyInGroups: settings.replyInGroups,
        typingIndicator: settings.typingIndicator,
        logs: chatLogs
    });
});

app.post('/api/pair', requireAuth, async (req, res) => {
    const phone = String(req.body.phone || '').replace(/[^0-9]/g, '');
    if (phone.length < 9) return res.status(400).json({ ok: false });
    pendingPairingPhone = phone;
    pairingCode = '';
    qrDataUrl = null;
    waError = '';
    waStatus = 'connecting';
    isResettingAuth = true;

    if (currentSock) {
        try { currentSock.end(); } catch {}
        currentSock = null;
    }
    if (fs.existsSync(AUTH_DIR)) {
        fs.rmSync(AUTH_DIR, { recursive: true, force: true });
    }

    setTimeout(() => {
        isResettingAuth = false;
        startWhatsApp();
    }, 800);

    res.json({ ok: true });
});

app.post('/api/logout', requireAuth, async (req, res) => {
    try {
        isResettingAuth = true;
        if (currentSock) {
            try { await currentSock.logout(); } catch {}
            try { currentSock.end(); } catch {}
            currentSock = null;
        }
        if (fs.existsSync(AUTH_DIR)) {
            fs.rmSync(AUTH_DIR, { recursive: true, force: true });
        }
        waStatus = 'connecting';
        qrDataUrl = null;
        pairingCode = '';
        pendingPairingPhone = '';
        waUser = null;
        setTimeout(() => {
            isResettingAuth = false;
            startWhatsApp();
        }, 1000);
        res.json({ ok: true });
    } catch (err) {
        isResettingAuth = false;
        res.status(500).json({ ok: false, error: err.message });
    }
});

app.post('/api/toggle', requireAuth, (req, res) => {
    settings.botEnabled = Boolean(req.body.botEnabled);
    saveSettings(settings);
    console.log('Status Crab AI:', settings.botEnabled ? 'ON' : 'OFF');
    res.json({ ok: true, botEnabled: settings.botEnabled });
});

app.post('/api/settings', requireAuth, (req, res) => {
    const { apiKey, model, replyLanguage, systemPrompt, aiTagEnabled, aiTagText, aiTagPosition, replyInGroups, typingIndicator } = req.body;
    if (typeof apiKey === 'string' && apiKey.trim()) {
        settings.apiKey = apiKey.trim();
        aiClient = new GoogleGenAI({ apiKey: settings.apiKey });
    }
    if (typeof model === 'string' && model.trim()) settings.model = model.trim();
    if (typeof replyLanguage === 'string' && replyLanguage.trim()) settings.replyLanguage = replyLanguage.trim();
    if (typeof systemPrompt === 'string' && systemPrompt.trim()) settings.systemPrompt = systemPrompt.trim();
    if (typeof aiTagEnabled === 'boolean') settings.aiTagEnabled = aiTagEnabled;
    if (typeof aiTagText === 'string') settings.aiTagText = aiTagText.trim();
    if (aiTagPosition === 'top' || aiTagPosition === 'bottom') settings.aiTagPosition = aiTagPosition;
    if (typeof replyInGroups === 'boolean') settings.replyInGroups = replyInGroups;
    if (typeof typingIndicator === 'boolean') settings.typingIndicator = typingIndicator;
    saveSettings(settings);
    userSessions.clear();
    console.log('Tetapan Crab AI dikemas kini.');
    res.json({ ok: true });
});

app.post('/api/send-manual', requireAuth, async (req, res) => {
    const { jid, text } = req.body;
    if (!currentSock || waStatus !== 'ready') {
        return res.status(400).json({ ok: false, error: 'WhatsApp belum terhubung.' });
    }
    if (!jid || !text || !String(text).trim()) {
        return res.status(400).json({ ok: false, error: 'Mesej kosong.' });
    }
    try {
        const msgText = String(text).trim();
        await currentSock.sendMessage(jid, { text: msgText });
        addLog({
            remoteJid: jid,
            sender: 'Muhajir (' + jid.split('@')[0] + ')',
            userMessage: '[Dihantar manual dari Panel Web]',
            botReply: msgText,
            status: 'manual'
        });
        res.json({ ok: true });
    } catch (err) {
        res.status(500).json({ ok: false, error: err.message || String(err) });
    }
});

app.post('/api/test-ai', requireAuth, async (req, res) => {
    if (!aiClient) {
        return res.status(400).json({ ok: false, error: 'Sila masukkan dan simpan Gemini API Key dahulu.' });
    }
    const testText = String(req.body.message || '').trim();
    if (!testText) {
        return res.status(400).json({ ok: false, error: 'Sila taip mesej ujian.' });
    }
    try {
        const chat = aiClient.chats.create({
            model: settings.model,
            config: { systemInstruction: buildSystemInstruction() }
        });
        const response = await chat.sendMessage({ message: testText });
        const rawReply = response.text || 'Tiada jawapan.';
        res.json({ ok: true, reply: formatAiReply(rawReply) });
    } catch (err) {
        res.status(500).json({ ok: false, error: err.message || String(err) });
    }
});

app.post('/api/clear-memory', requireAuth, (req, res) => {
    userSessions.clear();
    res.json({ ok: true });
});

app.post('/api/clear-logs', requireAuth, (req, res) => {
    chatLogs.length = 0;
    res.json({ ok: true });
});

app.listen(PORT, '0.0.0.0', () => {
    console.log('Panel Muhajir (Crab AI) aktif di port: ' + PORT);
});

async function startWhatsApp() {
    try {
        const baileys = await import('@whiskeysockets/baileys');
        const makeWASocket = baileys.default?.default || baileys.default || baileys.makeWASocket;
        const { useMultiFileAuthState, DisconnectReason, fetchLatestBaileysVersion, Browsers } = baileys;

        const { state, saveCreds } = await useMultiFileAuthState(AUTH_DIR);
        const { version } = await fetchLatestBaileysVersion();

        const sock = makeWASocket({
            version,
            auth: state,
            logger: pino({ level: 'silent' }),
            browser: Browsers.windows('Chrome')
        });

        currentSock = sock;
        sock.ev.on('creds.update', saveCreds);

        if (!state.creds.registered && pendingPairingPhone) {
            const targetPhone = pendingPairingPhone;
            setTimeout(async () => {
                try {
                    if (currentSock !== sock) return;
                    const code = await sock.requestPairingCode(targetPhone);
                    pairingCode = code;
                    waStatus = 'pairing';
                    console.log('KOD PAIRING WHATSAPP ANDA:', code);
                } catch (err) {
                    waError = 'Gagal jana kod pairing: ' + (err.message || err);
                    console.error(waError);
                }
            }, 3000);
        }

        sock.ev.on('connection.update', async (update) => {
            const { connection, lastDisconnect, qr } = update;

            if (qr && !pendingPairingPhone) {
                waStatus = 'qr';
                waError = '';
                qrDataUrl = await QRCode.toDataURL(qr);
                console.log('Sila imbas QR Code di halaman web anda.');
                qrcodeTerminal.generate(qr, { small: true });
            }

            if (connection === 'open') {
                waStatus = 'ready';
                waError = '';
                qrDataUrl = null;
                pairingCode = '';
                pendingPairingPhone = '';
                const rawId = sock.user?.id || '';
                waUser = {
                    name: sock.user?.name || 'Muhajir',
                    phone: rawId.split(':')[0].split('@')[0]
                };
                console.log('Crab AI (Muhajir) sudah bersedia dan aktif!', waUser.phone);
            }

            if (connection === 'close') {
                if (isResettingAuth) return;
                const statusCode = lastDisconnect?.error?.output?.statusCode;
                const shouldReconnect = statusCode !== DisconnectReason.loggedOut;
                console.log('Sambungan ditutup. Status:', statusCode, 'Sambung semula:', shouldReconnect);

                if (statusCode === DisconnectReason.loggedOut) {
                    waStatus = 'error';
                    waUser = null;
                    waError = 'Sesi WhatsApp telah log keluar. Sila sambung semula.';
                    if (fs.existsSync(AUTH_DIR)) {
                        fs.rmSync(AUTH_DIR, { recursive: true, force: true });
                    }
                    setTimeout(startWhatsApp, 2000);
                } else if (shouldReconnect) {
                    waStatus = 'connecting';
                    setTimeout(startWhatsApp, 3000);
                }
            }
        });

        sock.ev.on('messages.upsert', async ({ messages, type }) => {
            if (type !== 'notify') return;

            for (const msg of messages) {
                if (!msg.message || msg.key.fromMe) continue;
                const remoteJid = msg.key.remoteJid;
                if (!remoteJid || remoteJid === 'status@broadcast') continue;

                const isGroup = remoteJid.endsWith('@g.us');
                if (isGroup && !settings.replyInGroups) continue;

                const m = msg.message;
                const text = (
                    m.conversation ||
                    m.extendedTextMessage?.text ||
                    m.imageMessage?.caption ||
                    m.videoMessage?.caption ||
                    ''
                ).trim();

                if (!text) continue;

                const shortId = remoteJid.split('@')[0];
                const baseName = msg.pushName ? (msg.pushName + ' (' + shortId + ')') : shortId;
                const senderLabel = isGroup ? ('[Group] ' + baseName) : baseName;

                if (!settings.botEnabled) {
                    addLog({
                        remoteJid,
                        sender: senderLabel,
                        userMessage: text,
                        botReply: '[Suis Bot OFF - Tidak dibalas]',
                        status: 'off'
                    });
                    continue;
                }

                if (!aiClient) {
                    addLog({
                        remoteJid,
                        sender: senderLabel,
                        userMessage: text,
                        botReply: '[Gemini API Key belum dimasukkan]',
                        status: 'error'
                    });
                    continue;
                }

                if (text.toLowerCase() === '/reset') {
                    userSessions.delete(remoteJid);
                    const resetMsg = formatAiReply(
                        settings.replyLanguage === 'aceh'
                            ? 'Memori peugah haba droeneuh ka geuset ulang.'
                            : 'Memori perbualan anda telah diset semula.'
                    );
                    await sock.sendMessage(remoteJid, { text: resetMsg }, { quoted: msg });
                    addLog({
                        remoteJid,
                        sender: senderLabel,
                        userMessage: text,
                        botReply: resetMsg,
                        status: 'replied'
                    });
                    continue;
                }

                try {
                    if (!userSessions.has(remoteJid)) {
                        const chat = aiClient.chats.create({
                            model: settings.model,
                            config: { systemInstruction: buildSystemInstruction() }
                        });
                        userSessions.set(remoteJid, chat);
                    }

                    const chat = userSessions.get(remoteJid);
                    if (settings.typingIndicator) {
                        await sock.sendPresenceUpdate('composing', remoteJid);
                    }

                    const response = await chat.sendMessage({ message: text });
                    const rawReply = response.text || 'Maaf, saya tidak dapat memproses jawapan ketika ini.';
                    const finalReply = formatAiReply(rawReply);

                    await sock.sendMessage(remoteJid, { text: finalReply }, { quoted: msg });
                    if (settings.typingIndicator) {
                        await sock.sendPresenceUpdate('paused', remoteJid);
                    }

                    repliedCount++;
                    console.log('[' + senderLabel + '] -> ' + text + ' | Crab AI: ' + finalReply);
                    addLog({
                        remoteJid,
                        sender: senderLabel,
                        userMessage: text,
                        botReply: finalReply,
                        status: 'replied'
                    });
                } catch (err) {
                    console.error('Ralat AI/Mesej:', err);
                    const errMsg = (err && err.message) ? err.message : String(err);
                    await sock.sendMessage(remoteJid, { text: 'Maaf, berlaku ralat teknikal. Sila cuba sebentar lagi.' }, { quoted: msg });
                    addLog({
                        remoteJid,
                        sender: senderLabel,
                        userMessage: text,
                        botReply: 'Ralat AI: ' + errMsg,
                        status: 'error'
                    });
                }
            }
        });
    } catch (err) {
        waStatus = 'error';
        waError = err.message || String(err);
        console.error('Ralat memulakan WhatsApp:', err);
    }
}

startWhatsApp();