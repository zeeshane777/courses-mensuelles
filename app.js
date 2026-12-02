// Courses du mois — cagnotte de colocation
// Application monopage sans étape de build : HTML + CSS + JS + Supabase.

import { createClient } from "https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/+esm";

const cfg = window.APP_CONFIG || {};
const $app = document.getElementById("app");
const $sheet = document.getElementById("sheet-root");
const $toast = document.getElementById("toast");

let sb = null;
let deferredInstall = null;

const S = {
  session: null,
  user: null,
  households: [],      // [{id, name, invite_code, created_by, start_month, my_name}]
  hhId: null,
  members: [],
  contributions: [],
  expenses: [],
  month: null,
  tab: "mois",
  screen: "loading",   // loading | auth | onboarding | join | app | recovery | config
  channel: null,
  online: navigator.onLine,
  renderPending: false,
  handledUserId: undefined,
};

// =====================================================================
// Utilitaires
// =====================================================================

const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const cents = (x) => Math.round(Number(x) * 100);
const eur = new Intl.NumberFormat("fr-FR", { style: "currency", currency: "EUR" });
const fmt = (c) => eur.format(c / 100);
const fmtSigned = (c) => (c > 0 ? "+ " : c < 0 ? "− " : "") + eur.format(Math.abs(c) / 100);

function parseAmount(str) {
  const s = String(str || "").replace(/\s|€/g, "").replace(",", ".");
  if (!/^\d+(\.\d{1,2})?$/.test(s)) return null;
  const c = Math.round(parseFloat(s) * 100);
  if (c <= 0 || c > 10000000) return null;
  return c;
}
const centsToInput = (c) => (c / 100).toFixed(2).replace(".", ",").replace(",00", "");

function parisToday() {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Paris", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
}
const monthOf = (day) => String(day).slice(0, 7) + "-01";
const currentMonth = () => monthOf(parisToday());
function addMonths(m, n) {
  const [y, mo] = m.split("-").map(Number);
  const d = new Date(Date.UTC(y, mo - 1 + n, 1));
  return d.toISOString().slice(0, 10);
}
function lastDay(m) {
  const [y, mo] = m.split("-").map(Number);
  return new Date(Date.UTC(y, mo, 0)).toISOString().slice(0, 10);
}
const monthLabel = (m) => new Date(m + "T12:00:00Z").toLocaleDateString("fr-FR", { month: "long", year: "numeric", timeZone: "UTC" });
const monthShort = (m) => new Date(m + "T12:00:00Z").toLocaleDateString("fr-FR", { month: "long", timeZone: "UTC" });
const dayLabel = (d) => new Date(d + "T12:00:00Z").toLocaleDateString("fr-FR", { weekday: "long", day: "numeric", month: "long", timeZone: "UTC" });
const dayShort = (d) => new Date(d + "T12:00:00Z").toLocaleDateString("fr-FR", { day: "numeric", month: "short", timeZone: "UTC" });

const PALETTE = ["#2c6a50", "#c4512c", "#3b6ea8", "#9a5bb0", "#b0832a", "#2a8a8a", "#b04a6e", "#5d6b2f"];
function colorFor(id) {
  let h = 0;
  for (const ch of String(id)) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return PALETTE[h % PALETTE.length];
}
const initials = (name) => (String(name || "?").trim().split(/\s+/).map((p) => p[0]).join("").slice(0, 2) || "?").toUpperCase();
const avatar = (uid) => `<span class="avatar" style="background:${colorFor(uid)}">${esc(initials(memberName(uid)))}</span>`;

function errMsg(e) {
  const m = (e && (e.message || e.error_description)) || String(e || "");
  if (/Failed to fetch|NetworkError|Load failed|network/i.test(m)) return "Pas de connexion internet. Réessaie dans un instant.";
  if (/row-level security|permission denied/i.test(m)) return "Action non autorisée.";
  if (/Invalid login credentials/i.test(m)) return "E-mail ou mot de passe incorrect.";
  if (/already registered|already been registered/i.test(m)) return "Un compte existe déjà avec cet e-mail. Connecte-toi.";
  if (/Password should be at least/i.test(m)) return "Le mot de passe doit faire au moins 6 caractères.";
  if (/Email not confirmed/i.test(m)) return "Confirme d'abord ton e-mail (clique sur le lien reçu), puis reconnecte-toi.";
  if (/rate limit|only request this after|too many/i.test(m)) return "Trop de tentatives. Réessaie dans quelques minutes.";
  if (/invalid format|valid email|Unable to validate email/i.test(m)) return "Adresse e-mail invalide.";
  if (/should be different from the old/i.test(m)) return "Le nouveau mot de passe doit être différent de l'ancien.";
  if (/Signups not allowed/i.test(m)) return "Les inscriptions sont désactivées.";
  if (/JWT|session/i.test(m) && /expired|invalid|missing/i.test(m)) return "Ta session a expiré. Reconnecte-toi.";
  return m || "Une erreur est survenue.";
}

let toastTimer = null;
function toast(msg, isErr = false) {
  $toast.textContent = msg;
  $toast.className = "show" + (isErr ? " err" : "");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => ($toast.className = ""), isErr ? 4500 : 2600);
}

function busy(btn, on, label) {
  if (!btn) return;
  if (on) { btn.dataset.label = btn.textContent; btn.textContent = label || "Patiente…"; btn.disabled = true; }
  else { btn.textContent = btn.dataset.label || btn.textContent; btn.disabled = false; }
}

// =====================================================================
// Photos des dépenses (facultatives) — stockage Supabase privé « receipts »
// =====================================================================

const BUCKET = "receipts";
const signedCache = new Map(); // chemin -> { url, exp }

async function photoUrl(path) {
  const hit = signedCache.get(path);
  if (hit && hit.exp > Date.now()) return hit.url;
  const { data, error } = await sb.storage.from(BUCKET).createSignedUrl(path, 3600);
  if (error) throw error;
  signedCache.set(path, { url: data.signedUrl, exp: Date.now() + 50 * 60 * 1000 });
  return data.signedUrl;
}

function loadImage(file) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => { URL.revokeObjectURL(url); resolve(img); };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error("Image illisible. Essaie une autre photo (JPEG ou PNG).")); };
    img.src = url;
  });
}

// Réduit la photo (1600 px max, JPEG) pour un envoi rapide et peu de stockage.
async function compressImage(file) {
  if (!file || !/^image\//.test(file.type || "image/")) throw new Error("Ce fichier n'est pas une image.");
  let src;
  try { src = await createImageBitmap(file, { imageOrientation: "from-image" }); }
  catch { src = await loadImage(file); }
  const w0 = src.width, h0 = src.height;
  const scale = Math.min(1, 1600 / Math.max(w0, h0));
  const w = Math.round(w0 * scale), h = Math.round(h0 * scale);
  const canvas = document.createElement("canvas");
  canvas.width = w; canvas.height = h;
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, w, h);
  ctx.drawImage(src, 0, 0, w, h);
  if (src.close) src.close();
  const blob = await new Promise((res) => canvas.toBlob(res, "image/jpeg", 0.8));
  if (!blob) throw new Error("Impossible de préparer la photo.");
  return blob;
}

async function uploadPhoto(blob) {
  const path = `${S.hhId}/${crypto.randomUUID()}.jpg`;
  const { error } = await sb.storage.from(BUCKET).upload(path, blob, { contentType: "image/jpeg", upsert: false });
  if (error) throw error;
  return path;
}

function removePhotoFile(path) {
  if (!path) return;
  signedCache.delete(path);
  sb.storage.from(BUCKET).remove([path]).catch(() => {});
}

// Visionneuse plein écran
function closeViewer() { document.getElementById("viewer-root")?.remove(); }
async function openViewer(path, caption = "") {
  closeViewer();
  const root = document.createElement("div");
  root.id = "viewer-root";
  root.innerHTML = `<div class="viewer" data-action="close-viewer" role="dialog" aria-modal="true" aria-label="Photo de la dépense">
    <button class="viewer-x" data-action="close-viewer" aria-label="Fermer">✕</button>
    <p class="viewer-load">Chargement de la photo…</p>
    <img alt="Photo de la dépense" class="hidden">
    ${caption ? `<div class="viewer-cap">${esc(caption)}</div>` : ""}
  </div>`;
  document.body.appendChild(root);
  try {
    const url = await photoUrl(path);
    const img = root.querySelector("img");
    img.onload = () => { img.classList.remove("hidden"); root.querySelector(".viewer-load")?.remove(); };
    img.onerror = () => { const l = root.querySelector(".viewer-load"); if (l) l.textContent = "Photo introuvable."; };
    img.src = url;
  } catch (e) {
    const l = root.querySelector(".viewer-load");
    if (l) l.textContent = errMsg(e);
  }
}

const ICONS = {
  home: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 10.5 12 3l9 7.5V20a1 1 0 0 1-1 1h-5v-6h-6v6H4a1 1 0 0 1-1-1z"/></svg>',
  cart: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="9" cy="20" r="1.5"/><circle cx="18" cy="20" r="1.5"/><path d="M2.5 3h2.6l2.4 12h11.2l2-8.5H6.2"/></svg>',
  plus: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><path d="M12 5v14M5 12h14"/></svg>',
  clock: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></svg>',
  gear: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/></svg>',
};

// =====================================================================
// Invitation dans l'URL : ?invite=CODE
// =====================================================================

function captureInvite() {
  const url = new URL(location.href);
  const code = url.searchParams.get("invite");
  if (code) {
    localStorage.setItem("pendingInvite", code.trim().toUpperCase());
    url.searchParams.delete("invite");
    history.replaceState(null, "", url.pathname + url.search + url.hash);
  }
}
const pendingInvite = () => localStorage.getItem("pendingInvite");
const clearInvite = () => localStorage.removeItem("pendingInvite");
const inviteUrl = (code) => `${location.origin}/?invite=${encodeURIComponent(code)}`;

// =====================================================================
// Démarrage et session
// =====================================================================

async function boot() {
  captureInvite();
  if ("serviceWorker" in navigator) navigator.serviceWorker.register("/sw.js").catch(() => {});
  if (!cfg.SUPABASE_URL || !cfg.SUPABASE_ANON_KEY) { renderConfigMissing(); return; }

  sb = createClient(cfg.SUPABASE_URL, cfg.SUPABASE_ANON_KEY, {
    auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true },
  });

  sb.auth.onAuthStateChange((event, session) => {
    // Ne pas appeler Supabase directement dans ce rappel (recommandation officielle).
    setTimeout(() => {
      if (event === "PASSWORD_RECOVERY") { S.session = session; S.user = session?.user || null; renderRecovery(); return; }
      if (event === "SIGNED_OUT") { S.handledUserId = undefined; }
      handleSession(session);
    }, 0);
  });

  const { data } = await sb.auth.getSession();
  await handleSession(data.session);
}

async function handleSession(session) {
  S.session = session;
  const uid = session?.user?.id || null;
  if (S.screen === "recovery") return;
  if (uid === S.handledUserId) { S.user = session?.user || null; return; }
  S.handledUserId = uid;
  S.user = session?.user || null;

  if (!S.user) { teardown(); renderAuth("login"); return; }
  await enterApp();
}

async function enterApp(preferId) {
  try {
    await loadHouseholds();
  } catch (e) {
    renderFatal(errMsg(e));
    return;
  }
  if (pendingInvite()) { renderJoin(pendingInvite()); return; }
  if (!S.households.length) { renderOnboarding(false); return; }
  const saved = preferId || localStorage.getItem("hhId");
  const hh = S.households.find((h) => h.id === saved) || S.households[0];
  await openHousehold(hh.id);
}

function teardown() {
  if (S.channel) { sb.removeChannel(S.channel); S.channel = null; }
  Object.assign(S, { households: [], hhId: null, members: [], contributions: [], expenses: [], tab: "mois" });
}

async function loadHouseholds() {
  const { data, error } = await sb
    .from("members")
    .select("display_name, households(id, name, invite_code, created_by, start_month)")
    .eq("user_id", S.user.id);
  if (error) throw error;
  S.households = (data || [])
    .filter((r) => r.households)
    .map((r) => ({ ...r.households, my_name: r.display_name }))
    .sort((a, b) => a.name.localeCompare(b.name, "fr"));
}

const household = () => S.households.find((h) => h.id === S.hhId);

async function openHousehold(id) {
  S.hhId = id;
  localStorage.setItem("hhId", id);
  S.month = currentMonth();
  S.tab = "mois";
  S.members = []; S.contributions = []; S.expenses = [];
  S.loaded = false;
  S.screen = "app";
  subscribe();
  renderApp();
  await refresh();
}

// =====================================================================
// Données et temps réel
// =====================================================================

async function fetchAll(table, cols) {
  const out = [];
  const size = 1000;
  for (let from = 0; ; from += size) {
    const { data, error } = await sb.from(table).select(cols)
      .eq("household_id", S.hhId)
      .order("created_at", { ascending: true })
      .order("id", { ascending: true })
      .range(from, from + size - 1);
    if (error) throw error;
    out.push(...data);
    if (data.length < size) break;
  }
  return out;
}

let refreshing = null;
let refreshAgain = false;
async function refresh() {
  if (!S.hhId || !sb) return;
  if (refreshing) { refreshAgain = true; return refreshing; }
  refreshing = (async () => {
    try {
      const hid = S.hhId;
      const [mem, hh, contribs, exps] = await Promise.all([
        sb.from("members").select("user_id, display_name, joined_at").eq("household_id", hid).order("joined_at"),
        sb.from("households").select("id, name, invite_code, created_by, start_month").eq("id", hid).maybeSingle(),
        fetchAll("contributions", "id, user_id, amount, day, month, note, created_at"),
        fetchAll("expenses", "id, user_id, amount, day, month, description, photo_path, created_at"),
      ]);
      if (hid !== S.hhId) return;
      if (mem.error) throw mem.error;
      if (hh.error) throw hh.error;
      if (!hh.data) { // plus membre de ce logement
        localStorage.removeItem("hhId");
        await enterApp();
        return;
      }
      S.members = mem.data || [];
      const i = S.households.findIndex((h) => h.id === hid);
      if (i >= 0) S.households[i] = { ...S.households[i], ...hh.data };
      S.contributions = contribs.map((r) => ({ ...r, c: cents(r.amount) }));
      S.expenses = exps.map((r) => ({ ...r, c: cents(r.amount) }));
      S.loaded = true;
      if (S.screen === "app") renderApp();
    } catch (e) {
      toast(errMsg(e), true);
    } finally {
      refreshing = null;
      if (refreshAgain) { refreshAgain = false; refresh(); }
    }
  })();
  return refreshing;
}

let refreshTimer = null;
function scheduleRefresh(delay = 250) {
  clearTimeout(refreshTimer);
  refreshTimer = setTimeout(refresh, delay);
}

function subscribe() {
  if (S.channel) sb.removeChannel(S.channel);
  const id = S.hhId;
  const filter = `household_id=eq.${id}`;
  const ownRow = (p) => {
    const rid = p.old?.id || p.new?.id;
    return S.contributions.some((r) => r.id === rid) || S.expenses.some((r) => r.id === rid);
  };
  S.channel = sb.channel(`hh-${id}`)
    .on("postgres_changes", { event: "INSERT", schema: "public", table: "contributions", filter }, () => scheduleRefresh())
    .on("postgres_changes", { event: "UPDATE", schema: "public", table: "contributions", filter }, () => scheduleRefresh())
    .on("postgres_changes", { event: "INSERT", schema: "public", table: "expenses", filter }, () => scheduleRefresh())
    .on("postgres_changes", { event: "UPDATE", schema: "public", table: "expenses", filter }, () => scheduleRefresh())
    // Les suppressions ne sont pas filtrables côté Supabase : on vérifie l'identifiant.
    .on("postgres_changes", { event: "DELETE", schema: "public", table: "contributions" }, (p) => ownRow(p) && scheduleRefresh())
    .on("postgres_changes", { event: "DELETE", schema: "public", table: "expenses" }, (p) => ownRow(p) && scheduleRefresh())
    .on("postgres_changes", { event: "*", schema: "public", table: "members", filter }, () => scheduleRefresh())
    .on("postgres_changes", { event: "UPDATE", schema: "public", table: "households", filter: `id=eq.${id}` }, () => scheduleRefresh())
    .subscribe((status) => { if (status === "SUBSCRIBED") scheduleRefresh(50); });
}

document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible" && S.screen === "app") {
    if (S.month > currentMonth() || !months().includes(S.month)) S.month = currentMonth();
    scheduleRefresh(50);
  }
});
window.addEventListener("online", () => { S.online = true; if (S.screen === "app") { renderApp(); scheduleRefresh(50); } });
window.addEventListener("offline", () => { S.online = false; if (S.screen === "app") renderApp(); });
window.addEventListener("beforeinstallprompt", (e) => { e.preventDefault(); deferredInstall = e; if (S.screen === "app" && S.tab === "reglages") renderApp(); });

// =====================================================================
// Calculs
// =====================================================================

function months() {
  const hh = household();
  if (!hh) return [];
  const cur = currentMonth();
  const out = [];
  for (let m = hh.start_month; m <= cur; m = addMonths(m, 1)) out.push(m);
  return out;
}

function summaries() {
  const list = months();
  const map = new Map();
  let carry = 0;
  for (const m of list) {
    const contribs = S.contributions.filter((r) => r.month === m);
    const exps = S.expenses.filter((r) => r.month === m);
    const contrib = contribs.reduce((a, r) => a + r.c, 0);
    const spent = exps.reduce((a, r) => a + r.c, 0);
    const pot = carry + contrib;
    const remaining = pot - spent;
    map.set(m, { m, carry, contrib, spent, pot, remaining, contribs, exps });
    carry = remaining;
  }
  return map;
}

const memberName = (uid) => S.members.find((m) => m.user_id === uid)?.display_name || "Ancien membre";
const isMine = (r) => r.user_id === S.user?.id;
const isEditable = (r) => isMine(r) && r.month === currentMonth();
const byRecent = (a, b) => (b.day.localeCompare(a.day)) || (b.created_at.localeCompare(a.created_at));

// =====================================================================
// Rendu : écrans hors application
// =====================================================================

function brand(sub = "La cagnotte des courses de la coloc") {
  return `<div class="brand"><img src="/icons/icon-192.png" alt=""><div><h1>Courses du mois</h1><p>${esc(sub)}</p></div></div>`;
}

function renderConfigMissing() {
  S.screen = "config";
  $app.innerHTML = `<div class="page-simple">${brand()}<div class="card"><h3>Configuration manquante</h3>
    <p class="muted">L'adresse et la clé Supabase ne sont pas encore renseignées dans <code>config.js</code>.</p></div></div>`;
}

function renderFatal(msg) {
  S.screen = "fatal";
  $app.innerHTML = `<div class="page-simple">${brand()}<div class="card"><h3>Impossible de charger</h3>
    <p class="error-text">${esc(msg)}</p><button class="btn" data-action="reload">Réessayer</button>
    <button class="btn ghost" data-action="logout">Se déconnecter</button></div></div>`;
}

function renderAuth(mode = "login", notice = "") {
  S.screen = "auth";
  const inv = pendingInvite();
  const title = { login: "Connexion", signup: "Créer un compte", reset: "Mot de passe oublié" }[mode];
  $app.innerHTML = `<div class="page-simple">
    ${brand()}
    ${inv ? `<div class="card" style="background:var(--green-soft)"><strong>🎉 Tu as été invité dans un logement.</strong><div class="small muted">Crée ton compte (ou connecte-toi) pour le rejoindre.</div></div>` : ""}
    <div class="card">
      <h3>${title}</h3>
      ${notice ? `<p class="small" style="color:var(--green-2)">${esc(notice)}</p>` : ""}
      <form id="auth-form" novalidate>
        ${mode === "signup" ? `<label class="field"><span>Ton prénom</span><input type="text" name="name" autocomplete="given-name" maxlength="40" required placeholder="ex. Léa"></label>` : ""}
        <label class="field"><span>E-mail</span><input type="email" name="email" autocomplete="email" inputmode="email" required placeholder="toi@exemple.fr"></label>
        ${mode !== "reset" ? `<label class="field"><span>Mot de passe</span><input type="password" name="password" autocomplete="${mode === "signup" ? "new-password" : "current-password"}" minlength="6" required placeholder="6 caractères minimum"></label>` : ""}
        <p class="error-text hidden" id="auth-err"></p>
        <button class="btn" type="submit">${mode === "login" ? "Se connecter" : mode === "signup" ? "Créer mon compte" : "Recevoir un lien"}</button>
      </form>
      <div style="margin-top:14px;display:flex;flex-direction:column;align-items:flex-start;gap:2px">
        ${mode !== "login" ? `<button class="link" data-action="auth-mode" data-mode="login">J'ai déjà un compte</button>` : ""}
        ${mode !== "signup" ? `<button class="link" data-action="auth-mode" data-mode="signup">Créer un compte</button>` : ""}
        ${mode === "login" ? `<button class="link" data-action="auth-mode" data-mode="reset">Mot de passe oublié ?</button>` : ""}
      </div>
    </div>
  </div>`;
  const form = document.getElementById("auth-form");
  form.addEventListener("submit", async (ev) => {
    ev.preventDefault();
    const f = new FormData(form);
    const email = String(f.get("email") || "").trim();
    const password = String(f.get("password") || "");
    const name = String(f.get("name") || "").trim();
    const $err = document.getElementById("auth-err");
    const showErr = (m) => { $err.textContent = m; $err.classList.remove("hidden"); };
    if (!email) return showErr("Indique ton e-mail.");
    if (mode !== "reset" && password.length < 6) return showErr("Le mot de passe doit faire au moins 6 caractères.");
    if (mode === "signup" && !name) return showErr("Indique ton prénom.");
    const btn = form.querySelector("button[type=submit]");
    busy(btn, true);
    try {
      if (mode === "login") {
        const { error } = await sb.auth.signInWithPassword({ email, password });
        if (error) throw error;
      } else if (mode === "signup") {
        const { data, error } = await sb.auth.signUp({ email, password, options: { data: { display_name: name } } });
        if (error) throw error;
        if (!data.session) { renderAuth("login", "Compte créé ! Ouvre l'e-mail de confirmation reçu, puis reviens te connecter ici."); return; }
      } else {
        const { error } = await sb.auth.resetPasswordForEmail(email, { redirectTo: location.origin + "/" });
        if (error) throw error;
        renderAuth("login", "Si un compte existe pour cet e-mail, tu vas recevoir un lien pour choisir un nouveau mot de passe.");
        return;
      }
    } catch (e) {
      showErr(errMsg(e));
      busy(btn, false);
    }
  });
}

function renderRecovery() {
  S.screen = "recovery";
  $app.innerHTML = `<div class="page-simple">${brand()}<div class="card"><h3>Nouveau mot de passe</h3>
    <form id="rec-form"><label class="field"><span>Nouveau mot de passe</span><input type="password" name="password" autocomplete="new-password" minlength="6" required></label>
    <p class="error-text hidden" id="rec-err"></p><button class="btn" type="submit">Enregistrer</button></form></div></div>`;
  const form = document.getElementById("rec-form");
  form.addEventListener("submit", async (ev) => {
    ev.preventDefault();
    const password = String(new FormData(form).get("password") || "");
    const $err = document.getElementById("rec-err");
    if (password.length < 6) { $err.textContent = "6 caractères minimum."; $err.classList.remove("hidden"); return; }
    const btn = form.querySelector("button");
    busy(btn, true);
    const { error } = await sb.auth.updateUser({ password });
    if (error) { $err.textContent = errMsg(error); $err.classList.remove("hidden"); busy(btn, false); return; }
    toast("Mot de passe modifié ✅");
    S.screen = "loading";
    S.handledUserId = undefined;
    const { data } = await sb.auth.getSession();
    handleSession(data.session);
  });
}

const defaultName = () => S.user?.user_metadata?.display_name || S.households[0]?.my_name || "";

function renderOnboarding(canGoBack) {
  S.screen = "onboarding";
  $app.innerHTML = `<div class="page-simple">
    ${brand("Bienvenue ! Crée ton logement ou rejoins celui de tes colocs.")}
    <div class="card">
      <h3>Rejoindre un logement</h3>
      <p class="small muted" style="margin-top:-2px">Un coloc t'a envoyé un lien ou un code ? Saisis le code ici.</p>
      <form id="join-form">
        <label class="field"><span>Code d'invitation</span><input type="text" name="code" autocapitalize="characters" autocomplete="off" maxlength="12" placeholder="ex. K7M2QX9P" style="letter-spacing:.12em;text-transform:uppercase"></label>
        <label class="field"><span>Ton prénom</span><input type="text" name="name" maxlength="40" value="${esc(defaultName())}"></label>
        <button class="btn" type="submit">Rejoindre</button>
      </form>
    </div>
    <div class="card">
      <h3>Créer un logement</h3>
      <form id="create-form">
        <label class="field"><span>Nom du logement</span><input type="text" name="hname" maxlength="60" placeholder="ex. Coloc rue Oberkampf"></label>
        <label class="field"><span>Ton prénom</span><input type="text" name="name" maxlength="40" value="${esc(defaultName())}"></label>
        <button class="btn secondary" type="submit">Créer le logement</button>
      </form>
    </div>
    ${canGoBack ? `<button class="btn ghost" data-action="back-to-app">← Retour</button>` : `<button class="btn ghost" data-action="logout">Se déconnecter</button>`}
  </div>`;

  document.getElementById("join-form").addEventListener("submit", async (ev) => {
    ev.preventDefault();
    const f = new FormData(ev.target);
    const code = String(f.get("code") || "").trim().toUpperCase();
    const name = String(f.get("name") || "").trim();
    if (!code) return toast("Saisis le code d'invitation.", true);
    if (!name) return toast("Indique ton prénom.", true);
    await doJoin(code, name, ev.target.querySelector("button"));
  });
  document.getElementById("create-form").addEventListener("submit", async (ev) => {
    ev.preventDefault();
    const f = new FormData(ev.target);
    const hname = String(f.get("hname") || "").trim();
    const name = String(f.get("name") || "").trim();
    if (!hname) return toast("Donne un nom au logement.", true);
    if (!name) return toast("Indique ton prénom.", true);
    const btn = ev.target.querySelector("button");
    busy(btn, true);
    const { data, error } = await sb.rpc("create_household", { p_name: hname, p_display_name: name });
    if (error) { busy(btn, false); return toast(errMsg(error), true); }
    toast("Logement créé 🎉 Invite tes colocs depuis Réglages.");
    await enterApp(data);
  });
}

async function doJoin(code, name, btn) {
  busy(btn, true);
  const { data, error } = await sb.rpc("join_household", { p_code: code, p_display_name: name });
  if (error) { busy(btn, false); toast(errMsg(error), true); return; }
  clearInvite();
  toast("Bienvenue dans le logement 🎉");
  await enterApp(data);
}

async function renderJoin(code) {
  S.screen = "join";
  $app.innerHTML = `<div class="splash"><p>Vérification de l'invitation…</p></div>`;
  const { data, error } = await sb.rpc("invite_info", { p_code: code });
  const info = data && data[0];
  if (error || !info) {
    clearInvite();
    toast(error ? errMsg(error) : "Ce lien d'invitation n'est plus valide. Demande un nouveau lien.", true);
    await enterApp();
    return;
  }
  const already = S.households.length && S.households.some((h) => h.invite_code === code);
  if (already) { clearInvite(); const h = S.households.find((x) => x.invite_code === code); await openHousehold(h.id); return; }
  $app.innerHTML = `<div class="page-simple">
    ${brand("Invitation")}
    <div class="card">
      <h3>Rejoindre « ${esc(info.name)} »</h3>
      <p class="muted small" style="margin-top:-2px">${info.member_count} colocataire${info.member_count > 1 ? "s" : ""} déjà inscrit${info.member_count > 1 ? "s" : ""}.</p>
      <form id="join2">
        <label class="field"><span>Ton prénom (visible par tes colocs)</span><input type="text" name="name" maxlength="40" value="${esc(defaultName())}" required></label>
        <button class="btn" type="submit">Rejoindre le logement</button>
      </form>
      <button class="btn ghost" data-action="cancel-invite" style="margin-top:6px">Ignorer cette invitation</button>
    </div>
  </div>`;
  document.getElementById("join2").addEventListener("submit", async (ev) => {
    ev.preventDefault();
    const name = String(new FormData(ev.target).get("name") || "").trim();
    if (!name) return toast("Indique ton prénom.", true);
    await doJoin(code, name, ev.target.querySelector("button"));
  });
}

// =====================================================================
// Rendu : application
// =====================================================================

function renderApp() {
  if (S.screen !== "app") return;
  // Ne pas écraser un champ en cours de saisie (ex. Réglages) : on rafraîchira à la sortie du champ.
  const a = document.activeElement;
  if (a && $app.contains(a) && /INPUT|TEXTAREA|SELECT/.test(a.tagName)) { S.renderPending = true; return; }
  S.renderPending = false;

  const hh = household();
  if (!hh) return;
  const views = { mois: viewMonth, depenses: viewExpenses, historique: viewHistory, reglages: viewSettings };
  const body = S.loaded ? views[S.tab]() : `<div class="empty"><span class="ico">⏳</span>Chargement…</div>`;
  const navBtn = (tab, icon, label) => `<button data-action="tab" data-tab="${tab}" class="${S.tab === tab ? "active" : ""}" aria-label="${label}">${ICONS[icon]}<span>${label}</span></button>`;

  $app.innerHTML = `<div class="shell">
    <header class="topbar">
      <div class="title"><small>Logement</small><strong>${esc(hh.name)}</strong></div>
      ${S.online ? "" : `<span class="offline-pill">Hors ligne</span>`}
    </header>
    <main class="content">${body}</main>
    <nav class="nav">
      ${navBtn("mois", "home", "Mois")}
      ${navBtn("depenses", "cart", "Dépenses")}
      <button class="fab-wrap" data-action="add" aria-label="Ajouter"><span class="fab">${ICONS.plus}</span></button>
      ${navBtn("historique", "clock", "Historique")}
      ${navBtn("reglages", "gear", "Réglages")}
    </nav>
  </div>`;
}

$app.addEventListener("focusout", () => setTimeout(() => { if (S.renderPending) renderApp(); }, 0));

function monthBar() {
  const list = months();
  const i = list.indexOf(S.month);
  const locked = S.month !== currentMonth();
  return `<div class="monthbar">
    <button data-action="month" data-dir="-1" ${i <= 0 ? "disabled" : ""} aria-label="Mois précédent">‹</button>
    <div class="label"><strong>${esc(monthLabel(S.month))}</strong>
      ${locked ? `<span class="badge locked">🔒 Mois clôturé</span>` : `<span class="badge">● En cours</span>`}</div>
    <button data-action="month" data-dir="1" ${i >= list.length - 1 ? "disabled" : ""} aria-label="Mois suivant">›</button>
  </div>`;
}

function viewMonth() {
  const sums = summaries();
  const s = sums.get(S.month);
  if (!s) { S.month = currentMonth(); return viewMonth(); }
  const isCurrent = S.month === currentMonth();
  const prev = addMonths(S.month, -1);
  const isFirst = S.month === household().start_month;
  const pct = s.pot > 0 ? Math.min(100, Math.max(0, (s.spent / s.pot) * 100)) : 0;

  const uids = [...new Set([...S.members.map((m) => m.user_id), ...s.contribs.map((r) => r.user_id)])];
  const perUser = uids.map((uid) => {
    const rows = s.contribs.filter((r) => r.user_id === uid);
    return { uid, total: rows.reduce((a, r) => a + r.c, 0), n: rows.length };
  });
  perUser.sort((a, b) => b.total - a.total);

  const myTotal = perUser.find((p) => p.uid === S.user.id)?.total || 0;
  const versements = [...s.contribs].sort(byRecent);
  const lastExp = [...s.exps].sort(byRecent).slice(0, 4);

  return `
  ${monthBar()}
  <section class="hero">
    <div class="k">${isCurrent ? "Il reste dans la cagnotte" : "Reste en fin de mois"}</div>
    <div class="big num">${fmt(s.remaining)}</div>
    <div class="bar"><i style="width:${pct.toFixed(1)}%"></i></div>
    <div class="bar-legend num"><span>Dépensé ${fmt(s.spent)}</span><span>sur ${fmt(s.pot)}</span></div>
  </section>

  ${isCurrent && myTotal === 0 ? `<div class="card" style="background:var(--green-soft)">
    <h3 style="margin-bottom:4px">Tu n'as pas encore versé ta part ce mois-ci</h3>
    <p class="small muted" style="margin:0 0 12px">Indique combien tu mets dans la cagnotte de ${esc(monthShort(S.month))}.</p>
    <button class="btn" data-action="add" data-kind="contribution">Ajouter ma contribution</button></div>` : ""}

  <section class="card">
    <h2>Détail du mois</h2>
    <ul class="breakdown num">
      <li><span>Reste reporté ${isFirst ? "<span class='muted small'>(premier mois)</span>" : `de ${esc(monthShort(prev))}`}</span><span>${fmt(s.carry)}</span></li>
      <li><span>Contributions du mois</span><span class="plus">${fmtSigned(s.contrib)}</span></li>
      <li><span><strong>Cagnotte totale</strong></span><strong>${fmt(s.pot)}</strong></li>
      <li><span>Dépenses du mois</span><span class="minus">${s.spent ? fmtSigned(-s.spent) : fmt(0)}</span></li>
      <li class="total"><span>Montant restant</span><span>${fmt(s.remaining)}</span></li>
    </ul>
  </section>

  <section class="card">
    <h2>Contributions</h2>
    <ul class="list">
      ${perUser.map((p) => `<li class="row">${avatar(p.uid)}<div class="main"><strong>${esc(memberName(p.uid))}${p.uid === S.user.id ? '<span class="mine-tag">toi</span>' : ""}</strong>
        <span>${p.n ? `${p.n} versement${p.n > 1 ? "s" : ""}` : "Pas encore versé"}</span></div><span class="amt num ${p.total ? "plus" : "muted"}">${fmt(p.total)}</span></li>`).join("")}
    </ul>
    ${versements.length ? `<details class="help" style="margin-top:6px"><summary>Voir les ${versements.length} versement${versements.length > 1 ? "s" : ""}</summary>
      <ul class="list">${versements.map(contribRow).join("")}</ul></details>` : ""}
    ${isCurrent ? `<button class="btn secondary" data-action="add" data-kind="contribution" style="margin-top:10px">+ Ajouter une contribution</button>` : ""}
  </section>

  <section class="card">
    <h2>Dernières dépenses</h2>
    ${lastExp.length ? `<ul class="list">${lastExp.map(expenseRow).join("")}</ul>
      ${s.exps.length > lastExp.length ? `<button class="btn ghost" data-action="tab" data-tab="depenses">Voir les ${s.exps.length} dépenses →</button>` : ""}`
      : `<div class="empty"><span class="ico">🛒</span>Aucune dépense ${isCurrent ? "pour l'instant" : "ce mois-là"}.</div>`}
  </section>`;
}

function contribRow(r) {
  const edit = isEditable(r);
  return `<li class="row ${edit ? "tappable" : ""}" ${edit ? `data-action="edit" data-kind="contribution" data-id="${r.id}"` : ""}>
    ${avatar(r.user_id)}
    <div class="main"><strong>${esc(memberName(r.user_id))}${isMine(r) ? '<span class="mine-tag">toi</span>' : ""}</strong>
      <span>${esc(dayShort(r.day))}${r.note ? " · " + esc(r.note) : ""}</span></div>
    <span class="amt num plus">${fmtSigned(r.c)}</span>${edit ? '<span class="chev">›</span>' : ""}
  </li>`;
}

function expenseRow(r) {
  const edit = isEditable(r);
  const view = !edit && r.photo_path;
  const attrs = edit ? `data-action="edit" data-kind="expense" data-id="${r.id}"` : view ? `data-action="photo" data-id="${r.id}"` : "";
  return `<li class="row ${edit || view ? "tappable" : ""}" ${attrs}>
    ${avatar(r.user_id)}
    <div class="main"><strong>${r.photo_path ? '<span class="photo-ico" aria-label="Avec photo">📷</span>' : ""}${esc(r.description)}</strong>
      <span>${esc(memberName(r.user_id))}${isMine(r) ? " (toi)" : ""} · ${esc(dayShort(r.day))}</span></div>
    <span class="amt num minus">${fmtSigned(-r.c)}</span>${edit ? '<span class="chev">›</span>' : ""}
  </li>`;
}

function viewExpenses() {
  const s = summaries().get(S.month);
  if (!s) { S.month = currentMonth(); return viewExpenses(); }
  const isCurrent = S.month === currentMonth();
  const rows = [...s.exps].sort(byRecent);
  const groups = [];
  for (const r of rows) {
    const g = groups[groups.length - 1];
    if (g && g.day === r.day) g.rows.push(r); else groups.push({ day: r.day, rows: [r] });
  }
  return `
  ${monthBar()}
  <section class="card">
    <div style="display:flex;justify-content:space-between;align-items:baseline">
      <span class="muted">${rows.length} dépense${rows.length > 1 ? "s" : ""}</span>
      <strong class="num minus" style="font-size:22px">${fmt(s.spent)}</strong>
    </div>
    <div class="small muted" style="margin-top:4px">Reste : <strong class="num" style="color:var(--ink)">${fmt(s.remaining)}</strong> sur ${fmt(s.pot)}</div>
  </section>
  ${rows.length ? groups.map((g) => `<div class="day-head">${esc(dayLabel(g.day))}</div>
    <section class="card" style="padding:4px 16px"><ul class="list">${g.rows.map(expenseRow).join("")}</ul></section>`).join("")
    : `<section class="card"><div class="empty"><span class="ico">🧾</span>Aucune dépense ${isCurrent ? "ce mois-ci pour l'instant" : "ce mois-là"}.</div>
      ${isCurrent ? `<button class="btn" data-action="add" data-kind="expense">Ajouter une dépense</button>` : ""}</section>`}
  ${isCurrent && rows.length ? `<p class="small muted" style="text-align:center">Touche une de tes dépenses pour la modifier ou la supprimer.</p>` : ""}`;
}

function viewHistory() {
  const sums = [...summaries().values()].reverse();
  return `
  <h2 style="font-size:22px;margin:8px 2px 14px">Historique</h2>
  ${sums.map((s) => `<button class="hist-card" data-action="goto-month" data-month="${s.m}">
      <div class="top"><strong>${esc(monthLabel(s.m))}</strong>${s.m === currentMonth() ? `<span class="badge">En cours</span>` : `<span class="badge locked">🔒 Clôturé</span>`}</div>
      <div class="hist-grid num">
        <div><span class="lab">Report</span><span>${fmt(s.carry)}</span></div>
        <div><span class="lab">Versé</span><span class="plus">${fmt(s.contrib)}</span></div>
        <div><span class="lab">Dépensé</span><span class="minus">${fmt(s.spent)}</span></div>
        <div><span class="lab">Reste</span><strong>${fmt(s.remaining)}</strong></div>
      </div>
    </button>`).join("")}
  <p class="small muted" style="text-align:center">Le reste de chaque mois est reporté automatiquement sur le mois suivant.</p>`;
}

function viewSettings() {
  const hh = household();
  const me = S.members.find((m) => m.user_id === S.user.id);
  const isCreator = hh.created_by === S.user.id;
  const isIOS = /iphone|ipad|ipod/i.test(navigator.userAgent);
  const standalone = window.matchMedia("(display-mode: standalone)").matches || navigator.standalone;
  return `
  <h2 style="font-size:22px;margin:8px 2px 14px">Réglages</h2>

  <section class="card">
    <h2>Inviter des colocataires</h2>
    <div class="invite-box">
      <div class="small muted">Code d'invitation</div>
      <div class="code">${esc(hh.invite_code)}</div>
      <div class="url">${esc(inviteUrl(hh.invite_code))}</div>
    </div>
    <div class="btn-row">
      ${navigator.share ? `<button class="btn" data-action="share-invite">Partager le lien</button>` : ""}
      <button class="btn ${navigator.share ? "secondary" : ""}" data-action="copy-invite">Copier le lien</button>
    </div>
    ${isCreator ? `<button class="link small" data-action="regen-invite" style="margin-top:10px">Changer le code (l'ancien lien ne marchera plus)</button>` : ""}
  </section>

  <section class="card">
    <h2>Colocataires (${S.members.length})</h2>
    <ul class="list">${S.members.map((m) => `<li class="row">${avatar(m.user_id)}<div class="main"><strong>${esc(m.display_name)}${m.user_id === S.user.id ? '<span class="mine-tag">toi</span>' : ""}</strong>
      <span>${m.user_id === hh.created_by ? "A créé le logement" : "Membre depuis " + esc(new Date(m.joined_at).toLocaleDateString("fr-FR", { month: "long", year: "numeric" }))}</span></div></li>`).join("")}</ul>
  </section>

  <section class="card">
    <h2>Mon profil</h2>
    <form id="name-form">
      <label class="field"><span>Mon prénom dans ce logement</span><input type="text" name="name" maxlength="40" value="${esc(me?.display_name || "")}"></label>
      <button class="btn secondary" type="submit">Enregistrer</button>
    </form>
    <p class="small muted" style="margin:12px 0 0">Connecté avec ${esc(S.user.email || "")}</p>
  </section>

  ${standalone ? "" : `<section class="card">
    <h2>Installer l'appli</h2>
    ${deferredInstall ? `<button class="btn" data-action="install">Installer sur cet appareil</button>` : ""}
    <details class="help" ${isIOS ? "open" : ""}><summary>Sur iPhone (Safari)</summary>
      <ol class="steps small"><li>Ouvre ce site dans <strong>Safari</strong>.</li><li>Touche le bouton <strong>Partager</strong> (carré avec une flèche vers le haut).</li>
      <li>Choisis <strong>Sur l'écran d'accueil</strong>, puis <strong>Ajouter</strong>.</li></ol></details>
    <details class="help" ${!isIOS ? "open" : ""}><summary>Sur Android (Chrome)</summary>
      <ol class="steps small"><li>Touche le menu <strong>⋮</strong> en haut à droite.</li><li>Choisis <strong>Installer l'application</strong> (ou <strong>Ajouter à l'écran d'accueil</strong>).</li>
      <li>Confirme avec <strong>Installer</strong>.</li></ol></details>
  </section>`}

  <section class="card">
    <h2>Logements</h2>
    ${S.households.length > 1 ? `<ul class="list">${S.households.map((h) => `<li class="row tappable" data-action="switch-hh" data-id="${h.id}"><div class="main"><strong>${esc(h.name)}</strong><span>${h.id === S.hhId ? "Logement affiché" : "Toucher pour afficher"}</span></div>${h.id === S.hhId ? "✓" : '<span class="chev">›</span>'}</li>`).join("")}</ul>` : ""}
    <button class="btn secondary" data-action="onboarding" style="margin-top:8px">Créer ou rejoindre un autre logement</button>
  </section>

  <button class="btn danger" data-action="logout" style="margin-bottom:10px">Se déconnecter</button>
  <p class="small muted" style="text-align:center">Courses du mois · v1.1</p>`;
}

// Formulaire du profil (délégué)
$app.addEventListener("submit", async (ev) => {
  if (ev.target.id !== "name-form") return;
  ev.preventDefault();
  const name = String(new FormData(ev.target).get("name") || "").trim();
  if (!name) return toast("Le prénom ne peut pas être vide.", true);
  const btn = ev.target.querySelector("button");
  busy(btn, true);
  const { error } = await sb.from("members").update({ display_name: name }).eq("household_id", S.hhId).eq("user_id", S.user.id);
  busy(btn, false);
  if (error) return toast(errMsg(error), true);
  btn.blur();
  toast("Prénom enregistré ✅");
  await refresh();
});

// =====================================================================
// Feuille d'ajout / modification
// =====================================================================

function closeSheet() { $sheet.innerHTML = ""; document.body.style.overflow = ""; }

function openEntrySheet(kind = "expense", entry = null) {
  const cur = currentMonth();
  const today = parisToday();
  const sums = summaries();
  const remainingNow = sums.get(cur)?.remaining ?? 0;
  const editing = !!entry;
  let k = kind;
  // Photo : none | existing (déjà enregistrée) | new (choisie, pas encore envoyée)
  const photo = { kind: editing && entry.photo_path ? "existing" : "none", blob: null, url: null };
  const setPreview = () => {
    const img = $sheet.querySelector(".photo-prev img");
    if (img && photo.url) img.src = photo.url;
  };
  if (photo.kind === "existing") photoUrl(entry.photo_path).then((u) => { if (photo.kind === "existing") { photo.url = u; setPreview(); } }).catch(() => {});

  const draw = () => {
    const isExp = k === "expense";
    const avail = isExp ? remainingNow + (editing ? entry.c : 0) : null;
    $sheet.innerHTML = `
      <div class="backdrop" data-action="close-sheet"></div>
      <div class="sheet" role="dialog" aria-modal="true" aria-label="${editing ? "Modifier" : "Ajouter"}">
        <div class="grab"></div>
        ${editing ? `<h2>${isExp ? "Modifier la dépense" : "Modifier la contribution"}</h2>` : `
          <div class="segmented ${k}">
            <button type="button" data-k="expense" class="${isExp ? "active" : ""}">🛒 Dépense</button>
            <button type="button" data-k="contribution" class="${!isExp ? "active" : ""}">💶 Contribution</button>
          </div>`}
        ${isExp ? `<p class="avail muted">Disponible dans la cagnotte : <strong class="num" style="color:var(--ink)">${fmt(avail)}</strong></p>`
                : `<p class="avail muted">Montant que tu mets dans la cagnotte de ${esc(monthShort(cur))}.</p>`}
        <form id="entry-form" novalidate>
          <label class="field"><span>Montant</span>
            <div class="amount-input"><input type="text" name="amount" inputmode="decimal" autocomplete="off" placeholder="0" value="${editing ? centsToInput(entry.c) : ""}" required></div>
          </label>
          ${isExp ? `<label class="field"><span>Description <span class="muted">(obligatoire)</span></span>
              <input type="text" name="text" maxlength="200" placeholder="ex. Courses Lidl, marché…" value="${esc(editing ? entry.description : "")}" required></label>`
            : `<label class="field"><span>Note <span class="muted">(facultatif)</span></span>
              <input type="text" name="text" maxlength="120" placeholder="ex. virement Lydia" value="${esc(editing ? entry.note || "" : "")}"></label>`}
          ${isExp ? `<div class="field"><span class="field-lab">Photo <span class="muted">(facultatif)</span></span>
              ${photo.kind === "none"
                ? `<label class="photo-add"><input type="file" accept="image/*" data-photo-input class="visually-hidden">📷 Ajouter une photo <span class="muted small">(ticket, courses…)</span></label>`
                : `<div class="photo-prev"><img alt="Photo de la dépense" ${photo.url ? `src="${esc(photo.url)}"` : ""}>
                    <button type="button" class="photo-x" data-photo-remove aria-label="Retirer la photo">✕</button></div>`}
            </div>` : ""}
          <label class="field"><span>Date</span>
            <input type="date" name="day" min="${cur}" max="${lastDay(cur)}" value="${editing ? entry.day : today}" required></label>
          <p class="error-text hidden" id="entry-err"></p>
          <button class="btn ${isExp ? "minus" : ""}" type="submit">${editing ? "Enregistrer" : isExp ? "Ajouter la dépense" : "Ajouter ma contribution"}</button>
          ${editing ? `<button class="btn danger" type="button" data-del style="margin-top:10px">Supprimer</button>` : ""}
          <button class="btn ghost" type="button" data-action="close-sheet" style="margin-top:4px">Annuler</button>
        </form>
      </div>`;
    document.body.style.overflow = "hidden";

    $sheet.querySelectorAll(".segmented button").forEach((b) => b.addEventListener("click", () => {
      const amt = $sheet.querySelector("[name=amount]").value;
      k = b.dataset.k; draw();
      $sheet.querySelector("[name=amount]").value = amt;
    }));

    const form = document.getElementById("entry-form");
    const $err = document.getElementById("entry-err");
    const showErr = (m) => { $err.textContent = m; $err.classList.remove("hidden"); };

    // Redessine la feuille en gardant ce qui a déjà été saisi
    const redraw = () => {
      const vals = { amount: form.amount.value, text: form.text.value, day: form.day.value };
      draw();
      const f2 = document.getElementById("entry-form");
      f2.amount.value = vals.amount; f2.text.value = vals.text; f2.day.value = vals.day;
    };
    const fileInput = form.querySelector("[data-photo-input]");
    if (fileInput) fileInput.addEventListener("change", async () => {
      const file = fileInput.files && fileInput.files[0];
      if (!file) return;
      try {
        const blob = await compressImage(file);
        if (photo.kind === "new" && photo.url) URL.revokeObjectURL(photo.url);
        Object.assign(photo, { kind: "new", blob, url: URL.createObjectURL(blob) });
        redraw();
      } catch (e) { showErr(errMsg(e)); }
    });
    const prevImg = form.querySelector(".photo-prev img");
    if (prevImg && photo.kind === "existing") prevImg.addEventListener("click", () => openViewer(entry.photo_path, entry.description));
    const rmBtn = form.querySelector("[data-photo-remove]");
    if (rmBtn) rmBtn.addEventListener("click", () => {
      if (photo.kind === "new" && photo.url) URL.revokeObjectURL(photo.url);
      Object.assign(photo, { kind: "none", blob: null, url: null });
      redraw();
    });
    setTimeout(() => { if (!editing) form.amount.focus(); }, 280);

    form.addEventListener("submit", async (ev) => {
      ev.preventDefault();
      const c = parseAmount(form.amount.value);
      const text = form.text.value.trim();
      const day = form.day.value;
      if (c === null) return showErr("Montant invalide. Exemple : 42,50");
      if (isExp && !text) return showErr("La description est obligatoire.");
      if (!day || monthOf(day) !== cur) return showErr(`La date doit être en ${monthLabel(cur)}.`);
      if (isExp && c > avail) return showErr(`Cagnotte insuffisante : il ne reste que ${fmt(Math.max(0, avail))}.`);
      if (!isExp && editing && c < entry.c && remainingNow - (entry.c - c) < 0)
        return showErr(`Impossible : la cagnotte passerait sous 0 €. Tu peux baisser ta contribution de ${fmt(Math.max(0, remainingNow))} au maximum.`);
      if (!S.online) return showErr("Pas de connexion internet.");

      const amount = (c / 100).toFixed(2);
      const tbl = isExp ? "expenses" : "contributions";
      const payload = isExp ? { amount, day, description: text } : { amount, day, note: text || null };
      const btn = form.querySelector("button[type=submit]");
      const oldPath = editing && isExp ? entry.photo_path || null : null;
      let newPath = null;
      if (isExp && photo.kind === "new") {
        busy(btn, true, "Envoi de la photo…");
        try { newPath = await uploadPhoto(photo.blob); }
        catch (e) { busy(btn, false); return showErr("La photo n'a pas pu être envoyée : " + errMsg(e)); }
        payload.photo_path = newPath;
        btn.textContent = "Patiente…";
      } else {
        busy(btn, true);
        if (isExp && photo.kind === "none" && oldPath) payload.photo_path = null;
      }
      const q = editing
        ? sb.from(tbl).update(payload).eq("id", entry.id).select("id")
        : sb.from(tbl).insert({ ...payload, household_id: S.hhId, user_id: S.user.id }).select("id");
      const { data, error } = await q;
      if (error || (editing && !data?.length)) {
        removePhotoFile(newPath);
        busy(btn, false);
        return showErr(error ? errMsg(error) : "Modification impossible.");
      }
      if (oldPath && "photo_path" in payload && payload.photo_path !== oldPath) removePhotoFile(oldPath);
      if (photo.kind === "new" && photo.url) URL.revokeObjectURL(photo.url);
      closeSheet();
      S.month = cur;
      toast(editing ? "Modification enregistrée ✅" : isExp ? "Dépense ajoutée ✅" : "Contribution ajoutée ✅");
      await refresh();
    });

    const table = () => (k === "expense" ? "expenses" : "contributions");
    const del = form.querySelector("[data-del]");
    if (del) del.addEventListener("click", async () => {
      if (!isExp && remainingNow - entry.c < 0)
        return showErr("Impossible de supprimer : la cagnotte passerait sous 0 €.");
      if (del.dataset.confirm !== "1") { del.dataset.confirm = "1"; del.textContent = "Confirmer la suppression"; return; }
      busy(del, true);
      const { data, error } = await sb.from(table()).delete().eq("id", entry.id).select("id");
      if (error || !data?.length) { busy(del, false); return showErr(error ? errMsg(error) : "Suppression impossible."); }
      if (isExp) removePhotoFile(entry.photo_path);
      closeSheet();
      toast("Supprimé 🗑️");
      await refresh();
    });
  };
  draw();
}

// =====================================================================
// Actions (délégation des clics)
// =====================================================================

const actions = {
  "reload": () => location.reload(),
  "logout": async () => { await sb.auth.signOut(); localStorage.removeItem("hhId"); },
  "auth-mode": (el) => renderAuth(el.dataset.mode),
  "tab": (el) => { S.tab = el.dataset.tab; renderApp(); window.scrollTo(0, 0); },
  "month": (el) => {
    const list = months();
    const i = list.indexOf(S.month) + Number(el.dataset.dir);
    if (i >= 0 && i < list.length) { S.month = list[i]; renderApp(); }
  },
  "goto-month": (el) => { S.month = el.dataset.month; S.tab = "mois"; renderApp(); window.scrollTo(0, 0); },
  "add": (el) => openEntrySheet(el.dataset.kind || "expense"),
  "edit": (el) => {
    const list = el.dataset.kind === "expense" ? S.expenses : S.contributions;
    const entry = list.find((r) => r.id === el.dataset.id);
    if (entry && isEditable(entry)) openEntrySheet(el.dataset.kind, entry);
  },
  "close-sheet": () => closeSheet(),
  "photo": (el) => {
    const r = S.expenses.find((x) => x.id === el.dataset.id);
    if (r?.photo_path) openViewer(r.photo_path, `${r.description} · ${fmt(r.c)} · ${memberName(r.user_id)}, ${dayShort(r.day)}`);
  },
  "close-viewer": () => closeViewer(),
  "copy-invite": async () => {
    const url = inviteUrl(household().invite_code);
    try { await navigator.clipboard.writeText(url); toast("Lien copié 📋 Envoie-le à tes colocs."); }
    catch { prompt("Copie ce lien :", url); }
  },
  "share-invite": async () => {
    const hh = household();
    try {
      await navigator.share({ title: "Courses du mois", text: `Rejoins « ${hh.name} » pour gérer la cagnotte des courses (code ${hh.invite_code}) :`, url: inviteUrl(hh.invite_code) });
    } catch { /* partage annulé */ }
  },
  "regen-invite": async (el) => {
    if (el.dataset.confirm !== "1") { el.dataset.confirm = "1"; el.textContent = "Touche encore pour confirmer"; return; }
    const { error } = await sb.rpc("regenerate_invite", { p_household: S.hhId });
    if (error) return toast(errMsg(error), true);
    toast("Nouveau code créé ✅");
    await refresh();
  },
  "install": async () => {
    if (!deferredInstall) return;
    deferredInstall.prompt();
    await deferredInstall.userChoice.catch(() => {});
    deferredInstall = null;
    renderApp();
  },
  "switch-hh": (el) => { if (el.dataset.id !== S.hhId) openHousehold(el.dataset.id); },
  "onboarding": () => renderOnboarding(true),
  "back-to-app": () => { S.screen = "app"; renderApp(); },
  "cancel-invite": async () => { clearInvite(); await enterApp(); },
};

document.addEventListener("click", (ev) => {
  const el = ev.target.closest("[data-action]");
  if (!el) return;
  const fn = actions[el.dataset.action];
  if (fn) { ev.preventDefault(); fn(el); }
});
document.addEventListener("keydown", (ev) => {
  if (ev.key !== "Escape") return;
  if (document.getElementById("viewer-root")) closeViewer();
  else if ($sheet.innerHTML) closeSheet();
});

boot().catch((e) => renderFatal(errMsg(e)));
