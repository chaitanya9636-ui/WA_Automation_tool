/**
 * main.js — Electron entry point
 * 
 * என்ன செய்யுது:
 * 1. local_sender.exe (bundled Python) background-ல start பண்ணும்
 * 2. Electron window திறக்கும் (login.html)
 * 3. App close ஆகும்போது local server-ஐயும் kill பண்ணும்
 */

const { app, BrowserWindow, ipcMain } = require('electron');
const path = require('path');
const { spawn, execSync } = require('child_process');
const http = require('http');
const fs = require('fs');

// ── Local sender server port ──────────────────────────────
const LOCAL_PORT = 57891;

let mainWindow = null;
let localProcess = null;  // local_sender.exe process

// ── Find bundled local_sender executable ─────────────────
function getLocalSenderPath() {
  // Production: next to the exe (in resources folder)
  const candidates = [
    path.join(process.resourcesPath, 'local_sender', 'local_sender.exe'),
    path.join(process.resourcesPath, 'app', 'local_sender', 'local_sender.exe'),
    path.join(process.resourcesPath, 'local_sender.exe'),
    path.join(__dirname, 'dist', 'local_sender', 'local_sender.exe'),
    path.join(__dirname, 'local_sender', 'local_sender.exe'),
    path.join(__dirname, 'local_sender.py'),
  ];

  for (const p of candidates) {
    if (fs.existsSync(p)) {
      console.log('[Electron] Found local_sender at:', p);
      return p;
    }
  }

  console.warn('[Electron] local_sender not found — sender tool will not work');
  return null;
}

// ── Start local Python/exe sender server ──────────────────
function startLocalSender() {
  const senderPath = getLocalSenderPath();
  if (!senderPath) return;

  let proc;
  if (senderPath.endsWith('.py')) {
    // Development mode: run as Python script
    proc = spawn('python', [senderPath], {
      detached: false,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
  } else {
    // Production: run bundled exe
    proc = spawn(senderPath, [], {
      detached: false,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
  }

  proc.stdout.on('data', (data) => {
    console.log('[LocalSender]', data.toString().trim());
  });
  proc.stderr.on('data', (data) => {
    console.error('[LocalSender ERR]', data.toString().trim());
  });
  proc.on('exit', (code) => {
    console.log('[LocalSender] Process exited with code:', code);
  });

  localProcess = proc;
  console.log(`[Electron] Local sender started (PID: ${proc.pid})`);
}

// ── Wait until local server is ready ─────────────────────
function waitForLocalServer(maxWaitMs = 15000) {
  return new Promise((resolve) => {
    const start = Date.now();
    const interval = setInterval(() => {
      const req = http.get(`http://127.0.0.1:${LOCAL_PORT}/ping`, (res) => {
        if (res.statusCode === 200) {
          clearInterval(interval);
          console.log('[Electron] Local sender server is ready ✅');
          resolve(true);
        }
      });
      req.on('error', () => {
        // Not ready yet
        if (Date.now() - start > maxWaitMs) {
          clearInterval(interval);
          console.warn('[Electron] Local sender server did not start in time');
          resolve(false);
        }
      });
      req.setTimeout(500, () => req.destroy());
    }, 500);
  });
}

// ── Create Electron window ────────────────────────────────
function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1280,
    height: 860,
    minWidth: 900,
    minHeight: 600,
    icon: path.join(__dirname, 'frontend', 'icon.png'),
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      webviewTag: true,          // ✅ <webview> tag enable — Manual Chat page-க்கு தேவை
      preload: path.join(__dirname, 'preload.js'),
    },
    titleBarStyle: 'default',
    show: false,   // wait for ready-to-show
  });

  mainWindow.loadFile(path.join(__dirname, 'frontend', 'login.html'));

  mainWindow.once('ready-to-show', () => {
    mainWindow.show();
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

// ── Kill local sender on exit ─────────────────────────────
function killLocalSender() {
  if (!localProcess) return;
  try {
    if (process.platform === 'win32') {
      execSync(`taskkill /F /PID ${localProcess.pid} /T`, { stdio: 'ignore' });
    } else {
      localProcess.kill('SIGTERM');
    }
  } catch (e) {
    console.warn('[Electron] Could not kill local sender:', e.message);
  }
  localProcess = null;
}

// ── App lifecycle ─────────────────────────────────────────
app.whenReady().then(async () => {
  // 1. Start local sender server
  startLocalSender();

  // 2. Wait for it to be ready (max 15s)
  await waitForLocalServer(15000);

  // 3. Open Electron window
  createWindow();
});

app.on('window-all-closed', () => {
  killLocalSender();
  if (process.platform !== 'darwin') {
    app.quit();
  }
});

app.on('before-quit', () => {
  killLocalSender();
});

app.on('activate', () => {
  if (BrowserWindow.getAllWindows().length === 0) {
    createWindow();
  }
});