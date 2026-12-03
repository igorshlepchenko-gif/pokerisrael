/**
 * Doubleup Club Scraper
 * Runs on any machine with Node — headless-renders the Doubleup Monday.com schedule form
 * (a client-side SPA with real Cloudflare bot-detection against datacenter IPs, confirmed
 * 2026-07-27 — must run from a residential IP, never Railway) once daily at 22:00 and POSTs
 * the parsed tournament list to the main server, which handles add/update/remove diffing
 * (see server/services/doubleupSync.js).
 *
 * Setup:
 *   npm install
 *   node index.js
 *
 * Runs an immediate sync on startup, then every day at 22:00. Output is logged to runs.log.
 */

const fs = require('fs');
const path = require('path');
const https = require('https');
const http = require('http');
const puppeteer = require('puppeteer');
const { parseDoubleupText } = require('./parse');

const BASE_URL = process.env.BASE_URL || 'https://www.pokerisrael.org';
const SYNC_URL = process.env.SYNC_URL || `${BASE_URL}/api/agent/doubleup-sync`;
const TARGET_URL = process.env.TARGET_URL || 'https://wkf.ms/4cY3pvm';
// חייב להתאים ל-AGENT_SECRET בסביבת השרת — בלעדיו הבקשות מהסקריפט הזה יידחו ב-401/503
const AGENT_SECRET = process.env.AGENT_SECRET || '';

function postJSON(targetUrl, data) {
  return new Promise((resolve) => {
    const payload = JSON.stringify(data);
    const url = new URL(targetUrl);
    const mod = url.protocol === 'https:' ? https : http;
    const req = mod.request({
      hostname: url.hostname,
      port: url.port || (url.protocol === 'https:' ? 443 : 80),
      path: url.pathname,
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(payload),
        'X-Agent-Secret': AGENT_SECRET,
      },
    }, (res) => {
      let body = '';
      res.on('data', c => body += c);
      res.on('end', () => resolve({ status: res.statusCode, body }));
    });
    req.setTimeout(60000, () => req.destroy(new Error('server timeout')));
    req.on('error', (e) => resolve({ status: 0, body: e.message }));
    req.write(payload);
    req.end();
  });
}

// ה-transcript של run-forever.ps1 לא קולט פלט של node, לכן כותבים לוג משלנו
const LOG_FILE = path.join(__dirname, 'runs.log');
function log(msg) {
  console.log(msg);
  try { fs.appendFileSync(LOG_FILE, `[${new Date().toLocaleString('he-IL')}] ${msg}\n`); } catch {}
}

// מחזיר true רק אם השרת אישר את הסנכרון
async function scrapeOnce() {
  log(`🔍 סורק את ${TARGET_URL}...`);
  let browser;
  try {
    browser = await puppeteer.launch({ headless: true });
    const page = await browser.newPage();
    await page.setUserAgent(
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36'
    );
    await page.goto(TARGET_URL, { waitUntil: 'networkidle0', timeout: 30000 });
    await new Promise(r => setTimeout(r, 2000)); // let any late client-side fetch settle

    const text = await page.evaluate(() => document.body.innerText);
    const tournaments = parseDoubleupText(text);
    log(`נמצאו ${tournaments.length} טורנירים — שולח לשרת...`);

    if (tournaments.length === 0) {
      log('⚠️ 0 טורנירים נמצאו — לא שולח (כנראה שגיאת פרסינג או חסימה, לא באמת ריק)');
      return false;
    }

    const { status, body } = await postJSON(SYNC_URL, { tournaments });
    log(`${status === 200 ? '✅' : '⚠️'} תגובת שרת (${status}): ${body}`);
    return status === 200;
  } catch (e) {
    log(`❌ שגיאה: ${e.message}`);
    return false;
  } finally {
    if (browser) await browser.close().catch(() => {});
  }
}

// תזמון: בודקים כל דקה אם יש סנכרון מוצלח מאז 22:00 האחרון. כך ריצה שפוספסה
// (שינה, השהיית תהליך) מושלמת, וריצה שנכשלה מנוסה שוב כל RETRY_MS.
const RUN_HOUR = 22;
const RETRY_MS = 15 * 60 * 1000;
let lastSuccess = 0;
let lastAttempt = 0;
let running = false;

function lastSlot(now) {
  const d = new Date(now);
  d.setHours(RUN_HOUR, 0, 0, 0);
  if (d.getTime() > now) d.setDate(d.getDate() - 1);
  return d.getTime();
}

async function tick() {
  const now = Date.now();
  const slot = lastSlot(now);
  if (running || lastSuccess >= slot) return;
  // ניסיון שנעשה לפני תחילת המשבצת הנוכחית לא מעכב אותה
  if (lastAttempt >= slot && now - lastAttempt < RETRY_MS) return;
  running = true;
  lastAttempt = now;
  try {
    if (await scrapeOnce()) lastSuccess = Date.now();
  } catch (e) {
    log(`❌ שגיאה: ${e.message}`);
  } finally {
    running = false;
  }
}

log(`🃏 Doubleup Scraper עלה — יעד: ${TARGET_URL}, שרת: ${SYNC_URL}`);
tick(); // ריצה מיידית בעלייה
setInterval(tick, 60 * 1000);
