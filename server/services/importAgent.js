/**
 * PokerIsrael Import Agent
 * Daily routine: reads Telegram channels + WhatsApp webhook messages,
 * parses them with Groq AI, creates pending imports, notifies admin via Telegram.
 *
 * Setup:
 *   TELEGRAM_BOT_TOKEN   — from @BotFather
 *   TELEGRAM_ADMIN_ID    — your personal Telegram chat ID (send /start to the bot to get it)
 *   GROQ_API_KEY         — already configured
 */

const TelegramBot = require('node-telegram-bot-api');
const cron        = require('node-cron');
const Groq        = require('groq-sdk');
const pool        = require('../config/db');
const { TEXT_MODEL, TEXT_REASONING_EFFORT, VISION_MODELS, stripToJson } = require('../config/aiModels');
const { resolveScheduleYear } = require('../utils/scheduleDates');
const { parseRake } = require('./jokerClubSync');

// ── Lazy singletons ──────────────────────────────────────────────────────────
let _bot  = null;
let _groq = null;

function getBot() {
  if (!process.env.TELEGRAM_BOT_TOKEN) return null;
  if (!_bot) {
    _bot = new TelegramBot(process.env.TELEGRAM_BOT_TOKEN, { polling: true });
    attachBotHandlers(_bot);
  }
  return _bot;
}

function getGroq() {
  if (!process.env.GROQ_API_KEY) return null;
  if (!_groq) _groq = new Groq({ apiKey: process.env.GROQ_API_KEY });
  return _groq;
}

// ── Keyword filter — quick check before calling AI ───────────────────────────
const POKER_KEYWORDS = [
  'טורניר','פוקר','poker','tournament','באי-אין','buy-in','buy in',
  'gtd','פרס מובטח','ערימה','stack','בליינד','blind','re-entry',
  'late reg','שלב','level','מועדון','קאש','cash game',
];

function looksLikePoker(text) {
  const lower = text.toLowerCase();
  return POKER_KEYWORDS.some(k => lower.includes(k));
}

// ── Groq parser (same logic as importController) ─────────────────────────────
const PARSE_SYSTEM = `You are an expert at parsing Hebrew poker tournament announcements.
Extract structured data and return ONLY valid JSON — no markdown.
Rules:
- null for any field not found.
- date: YYYY-MM-DD. start_time: HH:MM (24h). cost/gtd/starting_stack: integer.
- is_recurring: true only if explicitly "שבועי"/"קבוע".
- confidence: 0.0–1.0.`;

async function parseWithAI(text) {
  const groq = getGroq();
  if (!groq) return null;
  try {
    const r = await groq.chat.completions.create({
      model: TEXT_MODEL,
      temperature: 0.1,
      max_tokens: 2000,
      reasoning_effort: TEXT_REASONING_EFFORT,
      response_format: { type: 'json_object' },
      messages: [
        { role: 'system', content: PARSE_SYSTEM },
        { role: 'user', content:
          `Parse this poker announcement and return JSON:\n---\n${text.slice(0, 4000)}\n---\n` +
          `Fields: name, venue_name, venue_city, date, start_time, cost, gtd, starting_stack, ` +
          `level_duration, re_entry, late_reg_level, is_recurring, whatsapp_number, description, confidence` },
      ],
    });
    const raw = r.choices[0]?.message?.content || '{}';
    return JSON.parse(raw);
  } catch (e) {
    console.error('[Agent] Groq parse error:', e?.message);
    return null;
  }
}

// ── Save import record ────────────────────────────────────────────────────────
async function saveImport(platform, rawText, parsedData, hash = null) {
  try {
    const r = await pool.query(
      `INSERT INTO tournament_imports (source, raw_text, parsed_data, content_hash, status)
       VALUES ($1, $2, $3, $4, 'pending') RETURNING id`,
      [platform, rawText.slice(0, 8000), JSON.stringify(parsedData || {}), hash || null]
    );
    return r.rows[0].id;
  } catch (e) {
    console.error('[Agent] saveImport error:', e?.message);
    return null;
  }
}

// ── Send Telegram notification to admin ──────────────────────────────────────
async function notifyAdmin(importId, platform, parsed, rawText) {
  const bot     = getBot();
  const adminId = process.env.TELEGRAM_ADMIN_ID;
  if (!bot || !adminId) return;

  const conf  = Math.round((parsed?.confidence || 0) * 100);
  const emoji = conf >= 80 ? '🟢' : conf >= 50 ? '🟡' : '🔴';
  const name  = parsed?.name || '(שם לא זוהה)';
  const date  = parsed?.date ? `📅 ${parsed.date}` : '';
  const time  = parsed?.start_time ? `🕐 ${parsed.start_time}` : '';
  const cost  = parsed?.cost ? `💰 ₪${parsed.cost}` : '';
  const gtd   = parsed?.gtd ? `🏆 GTD ₪${parsed.gtd}` : '';
  const venue = parsed?.venue_name ? `📍 ${parsed.venue_name}` : '';

  const preview = rawText.slice(0, 200) + (rawText.length > 200 ? '...' : '');

  const msg =
    `📥 *פרסום חדש זוהה* — ${platform.toUpperCase()}\n\n` +
    `${emoji} ביטחון: ${conf}%\n` +
    `🎯 *${name}*\n` +
    [date, time, cost, gtd, venue].filter(Boolean).join('  ·  ') + '\n\n' +
    `_"${preview}"_\n\n` +
    `Import #${importId}`;

  await bot.sendMessage(adminId, msg, {
    parse_mode: 'Markdown',
    reply_markup: {
      inline_keyboard: [[
        { text: '✅ אשר טורניר', callback_data: `approve_${importId}` },
        { text: '❌ דחה',        callback_data: `reject_${importId}` },
        { text: '👁 צפה',        url: `https://www.pokerisrael.org/admin` },
      ]],
    },
  });
}

// ── Auto-approve import (creates tournament) ─────────────────────────────────
async function autoApproveImport(importId, adminUserId) {
  try {
    const imp = await pool.query('SELECT * FROM tournament_imports WHERE id=$1', [importId]);
    if (!imp.rows[0]) return { ok: false, msg: 'Import not found' };
    const row = imp.rows[0];
    const d   = row.parsed_data || {};
    if (!row.venue_id && !d.venue_id) return { ok: false, msg: 'No venue — approve manually in admin panel' };

    const startTime = (d.date && d.start_time) ? `${d.date}T${d.start_time}:00` : null;
    const tRes = await pool.query(
      `INSERT INTO tournaments
         (venue_id, name, description, cost, start_time, is_recurring, day_of_week,
          re_entry, late_reg_level, gtd, starting_stack, level_duration, status, created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,'approved',$13) RETURNING id`,
      [
        d.venue_id || row.venue_id,
        d.name || 'Imported Tournament',
        d.description || null,
        d.cost || null, startTime,
        d.is_recurring || false, d.day_of_week ?? null,
        d.re_entry || false, d.late_reg_level || null,
        d.gtd || null, d.starting_stack || null, d.level_duration || null,
        adminUserId || null,
      ]
    );
    await pool.query(
      `UPDATE tournament_imports SET status='approved', tournament_id=$1 WHERE id=$2`,
      [tRes.rows[0].id, importId]
    );
    return { ok: true, tournamentId: tRes.rows[0].id };
  } catch (e) {
    console.error('[Agent] autoApprove error:', e?.message);
    return { ok: false, msg: e?.message };
  }
}

// ── Bot button handlers ───────────────────────────────────────────────────────
function attachBotHandlers(bot) {
  // /start — show chat ID
  bot.onText(/\/start/, async (msg) => {
    await bot.sendMessage(msg.chat.id,
      `👋 *PokerIsrael Agent*\n\nChat ID שלך: \`${msg.chat.id}\`\n\n` +
      `הוסף מספר זה ל-.env:\n\`TELEGRAM_ADMIN_ID=${msg.chat.id}\``,
      { parse_mode: 'Markdown' }
    );
  });

  // /status — last run info
  bot.onText(/\/status/, async (msg) => {
    if (String(msg.chat.id) !== process.env.TELEGRAM_ADMIN_ID) return;
    try {
      const cnt = await pool.query(`SELECT COUNT(*) FROM tournament_imports WHERE status='pending'`);
      const src = await pool.query(`SELECT COUNT(*) FROM agent_sources WHERE active=true`);
      await bot.sendMessage(msg.chat.id,
        `📊 *Agent Status*\n\n` +
        `🔴 ממתין לאישור: ${cnt.rows[0].count}\n` +
        `📡 מקורות פעילים: ${src.rows[0].count}`,
        { parse_mode: 'Markdown' }
      );
    } catch { await bot.sendMessage(msg.chat.id, 'שגיאה בקריאת הנתונים'); }
  });

  // /run — trigger manual scan
  bot.onText(/\/run/, async (msg) => {
    if (String(msg.chat.id) !== process.env.TELEGRAM_ADMIN_ID) return;
    await bot.sendMessage(msg.chat.id, '🔄 מריץ סריקה ידנית...');
    const result = await runDailyScan();
    await bot.sendMessage(msg.chat.id,
      `✅ סריקה הסתיימה\n\n` +
      `📨 הודעות נסרקו: ${result.scanned}\n` +
      `🎯 פרסומי פוקר שנמצאו: ${result.found}\n` +
      `💾 ייבואים חדשים: ${result.imported}`
    );
  });

  // Inline button callbacks (✅ Approve / ❌ Reject)
  bot.on('callback_query', async (query) => {
    const data    = query.data;
    const adminId = process.env.TELEGRAM_ADMIN_ID;
    if (String(query.from.id) !== adminId) {
      await bot.answerCallbackQuery(query.id, { text: 'אין הרשאה' });
      return;
    }

    if (data.startsWith('approve_')) {
      const importId = parseInt(data.split('_')[1]);
      // מזהה הטלגרם (query.from.id) אינו users.id באפליקציה — אין מיפוי שמור בין
      // השניים, אז משייכים למנהל קיים כלשהו במקום ל-NULL קבוע כמו קודם, כך
      // שלפחות יש ייחוס אמיתי (בדומה לאישורים מהפאנל)
      const adminRow = await pool.query(`SELECT id FROM users WHERE role='admin' ORDER BY id LIMIT 1`).catch(() => null);
      const result   = await autoApproveImport(importId, adminRow?.rows[0]?.id ?? null);
      if (result.ok) {
        await bot.editMessageText(
          `✅ *אושר!* טורניר #${result.tournamentId} נוצר`,
          { chat_id: query.message.chat.id, message_id: query.message.message_id, parse_mode: 'Markdown' }
        );
      } else {
        await bot.answerCallbackQuery(query.id, {
          text: result.msg || 'אשר ידנית בפאנל — חסר מועדון',
          show_alert: true,
        });
      }
    }

    if (data.startsWith('reject_')) {
      const importId = parseInt(data.split('_')[1]);
      await pool.query(`UPDATE tournament_imports SET status='rejected' WHERE id=$1`, [importId]);
      await bot.editMessageText(
        `❌ *נדחה* — Import #${importId}`,
        { chat_id: query.message.chat.id, message_id: query.message.message_id, parse_mode: 'Markdown' }
      );
    }

    await bot.answerCallbackQuery(query.id);
  });
}

// ── Detect weekly tournament schedule (≥3 buy-in blocks = schedule, not reminder) ──
function detectWeeklySchedule(text) {
  if ((text.match(/כניסה:/g) || []).length >= 3) return true;
  // ShowDown-style posts: a price with its fee breakdown on every tournament, e.g.
  // "💰 500 ₪ (375+125)" — no "כניסה:" label, so the check above misses them.
  return (text.match(/\d[\d,]*\s*₪\s*\(\s*[\d,]+(?:\s*\+\s*[\d,]+)+\s*\)/g) || []).length >= 3;
}

// ── Parse ALL tournaments from a weekly schedule text message ─────────────────
const WEEKLY_SCHEDULE_TEXT_SYSTEM = `You are parsing a Hebrew WhatsApp weekly poker tournament schedule message from an Israeli poker club.
Extract ALL individual tournaments listed and return ONLY valid JSON — no markdown, no explanation.`;

async function parseWeeklyScheduleText(text) {
  const groq = getGroq();
  if (!groq) return [];
  try {
    const r = await groq.chat.completions.create({
      model: TEXT_MODEL,
      temperature: 0.1,
      max_tokens: 3000,
      reasoning_effort: TEXT_REASONING_EFFORT,
      response_format: { type: 'json_object' },
      messages: [
        { role: 'system', content: WEEKLY_SCHEDULE_TEXT_SYSTEM },
        { role: 'user', content:
          `Parse this Hebrew weekly poker schedule and extract ALL tournaments.\n` +
          `For each tournament return:\n` +
          `- name: English/caps name (e.g. "Omaha Mindset", "Mystery Bounty", "The Playground")\n` +
          `- date_str: "DD.MM" format (e.g. "21.6")\n` +
          `- day_hebrew: the Hebrew weekday written next to the date (ראשון/שני/שלישי/רביעי/חמישי/שישי/שבת); null if none is written\n` +
          `- start_time: exact "HH:MM" 24h (e.g. "18:00", "11:00", "20:30")\n` +
          `- cost: total buy-in integer\n` +
          `- starting_stack: chip count integer (300,000→300000)\n` +
          `- re_entry: integer (X2→2, X3→3)\n` +
          `- level_count: level duration minutes integer\n` +
          `- cost_breakdown: the fee breakdown exactly as written in parentheses next to the price, e.g. "(375+125)" or "(275+50+125)"; null if none\n` +
          `- late_reg_level: the level number registration stays open until (e.g. "הרשמה עד סוף שלב 13" → 13); null if not stated\n\n` +
          `Return ONLY: {"tournaments":[{"name":"...","date_str":"21.6","start_time":"18:00","cost":800,"starting_stack":300000,"re_entry":2,"level_count":20,"cost_breakdown":"(600+200)","late_reg_level":12}]}\n\n` +
          `Message:\n---\n${text.slice(0, 6000)}\n---`
        },
      ],
    });
    const raw   = r.choices[0]?.message?.content || '{}';
    const obj   = JSON.parse(stripToJson(raw));
    console.log(`[Agent] Parsed ${obj.tournaments?.length || 0} tournaments from weekly schedule text`);
    return obj.tournaments || [];
  } catch (e) {
    console.error('[Agent] parseWeeklyScheduleText error:', e?.message);
    return [];
  }
}

// ── Find venue by WhatsApp group name (tokenizes name, searches DB) ───────────
async function findVenueByGroupName(groupName) {
  const words = (groupName || '').toLowerCase()
    .split(/[\s\-|♣♠♥♦✨🎰]+/)
    .filter(w => w.length >= 3 && !/^(the|and|for|its|of)$/.test(w));
  for (const word of words) {
    try {
      const r = await pool.query(
        `SELECT id, name FROM venues WHERE name ILIKE $1 LIMIT 1`, [`%${word}%`]
      );
      if (r.rows[0]) return r.rows[0];
    } catch {}
  }
  return null;
}

// ── Process a full weekly schedule text message (multi-tournament) ─────────────
async function processWeeklyScheduleMessage(platform, text, groupName) {
  try {
    const venue = await findVenueByGroupName(groupName);
    if (!venue) {
      console.warn(`[Agent] No venue for group "${groupName}" — weekly schedule skipped`);
      return { imported: 0, updated: 0 };
    }
    const tournaments = await parseWeeklyScheduleText(text);
    if (!tournaments.length) return { imported: 0, updated: 0 };
    const result = await importWeeklySchedule(tournaments, venue.id);
    console.log(`[Agent] Weekly schedule "${groupName}" → ${result.imported} new, ${result.updated} updated → ${venue.name}`);
    return result;
  } catch (e) {
    console.error('[Agent] processWeeklyScheduleMessage error:', e?.message);
    return { imported: 0, updated: 0 };
  }
}

// ── Process a single message text ────────────────────────────────────────────
async function processMessage(platform, text, sourceId, hash = null) {
  if (!text || text.length < 20) return false;
  if (!looksLikePoker(text))     return false;

  // Dedup for web-scraped content
  if (hash) {
    try {
      const dup = await pool.query(
        `SELECT id FROM tournament_imports WHERE content_hash=$1 LIMIT 1`, [hash]
      );
      if (dup.rows.length > 0) return false;
    } catch {}
  }

  const parsed = await parseWithAI(text);
  if (!parsed || (parsed.confidence || 0) < 0.3) return false;

  const importId = await saveImport(platform, text, parsed, hash);
  if (!importId) return false;

  await notifyAdmin(importId, platform, parsed, text);
  return true;
}

// ── Telegram channel scan ────────────────────────────────────────────────────
async function scanTelegramSources() {
  const bot = getBot();
  if (!bot) return { scanned: 0, found: 0 };

  const sources = await pool.query(
    `SELECT * FROM agent_sources WHERE platform='telegram' AND active=true`
  );

  let scanned = 0, found = 0;

  for (const src of sources.rows) {
    try {
      // getUpdates fetches recent messages the bot received
      // For channels, the bot must be an admin member
      const updates = await bot.getUpdates({
        offset: (src.last_msg_id || 0) + 1,
        limit: 100,
        allowed_updates: ['channel_post', 'message'],
      });

      let maxId = src.last_msg_id || 0;

      for (const upd of updates) {
        const msg = upd.channel_post || upd.message;
        if (!msg) continue;

        // Only process messages from this source channel/group
        if (String(msg.chat.id) !== src.identifier &&
            msg.chat.username !== src.identifier.replace('@', '')) continue;

        const text = msg.text || msg.caption || '';
        scanned++;
        maxId = Math.max(maxId, upd.update_id);

        const ok = await processMessage('telegram', text, src.id);
        if (ok) found++;
      }

      // Update last seen message ID + timestamp
      await pool.query(
        `UPDATE agent_sources SET last_checked=NOW(), last_msg_id=$1 WHERE id=$2`,
        [maxId, src.id]
      );
    } catch (e) {
      console.error(`[Agent] Telegram scan error for ${src.name}:`, e?.message);
    }
  }

  return { scanned, found };
}

// ── WhatsApp webhook messages (stored in DB by the webhook handler) ───────────
async function scanWhatsAppPending() {
  try {
    const rows = await pool.query(
      `SELECT * FROM whatsapp_inbox WHERE processed=false ORDER BY created_at ASC LIMIT 50`
    );
    let found = 0;
    for (const row of rows.rows) {
      if (detectWeeklySchedule(row.body)) {
        const r = await processWeeklyScheduleMessage('whatsapp', row.body, row.from_num || '');
        if (r.imported > 0 || r.updated > 0) found++;
      } else {
        const ok = await processMessage('whatsapp', row.body, null);
        if (ok) found++;
      }
      await pool.query(`UPDATE whatsapp_inbox SET processed=true WHERE id=$1`, [row.id]);
    }
    return { scanned: rows.rows.length, found };
  } catch {
    return { scanned: 0, found: 0 };
  }
}

// ── Main daily scan ───────────────────────────────────────────────────────────
async function runDailyScan() {
  console.log('[Agent] 🔍 Starting daily import scan...');
  let totalScanned = 0, totalFound = 0;

  try {
    const tg = await scanTelegramSources();
    totalScanned += tg.scanned;
    totalFound   += tg.found;
    console.log(`[Agent] Telegram: scanned=${tg.scanned} found=${tg.found}`);
  } catch (e) {
    console.error('[Agent] Telegram scan failed:', e?.message);
  }

  try {
    const wa = await scanWhatsAppPending();
    totalScanned += wa.scanned;
    totalFound   += wa.found;
    console.log(`[Agent] WhatsApp: scanned=${wa.scanned} found=${wa.found}`);
  } catch (e) {
    console.error('[Agent] WhatsApp scan failed:', e?.message);
  }

  try {
    const { scanWebSources } = require('./webScraper');
    const ws = await scanWebSources();
    totalScanned += ws.scanned;
    totalFound   += ws.found;
    console.log(`[Agent] Web: scanned=${ws.scanned} found=${ws.found}`);
  } catch (e) {
    console.error('[Agent] Web scan failed:', e?.message);
  }

  console.log(`[Agent] ✅ Scan done. scanned=${totalScanned} imported=${totalFound}`);
  return { scanned: totalScanned, found: totalFound, imported: totalFound };
}

// ── Start everything ──────────────────────────────────────────────────────────
function startAgent() {
  if (!process.env.TELEGRAM_BOT_TOKEN) {
    console.log('[Agent] ⚠️  TELEGRAM_BOT_TOKEN not set — agent disabled');
    return;
  }

  // Init bot (starts polling)
  getBot();
  console.log('[Agent] 🤖 Telegram bot started');

  // Daily cron: 08:00 Israel time
  const schedule = process.env.AGENT_CRON || '0 8 * * *';
  cron.schedule(schedule, () => {
    runDailyScan().catch(e => console.error('[Agent] cron error:', e?.message));
  }, { timezone: 'Asia/Jerusalem' });
  console.log(`[Agent] ⏰ Daily scan scheduled (08:00 IL)`);

  // Evening crons: 20:00, 21:00, 22:00 IL — catch SUITS weekly schedule messages
  cron.schedule('0 20,21,22 * * *', () => {
    scanWhatsAppPending().catch(e => console.error('[Agent] evening scan error:', e?.message));
  }, { timezone: 'Asia/Jerusalem' });
  console.log(`[Agent] ⏰ Evening WhatsApp scans scheduled (20:00, 21:00, 22:00 IL)`);
}

// ── Weekly Schedule Image Parser (Groq Vision) ────────────────────────────────

const SCHEDULE_VISION_PROMPT = `You are parsing a weekly poker tournament schedule image from an Israeli poker club.
Extract ALL tournaments shown in the image and return JSON.

For each tournament extract:
- name: tournament name exactly as shown (e.g. "Omaha Mindset", "Mystery Bounty", "The Playground")
- day_hebrew: Hebrew day shown (ראשון/שני/שלישי/רביעי/חמישי/שישי/שבת)
- date_str: date string as shown in image (e.g. "21.6", "22.6", "25.6") — day.month format
- start_time: exact start time as "HH:MM" if visible (e.g. "18:00", "11:00", "20:30"); null if not shown
- time_hint: fallback hint when exact time is unknown — "בוקר" for morning, "ערב" for evening, or null
- cost: total buy-in as integer (e.g. 800, 600, 1000)
- starting_stack: chip stack as integer (300k→300000, 75k→75000, 100k→100000)
- re_entry: re-entry count as integer (X1→1, X2→2, X3→3)
- level_count: levels count as integer (18, 20, 25)
- is_online: true only if this row is explicitly labeled online (e.g. "MAIN ONLINE", "אונליין" in
  its name or nearby text); false for physical/live events at the club
- platform: the online platform name exactly as shown (e.g. "Microz") if is_online is true and a
  platform is visible; null otherwise

Multi-day tournaments: "Day 1" often runs as several separate starting flights on different
dates — "Day 1A", "Day 1B", "Day 1C" (or Hebrew "יום 1א", "יום 1ב"...). Each flight is a fresh
paid entry — extract its real cost. Players who advance from ANY Day 1 flight later meet for
"Day 2", then sometimes a "Day 3" or "FINAL DAY"/"יום אחרון" — every one of these follow-up
days is a continuation, not a new sale: no additional buy-in, no fresh stack, no re-entry. Any
row labeled "Day 2"/"Day 3"/"Final Day"/"יום 2"/"יום 3"/"יום אחרון" (no flight letter) — or
whose buy-in/stack/re-entry are shown crossed out / blank in the image — must get cost:0,
starting_stack:null, re_entry:null.

Return ONLY valid JSON, no markdown, no explanation:
{"tournaments":[{"name":"...","day_hebrew":"...","date_str":"21.6","start_time":null,"time_hint":"ערב","cost":800,"starting_stack":300000,"re_entry":2,"level_count":20,"is_online":false,"platform":null}]}`;

async function parseScheduleImage(imageBase64, mimeType = 'image/jpeg', captionText = '') {
  const groq = getGroq();
  if (!groq) throw new Error('GROQ_API_KEY not configured');

  // Vision model ids live in config/aiModels.js — qwen3.8 primary, qwen3.6 fallback
  // (both verified vision-capable against a real schedule image on 2026-09-03).

  // If caption text is provided (e.g. full Hebrew schedule), use it to get exact times
  const prompt = captionText
    ? `${SCHEDULE_VISION_PROMPT}\n\nAdditional context from the accompanying message text — use this for exact start times and any details not visible in the image:\n${captionText.slice(0, 2000)}`
    : SCHEDULE_VISION_PROMPT;

  let lastErr;
  for (const model of VISION_MODELS) {
    let raw;
    try {
      const r = await groq.chat.completions.create({
        model,
        temperature: 0.1,
        max_tokens: 2000,
        messages: [{
          role: 'user',
          content: [
            { type: 'text', text: prompt },
            { type: 'image_url', image_url: { url: `data:${mimeType};base64,${imageBase64}` } },
          ],
        }],
      });
      raw = r.choices[0]?.message?.content || '{}';
    } catch (e) {
      lastErr = e;
      if (e?.status === 404 || e?.message?.includes('model') || e?.message?.includes('vision')) {
        console.warn(`[Agent] Vision model ${model} unavailable, trying next...`);
        continue;
      }
      throw e;
    }

    // A truncated/malformed response shouldn't kill the whole image — fall through to the next model.
    try {
      // stripToJson handles the <think>...</think> preamble thinking models emit plus any
      // markdown fences — see config/aiModels.js for why it is written the way it is.
      const obj = JSON.parse(stripToJson(raw));
      console.log(`[Agent] Vision model ${model} parsed ${obj.tournaments?.length || 0} tournaments`);
      return obj.tournaments || [];
    } catch (parseErr) {
      lastErr = parseErr;
      console.warn(`[Agent] Vision model ${model} returned invalid JSON (${parseErr.message}), trying next...`);
      continue;
    }
  }
  throw lastErr || new Error('No vision model available');
}

function parseDateStr(dateStr, year) {
  if (!dateStr) return null;
  // Multi-day announcements sometimes give a range ("05/07-13/07") — anchor on the start date.
  const first = String(dateStr).split('-')[0].trim();
  // Model sometimes includes the year ("04.07.2026"), sometimes not ("21.6") — accept both.
  // NOTE day comes FIRST here (DD.MM), unlike the ISO string this returns.
  const m = first.match(/^(\d{1,2})[./](\d{1,2})(?:[./](\d{4}))?$/);
  if (!m) return null;
  const iso = `${m[3] || year}-${String(m[2]).padStart(2,'0')}-${String(m[1]).padStart(2,'0')}`;
  // `year` is only a seed. Seeding with the current year is wrong every December —
  // a schedule row reading "5.1" means January of the NEXT year, and the flat seed
  // used to date it eleven months into the past. resolveScheduleYear re-derives it.
  const resolved = resolveScheduleYear(iso);
  if (resolved !== iso) console.log(`[Agent] schedule year resolved: ${dateStr} → ${resolved}`);
  return resolved;
}

function guessStartTime(timeHint) {
  if (!timeHint) return '20:00';
  const h = String(timeHint).toLowerCase();
  const explicit = h.match(/(\d{1,2}):(\d{2})/);
  if (explicit) return `${explicit[1].padStart(2,'0')}:${explicit[2]}`;
  if (h.includes('בוקר') || h.includes('morning') || h.includes('midday') || h.includes('mid')) return '13:00';
  return '20:00';
}

// Last real (non-zero) price seen for this tournament series at this venue — used when the
// vision model couldn't read a price off a partial photo. Loose ILIKE on the first word is
// intentional: it's the same matching the row-dedup lookup below already relies on.
async function lookupLastKnownCost(venueId, name) {
  const firstName = (name || '').split(' ')[0];
  if (!firstName) return null;
  const r = await pool.query(
    `SELECT cost FROM tournaments
     WHERE venue_id=$1 AND name ILIKE $2 AND cost IS NOT NULL AND cost > 0
     ORDER BY start_time DESC LIMIT 1`,
    [venueId, `%${firstName}%`]
  );
  return r.rows[0]?.cost ?? null;
}

// ── LetsPoker precedence ──────────────────────────────────────────────────────
// For clubs synced from LetsPoker (external_source='letspoker') that sync is the source of truth
// for date/time/name/cost. A WhatsApp post or image may only FILL IN fields LetsPoker doesn't
// carry (rake, ...). It must never move, rename or duplicate a LetsPoker row — a club's post once
// said "Wednesday 24.11" (24.11 was a Tuesday) and created a second, mis-dated event.

const HEB_WEEKDAYS = { 'ראשון': 0, 'שני': 1, 'שלישי': 2, 'רביעי': 3, 'חמישי': 4, 'שישי': 5, 'שבת': 6 };

// 0=Sunday … 6=Saturday for the weekday written in the post; null when absent/unknown
function weekdayFromHebrew(dayHebrew) {
  const s = String(dayHebrew || '');
  for (const [name, idx] of Object.entries(HEB_WEEKDAYS)) if (s.includes(name)) return idx;
  return null;
}

function weekdayOfIsoDate(isoDate) {
  return new Date(`${isoDate}T12:00:00Z`).getUTCDay();
}

const NAME_STOPWORDS = new Set(['the', 'and', 'show', 'tournament', 'טורניר', 'של', 'ה']);
function nameTokens(name) {
  return String(name || '').toLowerCase()
    .split(/[^a-z0-9֐-׿]+/)
    .filter(w => w.length >= 2 && !NAME_STOPWORDS.has(w) && !(w in HEB_WEEKDAYS)
      && !['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'].includes(w));
}
function nameOverlap(a, b) {
  const tb = new Set(nameTokens(b));
  return nameTokens(a).filter(w => tb.has(w)).length;
}

// Venues whose "(a+b+c)" fee breakdown is known to end with the rake. For any other club we
// don't know what the last component means (Suits' "800 (400+200+200)" may end in a bounty), so
// no rake is inferred from it.
const RAKE_LAST_COMPONENT_VENUES = new Set(['showdown']);

// Find the LetsPoker row this post row describes: same venue, same time of day (±30 min), and
// either the exact date, or — when the post's date contradicts its own weekday — the nearest
// date (±3 days) that has the weekday the post states. Name must overlap unless times match ±5 min.
async function findLetsPokerTwin(venueId, name, date, startTime, wantedWeekday, dateIsSuspect) {
  const r = await pool.query(
    `SELECT id, name, start_time, manually_edited
     FROM tournaments
     WHERE venue_id=$1 AND external_source='letspoker'
       AND DATE(start_time) BETWEEN $2::date - 3 AND $2::date + 3
       AND ABS(EXTRACT(EPOCH FROM (start_time::time - $3::time))) <= 1800`,
    [venueId, date, startTime]
  );
  const cands = r.rows.map(row => {
    const iso = new Date(row.start_time);
    const d = `${iso.getFullYear()}-${String(iso.getMonth() + 1).padStart(2, '0')}-${String(iso.getDate()).padStart(2, '0')}`;
    const mins = iso.getHours() * 60 + iso.getMinutes();
    const [h, m] = startTime.split(':').map(Number);
    return { row, d, overlap: nameOverlap(name, row.name), timeDiff: Math.abs(mins - (h * 60 + m)),
             dayDiff: Math.abs((new Date(`${d}T00:00:00Z`) - new Date(`${date}T00:00:00Z`)) / 86400000) };
  }).filter(c => c.overlap > 0 || c.timeDiff <= 5);

  const pool_ = dateIsSuspect
    ? cands.filter(c => c.overlap > 0 && weekdayOfIsoDate(c.d) === wantedWeekday)
    : cands.filter(c => c.dayDiff === 0);
  pool_.sort((a, b) => (b.overlap - a.overlap) || (a.dayDiff - b.dayDiff));
  return pool_[0]?.row || null;
}

async function importWeeklySchedule(rawTournaments, venueId) {
  let imported = 0, updated = 0, skipped = 0;
  const year = new Date().getFullYear();
  const venueNameRes = await pool.query(`SELECT name FROM venues WHERE id=$1`, [venueId]);
  const rakeTrusted = RAKE_LAST_COMPONENT_VENUES.has(String(venueNameRes.rows[0]?.name || '').toLowerCase());

  for (const t of rawTournaments) {
    try {
      const date       = parseDateStr(t.date_str, year);
      const startTime  = t.start_time || guessStartTime(t.time_hint);
      const startDt    = date ? `${date}T${startTime}:00` : null;
      const firstName  = (t.name || '').split(' ')[0];

      if (!startDt) {
        console.warn('[Agent] importWeeklySchedule skipped row (unparseable date):', JSON.stringify(t));
        continue;
      }

      // The post states a weekday AND a date; when they disagree one of them is a typo
      // (a real case: "יום רביעי | 24.11" — 24.11 was a Tuesday). Don't trust the date.
      const wantedWeekday = weekdayFromHebrew(t.day_hebrew);
      const dateIsSuspect = wantedWeekday !== null && weekdayOfIsoDate(date) !== wantedWeekday;

      // LetsPoker row for the same event? Then it only gets its blanks filled — never moved/renamed.
      if (!t.is_online) {
        const twin = await findLetsPokerTwin(venueId, t.name, date, startTime, wantedWeekday, dateIsSuspect);
        if (twin) {
          if (twin.manually_edited) { skipped++; continue; }
          const twinRake = rakeTrusted ? parseRake(t.cost_breakdown) : null;
          await pool.query(
            `UPDATE tournaments SET
               rake=COALESCE(rake, $1),
               rake_type=CASE WHEN rake IS NULL AND $1::numeric IS NOT NULL THEN 'amount' ELSE rake_type END,
               late_reg_level=COALESCE(late_reg_level, $2),
               starting_stack=COALESCE(starting_stack, $3),
               re_entry=COALESCE(re_entry, $4),
               level_duration=COALESCE(level_duration, $5)
             WHERE id=$6`,
            [twinRake, Number.isInteger(t.late_reg_level) ? t.late_reg_level : null,
             t.starting_stack || null, t.re_entry || null, t.level_count || null, twin.id]
          );
          console.log(`[Agent] "${t.name}" ${date} matches LetsPoker row #${twin.id} "${twin.name}" — filled blanks only, date/time untouched`);
          updated++;
          continue;
        }
      }

      if (dateIsSuspect) {
        console.warn(`[Agent] importWeeklySchedule skipped row: date ${date} is not a ${t.day_hebrew} and no LetsPoker row matches —`, JSON.stringify(t));
        skipped++;
        continue;
      }

      // Online tournaments are detected but not yet browsable on the site (no type filter/
      // toggle in the UI to find them), so auto-import skips them for now rather than create
      // rows nobody can see. Revisit once that UI exists.
      if (t.is_online) {
        console.log('[Agent] importWeeklySchedule skipped online row (not auto-imported yet):', t.name);
        continue;
      }

      // tournaments.cost is NOT NULL. t.cost === 0 means the model identified this as a
      // multi-day Day 2/3 continuation — already paid on Day 1, correctly free. t.cost == null
      // means it just couldn't read a price on a partial photo, so carry forward the last real
      // price for this series instead of defaulting to 0 (which would wrongly show it as free).
      let cost = t.cost;
      if (cost === null || cost === undefined) {
        cost = await lookupLastKnownCost(venueId, t.name);
      }
      cost = cost ?? 0;

      // Check if a tournament for this venue+name+date already exists
      // Same first word isn't enough on its own: a club can run two "SATURDAY …" events on
      // one day, and the second would overwrite the first. Require the same full name or the
      // same start time as well.
      const existing = await pool.query(
        `SELECT id, manually_edited FROM tournaments
         WHERE venue_id=$1 AND name ILIKE $2 AND DATE(start_time)=$3
           AND (LOWER(name)=LOWER($4) OR start_time=$5::timestamp) LIMIT 1`,
        [venueId, `%${firstName}%`, date, t.name || '', startDt]
      );
      const rake = rakeTrusted ? parseRake(t.cost_breakdown) : null;
      const lateRegLevel = Number.isInteger(t.late_reg_level) ? t.late_reg_level : null;

      if (existing.rows.length > 0) {
        // לא נוגעים בטורניר שאדמין תיקן ידנית — אותה הגנה שקיימת בכל שירותי הסנכרון
        // האחרים (feedSync/jokerClubSync/letsPokerSync); כאן היא הייתה חסרה, וזו הסיבה
        // שתיקונים ידניים חזרו לערך השגוי בסריקה המתוזמנת הבאה בלי שום עקבות ביומן.
        if (existing.rows[0].manually_edited) {
          skipped++;
          continue;
        }
        await pool.query(
          `UPDATE tournaments
           SET cost=$1, starting_stack=$2, re_entry=$3, level_duration=$4, name=$5, start_time=$6,
               tournament_type='live', platform=NULL,
               rake=COALESCE($7, rake), rake_type=CASE WHEN $7::numeric IS NULL THEN rake_type ELSE 'amount' END,
               late_reg_level=COALESCE($8, late_reg_level)
           WHERE id=$9`,
          [cost, t.starting_stack||null, t.re_entry||null, t.level_count||null, t.name, startDt, rake, lateRegLevel, existing.rows[0].id]
        );
        updated++;
      } else {
        await pool.query(
          `INSERT INTO tournaments
             (venue_id, name, cost, start_time, starting_stack, re_entry, level_duration, is_recurring, status, tournament_type,
              rake, rake_type, late_reg_level)
           VALUES ($1,$2,$3,$4,$5,$6,$7,false,'approved','live',$8,$9,$10)`,
          [venueId, t.name||'טורניר', cost, startDt, t.starting_stack||null, t.re_entry||null, t.level_count||null,
           rake, rake != null ? 'amount' : null, lateRegLevel]
        );
        imported++;
      }
    } catch (e) {
      console.error('[Agent] importWeeklySchedule row error:', e?.message, JSON.stringify(t));
    }
  }
  return { imported, updated, skipped };
}

module.exports = { startAgent, runDailyScan, processMessage, parseWithAI, parseScheduleImage, importWeeklySchedule, detectWeeklySchedule, parseWeeklyScheduleText, processWeeklyScheduleMessage, findVenueByGroupName };
