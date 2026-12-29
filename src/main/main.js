'use strict';
// Electron main process: windows, tray icon, notifications and the bridge
// between the user interface and the messenger core.

const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const {
  app, BrowserWindow, Tray, Menu, Notification, ipcMain, dialog, shell,
  nativeImage, nativeTheme, powerMonitor, clipboard, desktopCapturer, screen, session,
  globalShortcut,
} = require('electron');
const { Messenger, preview } = require('../core/messenger');
const { cipherFor } = require('../core/accounts');
const { Session } = require('./session');
const { Updater } = require('./updater');
const { Firewall } = require('./firewall');
const { RemoteInput } = require('./remote-input');
const I18N = require('../shared/i18n');
const Games = require('../shared/games');

const APP_ID = 'com.lanmessenger.v2';
const APP_NAME = 'LAN Messenger 2';
const VERSION = require('../../package.json').version;
const ICON = path.join(__dirname, '..', '..', 'build', 'icon.png');
const RENDERER = path.join(__dirname, '..', 'renderer');
const PRELOAD = path.join(__dirname, 'preload.js');
const IMAGE_EXT = new Set(['.png', '.jpg', '.jpeg', '.gif', '.bmp', '.webp']);
const MEDIA_MAX = 30 * 1024 * 1024;

if (!app.requestSingleInstanceLock()) {
  app.quit();
  process.exit(0);
}

app.setAppUserModelId(APP_ID);
// Show real LAN addresses to screen-sharing peers instead of mDNS names,
// which many office networks cannot resolve.
app.commandLine.appendSwitch('disable-features', 'WebRtcHideLocalIpsWithMdns');
// Alert and notification sounds must play even before anyone clicks in the app.
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');
// PCs without a usable graphics driver still get WebGL (for the 3D Warlock
// arena) through Chromium's software renderer.
app.commandLine.appendSwitch('enable-unsafe-swiftshader');

let win = null;
let tray = null;
let messenger = null;
let updater = null;
let firewallHelper = null;
function firewall() {
  if (!firewallHelper) firewallHelper = new Firewall({ exe: process.execPath, ports: () => ({ tcp: messenger.port, udp: messenger.udpPort }) });
  return firewallHelper;
}
let notifiedInstaller = null; // version we already told the user needs the installer
let quitting = false;
let activeConv = null;
let autoAway = false;
let unreadTotal = 0;
let updateReady = null;
let shareSourceId = null;
let remote = null; // Remote help: { peerId, sid, display, input } while someone controls this PC
const thumbCache = new Map();
const alertWindows = new Map(); // msgId -> BrowserWindow
const rtcRoutes = new Map(); // sid -> webContents of a viewer or call window
const calls = new Map(); // sid -> call this PC is part of
const rings = new Map(); // sid -> incoming call still ringing
const tetrisWindows = new Map(); // game message id -> BrowserWindow
const RING_TIMEOUT = 45000;
const startHidden = process.argv.includes('--hidden');

const t = (key, vars) => I18N.translate(messenger ? messenger.settings.language : 'en', key, vars);

function appIcon() {
  const img = nativeImage.createFromPath(ICON);
  return img.isEmpty() ? undefined : img;
}

function send(type, payload) {
  if (win && !win.isDestroyed()) win.webContents.send('evt', { type, payload });
}

function showWindow() {
  if (!win) return createWindow();
  if (win.isMinimized()) win.restore();
  win.show();
  if (process.platform === 'win32') {
    // Windows only lets an app come to the front in some cases (otherwise the
    // taskbar button just flashes). Briefly topmost brings it there.
    win.setAlwaysOnTop(true);
    win.focus();
    win.setAlwaysOnTop(false);
  }
  win.focus();
}

// Shows the window and then tells the page what to open, waiting for the
// page to load first if the window had to be created.
function openInWindow(type, payload) {
  const fresh = !win;
  showWindow();
  const go = () => send(type, payload);
  if (fresh || win.webContents.isLoading()) win.webContents.once('did-finish-load', () => setTimeout(go, 400));
  else go();
}

// Windows forgets a notification's click handler once the object is garbage
// collected, so clicks (also later from the Action Center) did nothing.
// Recent notifications are kept alive for that reason.
const recentNotifications = [];
function showNotification(options, onClick) {
  if (!Notification.isSupported()) return null;
  const n = new Notification({ icon: appIcon(), ...options });
  n.on('click', () => onClick && onClick());
  n.show();
  recentNotifications.push(n);
  if (recentNotifications.length > 50) recentNotifications.shift();
  return n;
}

function isDark() {
  const s = messenger.settings.theme;
  return s === 'dark' || (s === 'system' && nativeTheme.shouldUseDarkColors);
}

function themeColors() {
  return isDark()
    ? { bg: '#0f1115', overlay: '#161922', symbol: '#e6e8ee' }
    : { bg: '#f4f6fb', overlay: '#ffffff', symbol: '#1d2433' };
}

const webPreferences = {
  preload: PRELOAD,
  contextIsolation: true,
  nodeIntegration: false,
  sandbox: true,
};

function guardNavigation(w) {
  w.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  w.webContents.on('will-navigate', (e) => e.preventDefault());
}

// Window size and position that fit the screen it opens on, so a small or
// high-DPI screen (e.g. a laptop at 150% scaling) never gets a window larger
// than the screen. Sizes are in Windows' scaled units, like everything here.
function targetDisplay() {
  if (win && !win.isDestroyed() && win.isVisible() && !win.isMinimized()) return screen.getDisplayMatching(win.getBounds());
  return screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
}

// Settings → Text size: zooms the main window (text, icons and spacing together).
function applyTextSize() {
  const pct = Math.max(80, Math.min(175, Number(messenger.settings.textSize) || 100));
  if (win && !win.isDestroyed()) win.webContents.setZoomFactor(pct / 100);
}

function fitted({ width, height, minWidth = 0, minHeight = 0 }, display = targetDisplay()) {
  const wa = display.workArea;
  // A few pixels of margin: uneven scaling (e.g. 175%) rounds sizes up.
  const w = Math.min(width, wa.width - 8);
  const h = Math.min(height, wa.height - 8);
  return {
    width: w,
    height: h,
    minWidth: Math.min(minWidth, w),
    minHeight: Math.min(minHeight, h),
    x: Math.round(wa.x + (wa.width - w) / 2),
    y: Math.round(wa.y + (wa.height - h) / 2),
  };
}

// After scaling changes or a monitor is unplugged, pull lost windows back.
function keepWindowsOnScreen() {
  for (const w of BrowserWindow.getAllWindows()) {
    if (w.isDestroyed() || w.isMinimized() || w.isMaximized() || w.isFullScreen()) continue;
    const b = w.getBounds();
    const wa = screen.getDisplayMatching(b).workArea;
    const visible = b.x < wa.x + wa.width - 40 && b.x + b.width > wa.x + 40 && b.y >= wa.y - 8 && b.y < wa.y + wa.height - 40;
    if (visible && b.width <= wa.width && b.height <= wa.height) continue;
    const [minW, minH] = w.getMinimumSize();
    const f = fitted({ width: b.width, height: b.height, minWidth: minW, minHeight: minH }, screen.getDisplayMatching(b));
    w.setMinimumSize(f.minWidth, f.minHeight);
    w.setBounds({ x: f.x, y: f.y, width: f.width, height: f.height });
  }
}

function createWindow() {
  const c = themeColors();
  win = new BrowserWindow({
    ...fitted({ width: 1180, height: 760, minWidth: 760, minHeight: 480 }),
    show: false,
    title: APP_NAME,
    icon: appIcon(),
    backgroundColor: c.bg,
    autoHideMenuBar: true,
    titleBarStyle: process.platform === 'darwin' ? 'hiddenInset' : 'hidden',
    titleBarOverlay: process.platform === 'darwin' ? undefined : { color: c.overlay, symbolColor: c.symbol, height: 44 },
    webPreferences: { ...webPreferences, spellcheck: true },
  });
  win.removeMenu();
  win.loadFile(path.join(RENDERER, 'index.html'));
  win.webContents.on('did-finish-load', applyTextSize);
  win.once('ready-to-show', () => {
    if (!startHidden) win.show();
  });
  win.on('close', (e) => {
    if (!quitting && messenger.settings.minimizeToTray) {
      e.preventDefault();
      win.hide();
      trayHint();
    }
  });
  win.on('focus', () => win.flashFrame(false));
  win.on('closed', () => { win = null; });
  guardNavigation(win);
}

// ------------------------------------------------------------------ tray
function statusLabel(s) {
  return { online: t('Available'), away: t('Away'), busy: t('Busy (do not disturb)') }[s] || s;
}

function updateTray() {
  if (!tray) return;
  const status = messenger.config.status;
  tray.setToolTip(unreadTotal
    ? `${APP_NAME} – ${t('{n} unread', { n: unreadTotal })}`
    : `${APP_NAME} – ${statusLabel(status)}`);
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: t('Open LAN Messenger 2'), click: showWindow },
    { label: t('Lock'), click: () => setLocked(true) },
    { label: t('Switch account'), click: () => account.signOut() },
    ...(updateReady ? [{ label: t('Restart to update to {v}', { v: updateReady }), click: restartForUpdate }] : []),
    { type: 'separator' },
    ...['online', 'away', 'busy'].map((s) => ({
      label: statusLabel(s),
      type: 'radio',
      checked: status === s,
      click: () => { setAutoAway(false); messenger.setProfile({ status: s }); },
    })),
    { type: 'separator' },
    { label: t('Exit'), click: () => { quitting = true; app.quit(); } },
  ]));
}

function createTray() {
  const icon = appIcon();
  if (!icon) return;
  tray = new Tray(icon.resize({ width: 16, height: 16 }));
  tray.on('click', showWindow);
  tray.on('double-click', showWindow);
  updateTray();
}

// ------------------------------------------------------------------ notifications & alerts
function convTitle(conv) {
  if (conv === 'broadcast') return t('Everyone');
  if (conv.startsWith('g:')) {
    const g = messenger.groups[conv.slice(2)];
    return g ? g.name : t('Group');
  }
  const p = messenger.peers.get(conv);
  return p ? p.name : t('Someone');
}

function notify(conv, msg) {
  const focused = win && win.isVisible() && win.isFocused();
  if (focused && activeConv === conv) return;
  const mentioned = (msg.mentions || []).includes(messenger.id);
  if (messenger.isMuted(conv) && !mentioned && !msg.announce) return;
  if (win && !focused) win.flashFrame(true);
  if (!messenger.settings.notifications || messenger.config.status === 'busy') return;
  if (!Notification.isSupported()) return;
  if (locked) {
    showNotification({ title: APP_NAME, body: t('New message'), silent: true }, () => showWindow());
    if (messenger.settings.sound) send('play-sound');
    return;
  }
  let title = conv.startsWith('g:') || conv === 'broadcast' ? `${msg.fromName} · ${convTitle(conv)}` : msg.fromName;
  if (mentioned) title = `@ ${t('{name} mentioned you', { name: msg.fromName || t('Someone') })} · ${convTitle(conv)}`;
  if (msg.announce) title = `📢 ${msg.announce.title || t('Announcement')} · ${msg.fromName || ''}`;
  let body = preview(msg);
  if (msg.kind === 'file') body = msg.file.voice ? `🎤 ${t('Voice message')}` : `${msg.file.folder ? '📁' : '📎'} ${msg.file.name}`;
  if (msg.kind === 'game') {
    const title = ARENAS[msg.game.type] ? ARENAS[msg.game.type].title : Games.RULES[msg.game.type].title;
    body = msg.game.type === 'warlock' ? `🔥 ${t('{name} opened a Warlock arena – join!', { name: msg.fromName || t('Someone') })}`
      : msg.game.type === 'pudgewars' ? `🪝 ${t('{name} opened a Pudge Wars game – join!', { name: msg.fromName || t('Someone') })}`
      : msg.game.type === 'thirteen' ? `🃏 ${t('{name} opened a game of 13 – join!', { name: msg.fromName || t('Someone') })}`
      : msg.game.type === 'muushig' ? `🃏 ${t('{name} opened a game of Muushig – join!', { name: msg.fromName || t('Someone') })}`
      : msg.game.type === 'tank' ? `🪖 ${t('{name} wants to play Tank – join!', { name: msg.fromName || t('Someone') })}`
        : `🎮 ${t('New game: {game}', { game: t(title) })}`;
  }
  showNotification({ title, body: body.slice(0, 200), silent: true }, () => openInWindow('open-conv', conv));
  if (messenger.settings.sound) send('play-sound');
}

// Urgent alerts get their own always-on-top window that stays until acknowledged.
function showAlert(conv, msg) {
  if (alertWindows.has(msg.id)) return;
  const f = fitted({ width: 560, height: 420 }, screen.getDisplayNearestPoint(screen.getCursorScreenPoint()));
  // Several alerts are stacked slightly offset, as far as the screen allows.
  const offset = alertWindows.size * 28;
  const alertWin = new BrowserWindow({
    width: f.width,
    height: f.height,
    x: f.x + Math.min(offset, f.x),
    y: f.y + Math.min(offset, f.y),
    frame: false,
    resizable: false,
    minimizable: false,
    maximizable: false,
    alwaysOnTop: true,
    skipTaskbar: false,
    show: false,
    title: t('Urgent alert'),
    icon: appIcon(),
    backgroundColor: '#b91c1c',
    webPreferences,
  });
  alertWin.setAlwaysOnTop(true, 'screen-saver');
  alertWin.loadFile(path.join(RENDERER, 'alert.html'), { query: { conv, id: msg.id } });
  alertWin.once('ready-to-show', () => {
    alertWin.show();
    alertWin.flashFrame(true);
  });
  alertWin.on('closed', () => alertWindows.delete(msg.id));
  guardNavigation(alertWin);
  alertWindows.set(msg.id, alertWin);
}

function closeAlert(msgId) {
  const w = alertWindows.get(msgId);
  if (w && !w.isDestroyed()) w.close();
}

// ------------------------------------------------------------------ screen sharing
function openViewer(peerId, sid, name) {
  const viewer = new BrowserWindow({
    ...fitted({ width: 1280, height: 780, minWidth: 480, minHeight: 320 }),
    title: t("{name}'s screen", { name }),
    icon: appIcon(),
    backgroundColor: '#000000',
    autoHideMenuBar: true,
    webPreferences,
  });
  viewer.removeMenu();
  viewer.loadFile(path.join(RENDERER, 'viewer.html'), { query: { peer: peerId, sid, name, lang: messenger.settings.language } });
  rtcRoutes.set(sid, viewer.webContents);
  viewer.on('closed', () => {
    rtcRoutes.delete(sid);
    messenger.sendRtc(peerId, sid, { kind: 'end' });
  });
  guardNavigation(viewer);
}

// ------------------------------------------------------------------ remote help
// Someone watching this PC's shared screen controls it, after the user allowed it.
function remoteAllow(peerId, sid, displayId) {
  if (!RemoteInput.supported()) throw new Error(t('Remote control works on Windows only'));
  remoteStop(null);
  const displays = screen.getAllDisplays();
  const display = displays.find((d) => String(d.id) === String(displayId)) || screen.getPrimaryDisplay();
  const input = new RemoteInput({
    log: process.env.LANMSG_INPUT_LOG ? [] : null,
    // Windows refused to start the input helper (blocked by a policy, for example).
    onFail: () => { if (remote && remote.input === input) remoteStop('error'); },
  });
  input.start();
  remote = { peerId, sid, display, input, since: Date.now() };
  try { globalShortcut.register('CommandOrControl+Alt+End', () => remoteStop('local')); } catch { /* taken */ }
  messenger.sendRtc(peerId, sid, { kind: 'ctl-ok', w: display.size.width, h: display.size.height });
  send('remote', { peerId, sid, active: true });
  return true;
}

// Ends remote control: 'local' (this user took back control), 'remote' (the
// helper stopped) or null (silently, e.g. a new session replaces it).
function remoteStop(by) {
  if (!remote) return;
  const r = remote;
  remote = null;
  r.input.stop();
  try { globalShortcut.unregister('CommandOrControl+Alt+End'); } catch { /* ignore */ }
  if (by === 'local' || by === 'error') messenger.sendRtc(r.peerId, r.sid, { kind: 'ctl-end' });
  if (by) send('remote', { peerId: r.peerId, sid: r.sid, active: false, by });
}

function remoteEvents(e) {
  if (!remote || e.peerId !== remote.peerId || e.sid !== remote.sid) return;
  const list = Array.isArray(e.data.ev) ? e.data.ev.slice(0, 200) : [];
  const { bounds } = remote.display;
  const inp = remote.input;
  for (const ev of list) {
    if (!ev || typeof ev !== 'object') continue;
    if (ev.t === 'm' || ev.t === 'd' || ev.t === 'u') {
      if (Number.isFinite(ev.x) && Number.isFinite(ev.y)) {
        const x = bounds.x + Math.max(0, Math.min(1, ev.x)) * bounds.width;
        const y = bounds.y + Math.max(0, Math.min(1, ev.y)) * bounds.height;
        const p = process.platform === 'win32' && screen.dipToScreenPoint ? screen.dipToScreenPoint({ x, y }) : { x, y };
        inp.move(p.x, p.y);
      }
      if (ev.t !== 'm') inp.button(Number(ev.b), ev.t === 'd');
    } else if (ev.t === 'w' && Number.isFinite(ev.dy)) inp.wheel(ev.dy);
    else if (ev.t === 'k' && typeof ev.c === 'string') inp.key(ev.c.slice(0, 30), !!ev.d);
  }
}

function routeRtc(e) {
  const k0 = String((e.data && e.data.kind) || '');
  if (k0 === 'in') return remoteEvents(e);
  if (remote && e.peerId === remote.peerId && e.sid === remote.sid && (k0 === 'ctl-end' || k0 === 'end' || k0 === 'decline')) remoteStop('remote');
  const target = rtcRoutes.get(e.sid);
  if (target && !target.isDestroyed()) return target.send('evt', { type: 'rtc', payload: e });
  const kind = String(e.data.kind || '');
  if (kind === 'call-invite') return onIncomingCall(e);
  if (kind === 'call-cancel') return endRing(e.sid, { missed: true });
  if (kind.startsWith('call-')) return undefined;
  return send('rtc', e);
}

// ------------------------------------------------------------------ voice and video calls
function inCall() {
  return [...calls.values()].some((c) => c.win && !c.win.isDestroyed());
}

function openCallWindow(call, role) {
  const w = new BrowserWindow({
    ...fitted({ width: 980, height: 660, minWidth: 420, minHeight: 360 }),
    title: t('Call with {name}', { name: convTitle(call.conv) }),
    icon: appIcon(),
    backgroundColor: '#0b0d12',
    autoHideMenuBar: true,
    webPreferences,
  });
  w.removeMenu();
  w.loadFile(path.join(RENDERER, 'call.html'), { query: { sid: call.sid, role, lang: messenger.settings.language } });
  call.win = w;
  rtcRoutes.set(call.sid, w.webContents);
  w.on('closed', () => {
    rtcRoutes.delete(call.sid);
    // Window closed without a proper hang-up: tell the others and record it.
    if (!call.logged) {
      for (const id of call.members) messenger.sendRtc(id, call.sid, { kind: call.connectedAt ? 'call-leave' : 'call-cancel' });
      finishCall(call.sid, { duration: call.connectedAt ? Date.now() - call.connectedAt : 0 });
    }
    calls.delete(call.sid);
  });
  guardNavigation(w);
}

function startCall(conv, video) {
  if (inCall()) throw new Error(t('You are already in a call'));
  if (conv === 'broadcast') throw new Error(t('Calls are not available in Everyone'));
  const members = messenger.recipients(conv).filter((id) => messenger.peers.get(id)?.online);
  if (!members.length) throw new Error(t('Nobody in this chat is online right now'));
  const sid = crypto.randomUUID();
  const call = { sid, conv, video: !!video, members, outgoing: true };
  calls.set(sid, call);
  openCallWindow(call, 'caller');
  const group = conv.startsWith('g:') ? conv.slice(2) : null;
  for (const id of members) {
    messenger.sendRtc(id, sid, {
      kind: 'call-invite', video: !!video, name: messenger.config.name, group, members: [messenger.id, ...members],
    });
  }
}

function onIncomingCall({ peerId, sid, data }) {
  if (rings.has(sid) || calls.has(sid)) return;
  const group = typeof data.group === 'string' ? data.group : null;
  if (group && !messenger.groups[group]) return;
  const conv = group ? `g:${group}` : peerId;
  const members = (Array.isArray(data.members) ? data.members : [])
    .filter((id) => typeof id === 'string' && id !== messenger.id).slice(0, 16);
  if (!members.includes(peerId)) members.unshift(peerId);
  if (inCall() || rings.size) {
    messenger.sendRtc(peerId, sid, { kind: 'call-decline', reason: 'busy' });
    messenger.logCall(conv, { video: !!data.video, missed: true, peerId });
    return;
  }
  // Bottom-right corner of the screen in use, like a Windows notification.
  const display = targetDisplay().workArea;
  const w = new BrowserWindow({
    width: Math.min(380, display.width),
    height: Math.min(230, display.height),
    x: display.x + Math.max(0, display.width - 400),
    y: display.y + Math.max(0, display.height - 250),
    frame: false,
    resizable: false,
    alwaysOnTop: true,
    skipTaskbar: false,
    show: false,
    title: t('Incoming call'),
    icon: appIcon(),
    backgroundColor: '#161922',
    webPreferences,
  });
  w.setAlwaysOnTop(true, 'screen-saver');
  w.loadFile(path.join(RENDERER, 'ring.html'), { query: { sid, lang: messenger.settings.language } });
  w.once('ready-to-show', () => w.showInactive());
  guardNavigation(w);
  const ring = { sid, conv, video: !!data.video, from: peerId, members, win: w };
  ring.timer = setTimeout(() => {
    messenger.sendRtc(peerId, sid, { kind: 'call-decline', reason: 'timeout' });
    endRing(sid, { missed: true });
  }, RING_TIMEOUT);
  rings.set(sid, ring);
  if (win && !win.isFocused()) win.flashFrame(true);
}

function endRing(sid, { missed = false, declined = false, log = true } = {}) {
  const ring = rings.get(sid);
  if (!ring) return null;
  rings.delete(sid);
  clearTimeout(ring.timer);
  if (ring.win && !ring.win.isDestroyed()) ring.win.close();
  if (log) messenger.logCall(ring.conv, { video: ring.video, missed, declined, peerId: ring.from });
  if (missed && Notification.isSupported()) {
    showNotification({
      title: t('Missed call'),
      body: `${messenger.peers.get(ring.from)?.name || t('Someone')}${ring.conv.startsWith('g:') ? ` · ${convTitle(ring.conv)}` : ''}`,
      silent: true,
    }, () => openInWindow('open-conv', ring.conv));
  }
  return ring;
}

function finishCall(sid, { duration = 0 } = {}) {
  const call = calls.get(sid);
  if (!call || call.logged) return;
  call.logged = true;
  messenger.logCall(call.conv, { video: call.video, outgoing: call.outgoing, duration, peerId: call.from });
}

// ------------------------------------------------------------------ tetris battle window
function openTetris(conv, id) {
  const existing = tetrisWindows.get(id);
  if (existing && !existing.isDestroyed()) return existing.focus();
  const msg = messenger.store.getMessage(conv, id);
  if (!msg || !msg.game || msg.game.type !== 'tetris') throw new Error(t('Game not found'));
  const w = new BrowserWindow({
    ...fitted({ width: 1120, height: 780, minWidth: 760, minHeight: 480 }),
    title: t('Tetris Battle'),
    icon: appIcon(),
    backgroundColor: '#0d0b14',
    autoHideMenuBar: true,
    webPreferences,
  });
  w.removeMenu();
  w.loadFile(path.join(RENDERER, 'tetris.html'), { query: { conv, id, lang: messenger.settings.language } });
  tetrisWindows.set(id, w);
  // w.webContents can't be read any more once the window is closed.
  const wc = w.webContents;
  rtcRoutes.set(id, wc);
  w.on('closed', () => {
    tetrisWindows.delete(id);
    if (rtcRoutes.get(id) === wc || rtcRoutes.get(id)?.isDestroyed()) rtcRoutes.delete(id);
  });
  guardNavigation(w);
}

// Arena games (Warlock, Pudge Wars): one window per arena. The PC that opened
// the arena runs the game.
const ARENAS = {
  warlock: { title: 'Warlock', page: 'warlock.html', bg: '#120806' },
  pudgewars: { title: 'Pudge Wars', page: 'pudge.html', bg: '#0b1408' },
  thirteen: { title: '13', page: 'thirteen.html', bg: '#0b2a1e' },
  muushig: { title: 'Муушиг', page: 'muushig.html', bg: '#0b2a1e' },
  tank: { title: 'Tank', page: 'tanks.html', bg: '#0b0f14' },
};
const isArena = (msg) => !!(msg && msg.game && ARENAS[msg.game.type]);
const warlockWindows = new Map();
function openWarlock(conv, id) {
  const existing = warlockWindows.get(id);
  if (existing && !existing.isDestroyed()) return existing.focus();
  const msg = messenger.store.getMessage(conv, id);
  if (!isArena(msg)) throw new Error(t('Game not found'));
  const arena = ARENAS[msg.game.type];
  const w = new BrowserWindow({
    ...fitted({ width: 1280, height: 860, minWidth: 760, minHeight: 520 }),
    title: arena.title,
    icon: appIcon(),
    backgroundColor: arena.bg,
    autoHideMenuBar: true,
    webPreferences,
  });
  w.removeMenu();
  w.loadFile(path.join(RENDERER, arena.page), { query: { conv, id, lang: messenger.settings.language } });
  warlockWindows.set(id, w);
  const wc = w.webContents;
  rtcRoutes.set(id, wc);
  w.on('closed', () => {
    warlockWindows.delete(id);
    if (rtcRoutes.get(id) === wc) rtcRoutes.delete(id);
  });
  guardNavigation(w);
  return undefined;
}

// The solo games with the shared high-score ranking: one window for all of them.
const SOLO_TITLES = { lock: 'Safe cracker', climb: 'Pit climb', drone: 'Drone run', blast: 'Blast crew', night: 'Night shift' };
let soloWindow = null;
function openSolo(game) {
  const pick = SOLO_TITLES[game] ? game : '';
  if (soloWindow && !soloWindow.isDestroyed()) {
    if (soloWindow.isMinimized()) soloWindow.restore();
    soloWindow.focus();
    soloWindow.webContents.send('evt', { type: 'solo-game', payload: pick });
    return;
  }
  const w = new BrowserWindow({
    ...fitted({ width: 1240, height: 800, minWidth: 760, minHeight: 520 }),
    title: t('Solo games'),
    icon: appIcon(),
    backgroundColor: '#14110e',
    autoHideMenuBar: true,
    webPreferences,
  });
  w.removeMenu();
  w.loadFile(path.join(RENDERER, 'solo.html'), { query: { game: pick, lang: messenger.settings.language } });
  soloWindow = w;
  w.on('closed', () => { if (soloWindow === w) soloWindow = null; });
  guardNavigation(w);
}
const sendSolo = (type, payload) => { if (soloWindow && !soloWindow.isDestroyed()) soloWindow.webContents.send('evt', { type, payload }); };

function warlockInfo(conv, id) {
  const msg = messenger.store.getMessage(conv, id);
  if (!isArena(msg)) return null;
  const host = msg.game.host || msg.from;
  return {
    me: messenger.id, myName: messenger.config.name, host,
    hostName: host === messenger.id ? messenger.config.name : (messenger.peers.get(host)?.name || msg.fromName || t('Someone')),
    language: messenger.settings.language,
  };
}

function tetrisInfo(conv, id) {
  const msg = messenger.store.getMessage(conv, id);
  if (!msg || !msg.game) return null;
  const avatars = messenger.getState().avatars;
  const people = {};
  for (const pid of msg.game.players) {
    const p = messenger.peers.get(pid);
    people[pid] = {
      name: pid === messenger.id ? messenger.config.name : (p ? p.name : t('Someone')),
      avatar: avatars[pid] || null,
    };
  }
  let over = false;
  let wins = [0, 0];
  try {
    const r = Games.replay('tetris', msg.game.moves, msg.game);
    over = r.status.over;
    wins = r.state.wins;
  } catch { /* ignore */ }
  return {
    me: messenger.id, players: msg.game.players, people, over, wins, bestOf: msg.game.bestOf || 1, language: messenger.settings.language,
    sound: messenger.settings.sound,
  };
}

function callInfo(sid) {
  const ring = rings.get(sid);
  const call = calls.get(sid);
  const c = call || ring;
  if (!c) return null;
  const people = {};
  const avatars = messenger.getState().avatars;
  for (const id of new Set([...c.members, c.from].filter(Boolean))) {
    const p = messenger.peers.get(id);
    people[id] = { name: p ? p.name : t('Someone'), avatar: avatars[id] || null };
  }
  return {
    sid,
    me: { id: messenger.id, name: messenger.config.name, avatar: messenger.config.avatar || null },
    people,
    members: c.members,
    from: c.from || null,
    video: c.video,
    conv: c.conv,
    convTitle: convTitle(c.conv),
    isGroup: c.conv.startsWith('g:'),
    language: messenger.settings.language,
    micBoost: messenger.settings.micBoost || 100,
    sound: messenger.settings.sound && messenger.config.status !== 'busy',
  };
}

function setupMediaPermissions() {
  const allowed = new Set(['media', 'display-capture', 'fullscreen', 'clipboard-sanitized-write']);
  session.defaultSession.setPermissionRequestHandler((_wc, permission, cb) => cb(allowed.has(permission)));
  session.defaultSession.setPermissionCheckHandler((_wc, permission) => allowed.has(permission));
  session.defaultSession.setDisplayMediaRequestHandler(async (_req, cb) => {
    try {
      const sources = await desktopCapturer.getSources({ types: ['screen', 'window'] });
      const src = sources.find((s) => s.id === shareSourceId) || sources.find((s) => s.id.startsWith('screen'));
      cb(src ? { video: src } : {});
    } catch {
      cb({});
    }
  });
}

// ------------------------------------------------------------------ misc helpers
// Away after 5 idle minutes, back to Available on the next use. Whether the
// app set Away by itself is saved, so it still comes back after a restart
// (an update restart happens exactly while the PC is idle).
function setAutoAway(on) {
  autoAway = on;
  messenger.config.autoAwaySet = on;
  messenger.store.touch('config');
}
function checkIdle() {
  if (!messenger.settings.autoAway) return;
  const idle = powerMonitor.getSystemIdleTime();
  const status = messenger.config.status;
  if (messenger.config.autoAwaySet && !autoAway) autoAway = true;
  if (idle >= 300 && status === 'online') {
    setAutoAway(true);
    messenger.setProfile({ status: 'away' });
  } else if (idle < 30 && autoAway && status === 'away') {
    setAutoAway(false);
    messenger.setProfile({ status: 'online' });
  }
}

// Starts quietly in the tray when Windows starts. The portable version runs
// from a temporary folder, so it registers the original .exe instead.
function applyLoginItem() {
  if (process.platform === 'linux' || !app.isPackaged) return;
  const exe = process.env.PORTABLE_EXECUTABLE_FILE || process.execPath;
  app.setLoginItemSettings({ openAtLogin: !!messenger.settings.startWithWindows, path: exe, args: ['--hidden'] });
}

// The first time the window is closed, explain that the app keeps running.
function trayHint() {
  if (messenger.settings.trayHintShown || !Notification.isSupported()) return;
  messenger.setSettings({ trayHintShown: true });
  showNotification({
    title: t('LAN Messenger 2 is still running'),
    body: t('It keeps receiving messages in the taskbar corner. To close it completely, right-click its icon there and choose Exit.'),
  }, showWindow);
}

function isImage(p) {
  return IMAGE_EXT.has(path.extname(p || '').toLowerCase());
}

function attachmentPath(prefix, ext) {
  const dir = path.join(messenger.dataDir || app.getPath('userData'), 'attachments');
  fs.mkdirSync(dir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').replace('T', ' ').slice(0, 19);
  return path.join(dir, `${prefix} ${stamp}.${ext}`);
}

// ------------------------------------------------------------------ installing updates by themselves
// A downloaded update is installed without anyone pressing a button: the app
// restarts when nobody is using the PC (no mouse or keyboard for 2 minutes,
// or 30 seconds while the window is hidden), never during a call, a voice
// room, a game, remote help or a file transfer. If the PC is in use all the
// time, after 4 hours a 60-second notice offers "Later".
let voiceActive = false;
let updateLaterUntil = 0;
let updateReadyAt = 0;
let updateNoticeAt = 0;
function transfersRunning() {
  return !!(messenger && messenger.files && (messenger.files.uploads.size || messenger.files.downloads.size));
}
function busyForUpdate() {
  if (inCall() || voiceActive || remote) return true;
  if (warlockWindows.size || tetrisWindows.size || soloWindow) return true;
  return transfersRunning();
}
function checkAutoInstall() {
  if (!updateReady || !messenger || messenger.settings.autoRestart === false) return;
  if (!updateReadyAt) updateReadyAt = Date.now();
  if (busyForUpdate() || Date.now() < updateLaterUntil) return;
  const idle = powerMonitor.getSystemIdleTime();
  const hidden = !win || win.isDestroyed() || !win.isVisible() || win.isMinimized();
  if (idle >= 120 || (hidden && idle >= 30)) { restartForUpdate({ quiet: true }); return; }
  // In use all the time: ask once, with a countdown the user can postpone.
  if (Date.now() - updateReadyAt > 4 * 3600000 && Date.now() - updateNoticeAt > 3600000) {
    updateNoticeAt = Date.now();
    send('update-countdown', { version: updateReady, seconds: 60 });
  }
}

let restartWaiting = null;
function restartForUpdate({ quiet = false } = {}) {
  // A file still being sent or received is never cut off: the restart waits
  // until every transfer has finished (whoever asked for it).
  if (transfersRunning()) {
    if (!restartWaiting) {
      send('update-waiting', true);
      restartWaiting = setInterval(() => {
        if (transfersRunning()) return;
        clearInterval(restartWaiting);
        restartWaiting = null;
        restartForUpdate({ quiet });
      }, 2000);
    }
    return;
  }
  // Comes back as it was: in the tray if the window was hidden, unlocked if it was unlocked.
  if (account) account.resumeTicket(locked);
  const hidden = !win || win.isDestroyed() || !win.isVisible();
  if (quiet && hidden) {
    quitting = true;
    app.relaunch({ args: [...process.argv.slice(1).filter((a) => a !== '--hidden'), '--hidden'] });
    app.quit();
    return;
  }
  quitting = true;
  app.relaunch();
  app.quit();
}

function escHtml(s) {
  return String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
}

function messageLine(m) {
  if (m.deleted) return `🚫 ${t('This message was deleted')}`;
  if (m.kind === 'poll') {
    const votes = m.poll.votes || {};
    const counts = m.poll.options.map((o, i) => `${o} (${Object.values(votes).filter((v) => v.includes(i)).length})`);
    return `📊 ${m.poll.question}: ${counts.join(', ')}`;
  }
  if (m.kind === 'file') return m.file.voice ? `🎤 ${t('Voice message')}` : `${m.file.folder ? '📁' : '📎'} ${m.file.name}`;
  return `${m.urgent ? '🚨 ' : ''}${m.text}`;
}

async function exportChat(conv, format) {
  const title = convTitle(conv);
  const safe = title.replace(/[<>:"/\\|?*]/g, '_');
  const r = await dialog.showSaveDialog(win, {
    defaultPath: path.join(app.getPath('documents'), `${safe} chat.${format === 'pdf' ? 'pdf' : 'txt'}`),
    filters: format === 'pdf' ? [{ name: 'PDF', extensions: ['pdf'] }] : [{ name: 'Text', extensions: ['txt'] }],
  });
  if (r.canceled || !r.filePath) return null;
  const msgs = messenger.loadMessages(conv, { limit: 1e9 });
  const who = (m) => (m.from === messenger.id ? messenger.config.name : m.fromName);
  if (format !== 'pdf') {
    const lines = [`${t('Chat with {name}', { name: title })} – ${new Date().toLocaleString()}`, ''];
    for (const m of msgs) lines.push(`[${new Date(m.ts).toLocaleString()}] ${m.kind === 'system' ? '' : `${who(m)}: `}${messageLine(m)}`);
    fs.writeFileSync(r.filePath, `﻿${lines.join('\r\n')}`, 'utf8');
    return r.filePath;
  }
  const rows = msgs.map((m) => (m.kind === 'system'
    ? `<div class="sys">${escHtml(m.text)}</div>`
    : `<div class="m"><div class="h"><b>${escHtml(who(m))}</b><span>${escHtml(new Date(m.ts).toLocaleString())}</span></div><div class="t">${escHtml(messageLine(m))}</div></div>`)).join('');
  const html = `<!doctype html><meta charset="utf-8"><style>
    body{font:12px "Segoe UI",Arial,sans-serif;color:#1d2433;margin:28px}
    h1{font-size:18px;margin:0 0 4px} .sub{color:#6b7487;margin-bottom:18px}
    .m{padding:7px 0;border-bottom:1px solid #eceff5;page-break-inside:avoid}
    .h{display:flex;gap:10px;align-items:baseline} .h span{color:#8a93a5;font-size:10.5px}
    .t{white-space:pre-wrap;margin-top:2px} .sys{color:#6b7487;text-align:center;padding:6px;font-style:italic}
  </style><h1>${escHtml(t('Chat with {name}', { name: title }))}</h1>
  <div class="sub">${APP_NAME} · ${escHtml(new Date().toLocaleString())} · ${msgs.length} ${escHtml(t('messages'))}</div>${rows}`;
  const tmp = path.join(app.getPath('temp'), `lanmsg-export-${crypto.randomUUID()}.html`);
  fs.writeFileSync(tmp, html, 'utf8');
  const pdfWin = new BrowserWindow({ show: false, webPreferences: { sandbox: true, javascript: false } });
  try {
    await pdfWin.loadFile(tmp);
    const pdf = await pdfWin.webContents.printToPDF({ pageSize: 'A4', printBackground: true });
    fs.writeFileSync(r.filePath, pdf);
  } finally {
    pdfWin.destroy();
    fs.rmSync(tmp, { force: true });
  }
  return r.filePath;
}

async function captureScreen() {
  const point = screen.getCursorScreenPoint();
  const display = screen.getDisplayNearestPoint(point);
  const wasVisible = win && win.isVisible() && !win.isMinimized();
  if (wasVisible) {
    win.hide();
    await new Promise((r) => setTimeout(r, 350));
  }
  try {
    const size = {
      width: Math.round(display.size.width * display.scaleFactor),
      height: Math.round(display.size.height * display.scaleFactor),
    };
    const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: size });
    const src = sources.find((s) => String(s.display_id) === String(display.id)) || sources[0];
    return src ? src.thumbnail.toDataURL() : null;
  } finally {
    if (wasVisible) showWindow();
  }
}

// ------------------------------------------------------------------ IPC
function registerIpc() {
  const h = (name, fn) => ipcMain.handle(name, async (_e, ...args) => fn(...args));

  h('init', () => ({
    ...messenger.getState(), platform: process.platform, version: VERSION, updateReady, locked,
  }));
  h('lock-now', () => setLocked(true));
  h('unlock', (pin) => {
    try { account.accounts.check(account.current.id, pin); } catch (err) { return { ok: false, error: err.message, waitUntil: err.waitUntil || 0 }; }
    setLocked(false);
    return { ok: true };
  });
  h('load-messages', (conv, opts) => messenger.loadMessages(conv, opts));
  h('get-message', (conv, id) => {
    const msg = messenger.store.getMessage(conv, id);
    return msg ? { msg, convTitle: convTitle(conv), language: messenger.settings.language } : null;
  });
  h('send-text', (conv, text, opts) => messenger.sendText(conv, text, opts));
  h('send-files', (conv, paths, opts) => messenger.sendFiles(conv, paths, opts));
  h('pick-files', async (conv, opts) => {
    const r = await dialog.showOpenDialog(win, { properties: ['openFile', 'multiSelections'] });
    if (r.canceled) return [];
    return messenger.sendFiles(conv, r.filePaths, opts);
  });
  h('pick-send-folder', async (conv) => {
    const r = await dialog.showOpenDialog(win, { properties: ['openDirectory'] });
    if (r.canceled || !r.filePaths[0]) return null;
    return messenger.sendFolder(conv, r.filePaths[0]);
  });
  h('send-image-data', (conv, bytes, ext, opts) => {
    const file = attachmentPath('Screenshot', ext === 'jpg' ? 'jpg' : 'png');
    fs.writeFileSync(file, Buffer.from(bytes));
    return messenger.sendFiles(conv, [file], opts);
  });
  h('send-voice', (conv, bytes, duration, opts) => {
    const file = attachmentPath('Voice message', 'webm');
    fs.writeFileSync(file, Buffer.from(bytes));
    return messenger.sendFiles(conv, [file], { ...opts, voice: true, duration });
  });
  h('read-media', (p) => {
    if (!p || !fs.existsSync(p)) return null;
    const stat = fs.statSync(p);
    if (!stat.isFile() || stat.size > MEDIA_MAX) return null;
    return `data:audio/webm;base64,${fs.readFileSync(p).toString('base64')}`;
  });
  h('read-image', (p) => {
    if (!isImage(p) || !fs.existsSync(p)) return null;
    const img = nativeImage.createFromPath(p);
    return img.isEmpty() ? null : img.toDataURL();
  });
  h('accept-file', (conv, id) => messenger.acceptFile(conv, id));
  h('cancel-file', (conv, id) => messenger.cancelFile(conv, id));
  h('cancel-send', (conv, id) => messenger.cancelSend(conv, id));
  h('open-file', async (p) => {
    if (!p || !fs.existsSync(p)) return t('File not found. It may have been moved or deleted.');
    const err = await shell.openPath(p);
    return err || null;
  });
  h('show-in-folder', (p) => { if (p) shell.showItemInFolder(p); });
  // The Files tab of a chat and the Downloads list; files deleted from disk are marked.
  const withExists = (list) => list.map((x) => ({ ...x, exists: !!(x.file.path && fs.existsSync(x.file.path)) }));
  h('chat-files', (conv) => withExists(messenger.chatFiles(conv)));
  h('downloads', () => withExists(messenger.downloads()));
  h('open-download-dir', async () => {
    const dir = messenger.saveDir();
    const err = await shell.openPath(dir);
    if (err) throw new Error(err);
  });
  h('open-external', (url) => { if (/^https?:\/\//i.test(url)) shell.openExternal(url); });
  h('copy-text', (text) => clipboard.writeText(String(text || '')));
  h('thumb', (p) => {
    if (!isImage(p)) return null;
    if (thumbCache.has(p)) return thumbCache.get(p);
    let img = nativeImage.createFromPath(p);
    if (img.isEmpty()) return null;
    const { width, height } = img.getSize();
    if (width > 640) img = img.resize({ width: 640, quality: 'good' });
    const info = { url: img.toDataURL(), width, height };
    thumbCache.set(p, info);
    return info;
  });
  h('mark-read', (conv) => messenger.markRead(conv));
  h('typing', (conv) => messenger.sendTyping(conv));
  h('active-conv', (conv) => { activeConv = conv; });
  h('set-profile', (p) => {
    if (p && p.status) setAutoAway(false);
    messenger.setProfile(p);
    updateTray();
    return messenger.getState().me;
  });
  h('pick-avatar', async () => {
    const r = await dialog.showOpenDialog(win, {
      properties: ['openFile'],
      filters: [{ name: t('Pictures'), extensions: ['png', 'jpg', 'jpeg', 'bmp', 'gif', 'webp'] }],
    });
    if (r.canceled || !r.filePaths[0]) return null;
    let img = nativeImage.createFromPath(r.filePaths[0]);
    if (img.isEmpty()) throw new Error(t('This picture could not be opened'));
    const { width, height } = img.getSize();
    const side = Math.min(width, height);
    img = img.crop({ x: Math.floor((width - side) / 2), y: Math.floor((height - side) / 2), width: side, height: side })
      .resize({ width: 160, height: 160, quality: 'best' });
    const data = `data:image/jpeg;base64,${img.toJPEG(85).toString('base64')}`;
    messenger.setAvatar(data);
    return data;
  });
  h('remove-avatar', () => messenger.setAvatar(null));
  h('set-settings', (patch) => {
    const s = messenger.setSettings(patch);
    if ('startWithWindows' in patch) applyLoginItem();
    // The page re-sends its title bar colors after a theme or style change.
    if ('theme' in patch) nativeTheme.themeSource = s.theme;
    if ('language' in patch) updateTray();
    if ('textSize' in patch) applyTextSize();
    return s;
  });
  h('pick-folder', async () => {
    const r = await dialog.showOpenDialog(win, { properties: ['openDirectory', 'createDirectory'] });
    return r.canceled ? null : r.filePaths[0];
  });
  h('create-group', (name, members) => messenger.createGroup(name, members));
  h('update-group', (id, patch) => messenger.updateGroup(id, patch));
  h('leave-group', (id) => messenger.leaveGroup(id));
  h('search', (q) => messenger.search(q));
  h('add-peer', (entry) => messenger.addManualPeer(entry));
  h('remove-peer', (entry) => messenger.removeManualPeer(entry));
  h('forget-contact', (id) => messenger.forgetContact(id));
  h('merge-contact', (from, into) => messenger.mergeContact(from, into));
  h('hide-contact', (id) => messenger.hideContact(id));
  h('delete-message', (conv, id) => messenger.deleteMessage(conv, id));
  h('mute-conv', (conv, until) => messenger.muteConv(conv, until));
  h('get-sections', () => messenger.getSections());
  h('set-sections', (data) => messenger.setSections(data));
  // Needs the account's PIN, like deleting the account.
  h('clear-all-history', (pin) => {
    try { account.accounts.check(account.current.id, pin); } catch (err) { return { ok: false, error: err.message, waitUntil: err.waitUntil || 0 }; }
    return { ok: true, count: messenger.clearAllHistory() };
  });
  h('storage-report', () => messenger.storageReport().map((r) => ({ ...r, title: convTitle(r.conv) })));
  h('clean-storage', (opts) => messenger.cleanStorage(opts || {}));
  h('send-announcement', (conv, opts) => messenger.sendAnnouncement(conv, opts || {}));
  h('forward-message', (from, id, to) => messenger.forward(from, id, to));
  h('toggle-saved', (conv, id) => messenger.toggleSaved(conv, id));
  h('saved-messages', () => messenger.savedMessages().map((s) => ({ ...s, convTitle: convTitle(s.conv) })));
  h('saved-ids', () => messenger.savedIds());
  h('clear-conversation', (conv) => messenger.clearConversation(conv));
  h('react', (conv, id, emoji) => messenger.react(conv, id, emoji));
  h('edit-message', (conv, id, text) => messenger.editMessage(conv, id, text));
  h('unsend-message', (conv, id) => messenger.unsendMessage(conv, id));
  h('pin-message', (conv, id, on) => messenger.pinMessage(conv, id, on));
  h('create-poll', (conv, q, options, multi) => messenger.createPoll(conv, q, options, multi));
  h('vote', (conv, id, choices) => messenger.vote(conv, id, choices));
  h('ack-urgent', (conv, id) => {
    messenger.ackUrgent(conv, id);
    closeAlert(id);
  });
  h('schedule-message', (conv, text, at, opts) => messenger.scheduleMessage(conv, text, at, opts));
  h('cancel-scheduled', (id) => messenger.cancelScheduled(id));
  h('export-chat', (conv, format) => exportChat(conv, format));
  h('capture-screen', () => captureScreen());
  h('share-sources', async () => {
    const sources = await desktopCapturer.getSources({ types: ['screen', 'window'], thumbnailSize: { width: 320, height: 200 } });
    return sources
      .filter((s) => !s.name.endsWith(APP_NAME))
      .map((s) => ({ id: s.id, name: s.name, screen: s.id.startsWith('screen'), display: s.display_id || '', thumb: s.thumbnail.toDataURL() }));
  });
  h('share-select', (id) => { shareSourceId = id; });
  h('remote-allow', (peerId, sid, displayId) => remoteAllow(peerId, sid, displayId));
  h('remote-stop', () => remoteStop('local'));
  h('remote-log', () => (remote && remote.input.log ? remote.input.log.slice() : null));
  h('rtc-send', (peerId, sid, data) => messenger.sendRtc(peerId, sid, data));
  // In a voice room the main window keeps full speed even when hidden in the tray.
  h('voice-active', (on) => { voiceActive = !!on; if (win && !win.isDestroyed()) win.webContents.setBackgroundThrottling(!on); });
  h('update-later', () => { updateLaterUntil = Date.now() + 3600000; });
  h('open-viewer', (peerId, sid, name) => openViewer(peerId, sid, name));
  h('call-start', (conv, video) => startCall(conv, video));
  h('create-game', (conv, type, options) => messenger.createGame(conv, type, options || {}));
  h('game-move', (conv, id, move) => messenger.gameMove(conv, id, move));
  h('open-tetris', (conv, id) => openTetris(conv, id));
  h('create-warlock', (conv, type) => messenger.createWarlock(conv, type || 'warlock'));
  h('open-warlock', (conv, id) => openWarlock(conv, id));
  h('warlock-info', (conv, id) => warlockInfo(conv, id));
  // Profile pictures for the players around a card table.
  h('arena-avatars', (ids) => {
    const all = messenger.getState().avatars || {};
    return Object.fromEntries((Array.isArray(ids) ? ids : []).slice(0, 10).map((id) => [id, all[id] || null]));
  });
  // The arena's results, posted to the group by the PC that ran it.
  h('warlock-result', (conv, id, text) => {
    const msg = messenger.store.getMessage(conv, id);
    if (!isArena(msg) || msg.game.host !== messenger.id) return null;
    return messenger.sendGameResult(conv, text);
  });
  h('open-solo', (game) => openSolo(game));
  h('solo-score', (game, score) => messenger.addScore(game, score));
  h('solo-board', (game) => {
    const b = messenger.scoreBoard(game);
    const all = messenger.getState().avatars || {};
    const ids = new Set([...b.month, ...b.all, ...(b.champion ? [b.champion] : [])].map((r) => r.id));
    return { ...b, avatars: Object.fromEntries([...ids].filter((id) => all[id]).map((id) => [id, all[id]])) };
  });
  h('tetris-info', (conv, id) => tetrisInfo(conv, id));
  h('call-info', (sid) => callInfo(sid));
  h('call-accept', (sid, video) => {
    const ring = endRing(sid, { log: false });
    if (!ring) return;
    const call = { sid, conv: ring.conv, video: !!video, members: ring.members, outgoing: false, from: ring.from };
    calls.set(sid, call);
    openCallWindow(call, 'callee');
  });
  h('call-decline', (sid) => {
    const ring = rings.get(sid);
    if (!ring) return;
    messenger.sendRtc(ring.from, sid, { kind: 'call-decline', reason: 'declined' });
    endRing(sid, { declined: true });
  });
  h('call-connected', (sid) => {
    const call = calls.get(sid);
    if (call && !call.connectedAt) call.connectedAt = Date.now();
  });
  h('call-ended', (sid, info) => {
    const call = calls.get(sid);
    if (!call) return;
    finishCall(sid, { duration: Number(info && info.duration) || 0 });
    if (call.win && !call.win.isDestroyed()) call.win.close();
  });
  h('open-conv', (conv) => {
    showWindow();
    send('open-conv', conv);
  });
  h('restart-update', () => restartForUpdate());
  h('firewall-status', async () => ({ ...(await firewall().check()), inbound: !!messenger.inboundOk }));
  h('firewall-allow', async () => ({ ...(await firewall().allow()), inbound: !!messenger.inboundOk }));
  h('update-status', () => (updater ? updater.getStatus() : null));
  h('check-update', () => (updater ? updater.check({ manual: true }) : null));
  // The page reports its current colors so the window buttons match the style.
  h('set-title-bar', (panel, text, bg) => {
    if (!win || process.platform === 'darwin') return;
    const hex = /^#[0-9a-f]{3,8}$/i;
    try {
      if (hex.test(panel) && hex.test(text)) win.setTitleBarOverlay({ color: panel, symbolColor: text, height: 44 });
      if (hex.test(bg)) win.setBackgroundColor(bg);
    } catch { /* not supported */ }
  });
  h('set-badge', (count, dataUrl) => {
    unreadTotal = count;
    updateTray();
    if (!win) return;
    if (process.platform === 'win32') {
      win.setOverlayIcon(count && dataUrl ? nativeImage.createFromDataURL(dataUrl) : null, count ? t('{n} unread', { n: count }) : '');
    } else {
      app.setBadgeCount(count);
    }
  });
}

function wireEvents() {
  messenger.on('peers', (peers) => send('peers', peers));
  messenger.on('groups', (groups) => send('groups', groups));
  messenger.on('conv', (c) => send('conv', c));
  messenger.on('purged', (list) => send('purged', list));
  messenger.on('purged-all', () => send('purged-all'));
  messenger.on('convs-changed', () => send('reload-chats'));
  messenger.gameInUse = (id) => {
    const w = warlockWindows.get(id) || tetrisWindows.get(id);
    return !!(w && !w.isDestroyed());
  };
  messenger.on('typing', (e) => send('typing', e));
  messenger.on('file-progress', (p) => send('file-progress', p));
  messenger.on('avatar', (a) => send('avatar', a));
  messenger.on('scheduled', (list) => send('scheduled', list));
  messenger.on('scores', () => sendSolo('scores'));
  messenger.on('score-beaten', ({ game, peerId, score }) => {
    if (!messenger.settings.notifications || messenger.config.status === 'busy') return;
    const name = messenger.peers.get(peerId)?.name || t('Someone');
    showNotification({
      title: locked ? APP_NAME : t(SOLO_TITLES[game]),
      body: locked ? t('New message') : t('{name} beat your record: {n}', { name, n: score.toLocaleString('en-US') }),
      silent: true,
    }, () => (locked ? showWindow() : openSolo(game)));
  });
  messenger.on('rtc', routeRtc);
  messenger.on('game-turn', ({ conv, msg }) => {
    const focused = win && win.isVisible() && win.isFocused();
    if (focused && activeConv === conv) return;
    if (win && !focused) win.flashFrame(true);
    if (!messenger.settings.notifications || messenger.config.status === 'busy' || !Notification.isSupported()) return;
    const who = messenger.peers.get(msg.game.players.find((p) => p !== messenger.id))?.name || t('Someone');
    let over = false;
    try { over = Games.replay(msg.game.type, msg.game.moves, msg.game).status.over; } catch { /* ignore */ }
    showNotification({
      title: `${t(Games.RULES[msg.game.type].title)} – ${who}`,
      body: over ? t('The game is over') : t('Your turn'),
      silent: true,
    }, () => openInWindow('open-game', { conv, id: msg.id }));
    if (messenger.settings.sound) send('play-sound');
  });
  messenger.on('me', (me) => { send('me', me); updateTray(); });
  messenger.on('warning', (w) => console.warn(w));
  messenger.on('message', (e) => {
    send('message', e);
    if (!e.isNew || !e.incoming || e.msg.kind === 'system') return;
    if (e.msg.urgent) {
      showAlert(e.conv, e.msg);
      if (win && !win.isFocused()) win.flashFrame(true);
    } else {
      notify(e.conv, e.msg);
    }
  });
}

app.on('second-instance', () => (messenger ? showWindow() : account && account.showPicker()));

let account = null;
let locked = false; // the window shows the lock screen; notifications hide their text
let lastActive = Date.now();

app.whenReady().then(() => {
  account = new Session({
    legacyDir: app.getPath('userData'),
    preload: PRELOAD,
    renderer: RENDERER,
    icon: appIcon(),
    onStart: startAccount,
  });
  account.beforeBackup = () => messenger && messenger.store.flush();
  return account.begin();
}).catch((err) => {
  console.error(err);
  dialog.showErrorBox(APP_NAME, String((err && err.stack) || err));
  app.exit(1);
});

// Signed in: the messenger runs as this account, from its own encrypted folder.
async function startAccount({ id, key, name, locked: startLocked, dataDir }) {
  locked = !!startLocked;
  messenger = new Messenger({
    dataDir,
    cipher: cipherFor(key),
    downloadDir: path.join(app.getPath('downloads'), APP_NAME),
    appVersion: VERSION,
    defaultName: name,
  });
  // The sign-in screen shows each account's name and photo.
  const syncCard = () => { try { account.accounts.update(id, { name: messenger.config.name, avatar: messenger.config.avatar || null }); } catch { /* removed */ } };
  syncCard();
  messenger.on('me', syncCard);
  account.remember(id, key, messenger.settings.language);
  nativeTheme.themeSource = messenger.settings.theme;
  setupMediaPermissions();
  registerIpc();
  wireEvents();
  // The window first, so it appears at once; networking starts behind it.
  createWindow();
  account.closePicker();
  updater = new Updater(messenger, {
    version: VERSION,
    onReady: (v, { manual } = {}) => {
      updateReady = v;
      send('update-ready', v);
      updateTray();
      // Found by the automatic check: tell the user (once per version).
      if (!manual) {
        showNotification({
          title: t('Update ready: version {v}', { v }),
          body: t('Restart LAN Messenger 2 to finish updating. Click here to see it.'),
        }, () => openInWindow('open-updates'));
      }
    },
    onInstaller: (v, page, { manual } = {}) => {
      if (manual || notifiedInstaller === v) return;
      notifiedInstaller = v;
      showNotification({
        title: t('New version {v} is available', { v }),
        body: t('This version has to be installed from the download page. Click here to open it.'),
      }, () => { if (/^https:\/\//.test(page)) shell.openExternal(page); });
    },
    onStatus: (st) => send('update-status', st),
  });
  try {
    await updater.start();
  } catch (err) {
    console.warn('Updater:', err);
  }
  await startNetworking();
  for (const ev of ['display-removed', 'display-metrics-changed']) screen.on(ev, () => setTimeout(keepWindowsOnScreen, 300));
  createTray();
  applyLoginItem();
  setInterval(checkIdle, 30000);
  setTimeout(checkIdle, 3000); // right after a start: Away set by the app goes back if someone is here
  setInterval(checkAutoLock, 15000);
  setInterval(checkAutoInstall, 30000);
  powerMonitor.on('resume', () => messenger.discovery && messenger.discovery.query());
}

// Starts the network side; if Windows refuses (e.g. ENOBUFS: out of network
// buffers), says what to do once and keeps trying every minute.
let netTold = false;
async function startNetworking() {
  try {
    await messenger.start();
  } catch (err) {
    if (messenger.server) try { messenger.server.close(); } catch { /* not open */ }
    if (!netTold) {
      netTold = true;
      const hint = ['ENOBUFS', 'EADDRNOTAVAIL', 'ENOMEM', 'EMFILE'].includes(err.code)
        ? `\n\n${t('Windows has run out of network resources for new connections. Restarting the PC fixes this. If it keeps happening, another program on this PC may be holding too many connections.')}` : '';
      dialog.showMessageBox({ type: 'error', title: APP_NAME, message: `${t('Could not start networking')}: ${err.message}${hint}\n\n${t('LAN Messenger keeps trying every minute.')}` }).catch(() => {});
    }
    setTimeout(() => startNetworking(), 60000);
  }
}

// ------------------------------------------------------------------ lock
function setLocked(on) {
  locked = !!on;
  send('locked', locked);
  updateTray();
}
// Settings → Auto-lock after this many minutes without mouse or keyboard (0 = off).
function checkAutoLock() {
  const min = Number(messenger.settings.autoLockMinutes) || 0;
  if (!min || locked) return;
  if (powerMonitor.getSystemIdleTime() >= min * 60) setLocked(true);
}

app.on('before-quit', () => { quitting = true; remoteStop(null); });

app.on('will-quit', (e) => {
  if (!messenger || !messenger.started) return;
  e.preventDefault();
  if (updater) updater.stop();
  const done = () => { messenger.started = false; if (account && account.current) account.accounts.release(account.current.id); app.exit(0); };
  messenger.stop().then(done, done);
  setTimeout(done, 1500);
});

app.on('window-all-closed', () => {
  if (quitting || !messenger || !messenger.settings.minimizeToTray) app.quit();
});

app.on('activate', () => messenger && showWindow());
