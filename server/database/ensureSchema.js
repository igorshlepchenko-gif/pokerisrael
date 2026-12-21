const fs = require('fs');
const path = require('path');
const bcrypt = require('bcryptjs');
const pool = require('../config/db');

// יוצר את הטבלאות בהפעלה הראשונה אם הן לא קיימות (idempotent)
async function ensureSchema() {
  try {
    const exists = await pool.query("SELECT to_regclass('public.users') AS t");
    if (!exists.rows[0].t) {
      console.log('🔧 מסד נתונים ריק — יוצר טבלאות...');
      const fullPath = path.join(__dirname, 'schema_full.sql');
      const schemaPath = fs.existsSync(fullPath) ? fullPath : path.join(__dirname, 'schema.sql');
      const schema = fs.readFileSync(schemaPath, 'utf8');
      await pool.query(schema);
      console.log('✅ טבלאות נוצרו בהצלחה');
    }

    // ── מיגרציות אוטומטיות — עמודות חדשות (idempotent, רץ בכל הפעלה) ──
    const MIGRATIONS = [
      `ALTER TABLE venues ADD COLUMN IF NOT EXISTS website VARCHAR(300)`,
      // קואורדינטות למועדון — בסיס לפיצ'ר "מצא טורניר קרוב אליי".
      // NUMERIC(9,6): עד 3 ספרות שלמות (מספיק ל-180±) ו-6 עשרוניות ≈ דיוק 0.1 מטר.
      `ALTER TABLE venues ADD COLUMN IF NOT EXISTS latitude NUMERIC(9,6)`,
      `ALTER TABLE venues ADD COLUMN IF NOT EXISTS longitude NUMERIC(9,6)`,
      // מיקום ברמת הטורניר — גובר על מיקום המועדון, בדיוק כמו address/city
      // שכבר קיימים כאן. נחוץ למארגנים ארציים (למשל Runner Runner) שמפעילים
      // טורנירים בכמה ערים תחת אותו מועדון רשום.
      `ALTER TABLE tournaments ADD COLUMN IF NOT EXISTS latitude NUMERIC(9,6)`,
      `ALTER TABLE tournaments ADD COLUMN IF NOT EXISTS longitude NUMERIC(9,6)`,
      // ── טבלת מיקומים: כתובת -> קואורדינטות ────────────────────────────────
      // נועדה לפתור את המקרה של מארגן ארצי (Runner Runner) שמפעיל טורנירים
      // בכמה ערים: הסוכן האוטומטי יוצר טורניר חדש עם כתובת בלבד, וללא הטבלה
      // הזו הוא היה נופל למיקום המועדון — כלומר לעיר הלא נכונה.
      //
      // normalize_address מנטרל שוני חסר-משמעות בין כתובות (פיסוק, רווחים,
      // "קומה 2", "בניין X") כדי שכתובת שנכתבה מעט אחרת עדיין תזוהה.
      `CREATE OR REPLACE FUNCTION normalize_address(txt text) RETURNS text AS $$
         SELECT NULLIF(
           regexp_replace(
             regexp_replace(lower(coalesce(txt, '')),
               '(קומה|קומת|בניין|בנין|מגדל|כניסה|דירה|מתחם)[^,]*', ' ', 'g'),
             '[^0-9a-zא-ת]+', '', 'g'
           ), '')
       $$ LANGUAGE sql IMMUTABLE`,
      `CREATE TABLE IF NOT EXISTS locations (
        id         SERIAL PRIMARY KEY,
        address    TEXT NOT NULL,
        city       VARCHAR(100),
        latitude   NUMERIC(9,6) NOT NULL,
        longitude  NUMERIC(9,6) NOT NULL,
        source     VARCHAR(30) DEFAULT 'geocoded',
        notes      TEXT,
        created_at TIMESTAMP DEFAULT NOW(),
        updated_at TIMESTAMP DEFAULT NOW()
      )`,
      `CREATE UNIQUE INDEX IF NOT EXISTS locations_address_uniq ON locations(address)`,
      // ── מדידת A/B ──────────────────────────────────────────────────────────
      // visitor: מזהה אקראי מקומי (localStorage), לא מקושר למשתמש ולא לזיהוי אישי.
      // האינדקס הייחודי הוא על (test_key, visitor, event) ולא כולל variant —
      // מבקר שומר וריאנט אחד קבוע, וכך כל מבקר נספר פעם אחת בלבד לכל אירוע
      // וריענוני עמוד לא מנפחים את התוצאות.
      `CREATE TABLE IF NOT EXISTS ab_events (
        id         SERIAL PRIMARY KEY,
        test_key   VARCHAR(50) NOT NULL,
        variant    VARCHAR(20) NOT NULL,
        event      VARCHAR(20) NOT NULL,
        visitor    VARCHAR(64) NOT NULL,
        created_at TIMESTAMP DEFAULT NOW()
      )`,
      `CREATE UNIQUE INDEX IF NOT EXISTS ab_events_uniq ON ab_events(test_key, visitor, event)`,
      `CREATE INDEX IF NOT EXISTS ab_events_test_idx ON ab_events(test_key, variant, event)`,
      // locations_seed — הכתובות הידועות היום. ON CONFLICT DO NOTHING שומר על
      // אידמפוטנטיות ולא דורס עריכה ידנית שנעשתה אחר כך במסד.
      `INSERT INTO locations (address, city, latitude, longitude) VALUES
        ('הלפיד 7 פתח תקווה', 'פתח תקווה', 32.0915004, 34.8541857),
        ('תוצרת הארץ 3', 'פתח תקווה', 32.0900013, 34.8601803),
        ('השר שפירא 16', 'ראשון לציון', 31.9915986, 34.7541049),
        ('השר חיים שפירא 16', 'ראשון לציון', 31.9915986, 34.7541049),
        ('בניין יוקה פארק, הכשרת היישוב 32 , ראשון לציון (קומה 4)', 'ראשון לציון', 31.9900961, 34.7676385),
        ('בר כוכבא 23 בני ברק, מגדל VTower, קומה 2', 'בני ברק', 32.0940715, 34.823239),
        ('מקלף 3, קומה 2', 'חיפה', 32.7836362, 35.0365687),
        ('מקלף 3', 'חיפה', 32.7836362, 35.0365687),
        ('שטנר 3, קומה 3', 'ירושלים', 31.7867314, 35.1893593),
        ('המדע 8 רחובות בניין רוטמן קומה 2', 'רחובות', 31.9151816, 34.8150645),
        ('הסדנא 13, קומה 1', 'רעננה', 32.1941328, 34.8784947),
        ('הסדנא 13 רעננה', 'רעננה', 32.1941328, 34.8784947),
        ('יהודה הנחתום 7, באר שבע', 'באר שבע', 31.2551128, 34.814862),
        ('יהודה הנחתום 7', 'באר שבע', 31.2551128, 34.814862),
        ('יוחנן הסנדלר 12', 'כפר סבא', 32.1758273, 34.9262972),
        ('יגאל אלון 126', 'תל אביב', 32.0743922, 34.7955905),
        ('עמק האלה 250', 'מודיעין', 31.9180088, 34.9976744)
       ON CONFLICT (address) DO NOTHING`,

      `CREATE TABLE IF NOT EXISTS hand_histories (
        id SERIAL PRIMARY KEY,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        game_type VARCHAR(20) NOT NULL,
        tournament_stage VARCHAR(30),
        blind_sb INTEGER,
        blind_bb INTEGER,
        ante INTEGER DEFAULT 0,
        cash_stakes VARCHAR(20),
        players_count INTEGER NOT NULL DEFAULT 2,
        hero_position VARCHAR(10) NOT NULL,
        hero_stack INTEGER NOT NULL,
        hero_cards JSONB NOT NULL DEFAULT '[]',
        hand_data JSONB NOT NULL DEFAULT '{}',
        result VARCHAR(10) NOT NULL DEFAULT 'unknown',
        hero_profit INTEGER,
        narrative TEXT,
        notes TEXT,
        created_at TIMESTAMP DEFAULT NOW()
      )`,
      `CREATE INDEX IF NOT EXISTS hand_histories_user_id_idx ON hand_histories(user_id, created_at DESC)`,
      `ALTER TABLE users ADD COLUMN IF NOT EXISTS hand_logger_access BOOLEAN DEFAULT false`,
      // Hand Logger narration pilot — separate, narrower flag from hand_logger_access
      // itself (see [[project_poker_handlogger]]): starts granted to the admin
      // account only, extended to other hand_logger_access users later via the
      // same admin-panel toggle pattern once the parser is proven.
      `ALTER TABLE users ADD COLUMN IF NOT EXISTS hand_narration_pilot_access BOOLEAN DEFAULT false`,
      `UPDATE users SET hand_narration_pilot_access = true WHERE email = 'igor.shlepchenko@gmail.com'`,
      // Narration log — what each free-text / image / voice attempt produced
      // (transcript, parsed state, questions asked, corrections at handoff), so
      // real-world failures can be studied. Text only; see services/narrationLog.js.
      `CREATE TABLE IF NOT EXISTS hand_narration_logs (
        id           SERIAL PRIMARY KEY,
        user_id      INTEGER,
        session_id   VARCHAR(64),
        kind         VARCHAR(20) NOT NULL,
        input_text   TEXT,
        output_text  TEXT,
        details      JSONB NOT NULL DEFAULT '{}',
        error        TEXT,
        duration_ms  INTEGER,
        created_at   TIMESTAMP WITH TIME ZONE DEFAULT NOW()
      )`,
      `CREATE INDEX IF NOT EXISTS hand_narration_logs_created_idx ON hand_narration_logs(created_at DESC)`,
      `CREATE INDEX IF NOT EXISTS hand_narration_logs_session_idx ON hand_narration_logs(session_id)`,
      `CREATE TABLE IF NOT EXISTS tournament_imports (
        id            SERIAL PRIMARY KEY,
        source        VARCHAR(30)  NOT NULL DEFAULT 'manual',
        raw_text      TEXT         NOT NULL,
        parsed_data   JSONB        NOT NULL DEFAULT '{}',
        venue_id      INTEGER      REFERENCES venues(id) ON DELETE SET NULL,
        tournament_id INTEGER      REFERENCES tournaments(id) ON DELETE SET NULL,
        status        VARCHAR(20)  NOT NULL DEFAULT 'pending',
        created_by    INTEGER      REFERENCES users(id),
        created_at    TIMESTAMP    DEFAULT NOW()
      )`,
      `CREATE INDEX IF NOT EXISTS tournament_imports_status_idx ON tournament_imports(status, created_at DESC)`,
      // Agent monitored sources
      `CREATE TABLE IF NOT EXISTS agent_sources (
        id           SERIAL PRIMARY KEY,
        platform     VARCHAR(20) NOT NULL,
        name         VARCHAR(200) NOT NULL,
        identifier   VARCHAR(300) NOT NULL,
        active       BOOLEAN DEFAULT true,
        last_checked TIMESTAMP,
        last_msg_id  BIGINT,
        created_by   INTEGER REFERENCES users(id),
        created_at   TIMESTAMP DEFAULT NOW()
      )`,
      `CREATE UNIQUE INDEX IF NOT EXISTS agent_sources_platform_ident ON agent_sources(platform, identifier)`,
      // Web scraper deduplication
      `ALTER TABLE tournament_imports ADD COLUMN IF NOT EXISTS content_hash VARCHAR(64)`,
      `CREATE UNIQUE INDEX IF NOT EXISTS tournament_imports_content_hash ON tournament_imports(content_hash) WHERE content_hash IS NOT NULL`,
      `ALTER TABLE tournaments ADD COLUMN IF NOT EXISTS external_registration_url VARCHAR(500)`,
      `CREATE TABLE IF NOT EXISTS event_brands (
        id         SERIAL PRIMARY KEY,
        venue_id   INTEGER NOT NULL REFERENCES venues(id) ON DELETE CASCADE,
        name       VARCHAR(200) NOT NULL,
        logo_url   VARCHAR(500),
        created_at TIMESTAMP DEFAULT NOW()
      )`,
      `CREATE INDEX IF NOT EXISTS idx_event_brands_venue ON event_brands(venue_id)`,
      // סנכרון פיד חיצוני — זיהוי טורנירים שמקורם בפיד
      `ALTER TABLE tournaments ADD COLUMN IF NOT EXISTS external_source VARCHAR(50)`,
      `ALTER TABLE tournaments ADD COLUMN IF NOT EXISTS external_id VARCHAR(100)`,
      `CREATE UNIQUE INDEX IF NOT EXISTS tournaments_external_uniq ON tournaments(external_source, external_id) WHERE external_id IS NOT NULL`,
      `CREATE TABLE IF NOT EXISTS feed_sources (
        id           SERIAL PRIMARY KEY,
        venue_id     INTEGER NOT NULL REFERENCES venues(id) ON DELETE CASCADE,
        url          VARCHAR(500) NOT NULL,
        label        VARCHAR(200),
        source_key   VARCHAR(50) NOT NULL DEFAULT 'feed',
        auto_publish BOOLEAN DEFAULT true,
        active       BOOLEAN DEFAULT true,
        last_synced  TIMESTAMP,
        last_result  TEXT,
        created_by   INTEGER REFERENCES users(id),
        created_at   TIMESTAMP DEFAULT NOW()
      )`,
      `CREATE UNIQUE INDEX IF NOT EXISTS feed_sources_venue_url ON feed_sources(venue_id, url)`,
      // רישום כפול — מארגן (organizer) נפרד מהמועדון המארח + הגנת עריכה ידנית
      `ALTER TABLE tournaments ADD COLUMN IF NOT EXISTS organizer_venue_id INTEGER REFERENCES venues(id) ON DELETE SET NULL`,
      `ALTER TABLE tournaments ADD COLUMN IF NOT EXISTS manually_edited BOOLEAN DEFAULT false`,
      `ALTER TABLE venues ADD COLUMN IF NOT EXISTS registration_url VARCHAR(500)`,
      `ALTER TABLE tournaments ADD COLUMN IF NOT EXISTS address TEXT`,
      `ALTER TABLE tournaments ADD COLUMN IF NOT EXISTS city VARCHAR(100)`,
      // מונה גרסת טוקן — מאפשר ביטול מיידי של כל הטוקנים הקיימים בלחיצת logout
      `ALTER TABLE users ADD COLUMN IF NOT EXISTS token_version INTEGER NOT NULL DEFAULT 0`,
      // הפעלה/כיבוי טורניר בצד הבעלים — למשל השבתת סדרה שבועית זמנית בלי למחוק אותה
      `ALTER TABLE tournaments ADD COLUMN IF NOT EXISTS is_active BOOLEAN NOT NULL DEFAULT true`,
      // מעקב התחברות אחרונה — לזיהוי חשבונות שנרשמו ולא חזרו להתחבר
      `ALTER TABLE users ADD COLUMN IF NOT EXISTS last_login_at TIMESTAMP`,
      // registration_logs היה קיים בפרודקשן רק דרך schema.sql (רץ פעם אחת על מסד ריק) —
      // לא הופיע כאן, כך שסביבה/מסד חדש לא היו יוצרים אותו אוטומטית. מוסיפים גם כאן
      // בתור רשת ביטחון idempotent (no-op על המסד הקיים).
      `CREATE TABLE IF NOT EXISTS registration_logs (
        id                SERIAL PRIMARY KEY,
        tournament_id     INTEGER,
        tournament_name   VARCHAR(200) NOT NULL,
        venue_id          INTEGER,
        venue_name        VARCHAR(200) NOT NULL,
        tournament_date   TIMESTAMP WITH TIME ZONE,
        user_id           INTEGER,
        registrant_name   VARCHAR(200) NOT NULL,
        registrant_phone  VARCHAR(30),
        created_at        TIMESTAMP WITH TIME ZONE DEFAULT NOW()
      )`,
      `CREATE INDEX IF NOT EXISTS idx_reg_logs_tournament ON registration_logs(tournament_id)`,
      `CREATE INDEX IF NOT EXISTS idx_reg_logs_venue      ON registration_logs(venue_id)`,
      `CREATE INDEX IF NOT EXISTS idx_reg_logs_created    ON registration_logs(created_at DESC)`,
      // יומן פניות למאמנים/קורסים (טאב לימודי פוקר) — אותה תבנית בדיוק כמו registration_logs
      `CREATE TABLE IF NOT EXISTS inquiry_logs (
        id               SERIAL PRIMARY KEY,
        lesson_id        VARCHAR(100),
        lesson_name      VARCHAR(200) NOT NULL,
        user_id          INTEGER,
        inquirer_name    VARCHAR(200) NOT NULL,
        inquirer_phone   VARCHAR(30),
        created_at       TIMESTAMP WITH TIME ZONE DEFAULT NOW()
      )`,
      `CREATE INDEX IF NOT EXISTS idx_inquiry_logs_lesson  ON inquiry_logs(lesson_id)`,
      `CREATE INDEX IF NOT EXISTS idx_inquiry_logs_created ON inquiry_logs(created_at DESC)`,
      // יומן פעולות בעמוד פוקר אונליין ובפרסומים שמפנים אליו — אנונימי (בלי שם/טלפון),
      // רק כדי למדוד אילו קלאבים ואילו מיקומי פרסום מביאים שחקנים
      `CREATE TABLE IF NOT EXISTS online_click_logs (
        id          SERIAL PRIMARY KEY,
        action      VARCHAR(30) NOT NULL,
        club_id     VARCHAR(100),
        source      VARCHAR(50),
        created_at  TIMESTAMP WITH TIME ZONE DEFAULT NOW()
      )`,
      `CREATE INDEX IF NOT EXISTS idx_online_click_logs_created ON online_click_logs(created_at DESC)`,
      // ── הגנה מפני scraping (middleware/antiScraping.js) ──
      // טורניר "פיתיון": מוחזר ב-API אבל מוסתר מגולשים בדף — אם מופיע באתר אחר, הועתק מאיתנו
      `ALTER TABLE tournaments ADD COLUMN IF NOT EXISTS is_canary BOOLEAN NOT NULL DEFAULT false`,
      // יומן בקשות שנחסמו/חשודות. בלי user_id — רק מה שצריך לזיהוי הגורף
      `CREATE TABLE IF NOT EXISTS security_events (
        id          SERIAL PRIMARY KEY,
        ip          VARCHAR(64) NOT NULL,
        user_agent  VARCHAR(300),
        method      VARCHAR(10),
        path        VARCHAR(300),
        reason      VARCHAR(60) NOT NULL,
        created_at  TIMESTAMP WITH TIME ZONE DEFAULT NOW()
      )`,
      `CREATE INDEX IF NOT EXISTS idx_security_events_created ON security_events(created_at DESC)`,
      `CREATE INDEX IF NOT EXISTS idx_security_events_ip ON security_events(ip)`,
      // קישורים שמוצגים לגולשים — רק http/https (ניקוי חד-פעמי של ערכים ישנים; כתיבות חדשות
      // נבדקות ב-utils/urlField.js). javascript:/data: וכד' היו רצים אצל מי שלוחץ "הרשמה"
      `UPDATE tournaments SET external_registration_url = NULL
         WHERE external_registration_url ~* '^[[:space:]]*[a-z][a-z0-9+.-]*:' AND external_registration_url !~* '^[[:space:]]*https?://'`,
      `UPDATE venues SET registration_url = NULL
         WHERE registration_url ~* '^[[:space:]]*[a-z][a-z0-9+.-]*:' AND registration_url !~* '^[[:space:]]*https?://'`,
      `UPDATE venues SET website = NULL
         WHERE website ~* '^[[:space:]]*[a-z][a-z0-9+.-]*:' AND website !~* '^[[:space:]]*https?://'`,
      // מונה כניסות (routes/analytics.js) — בלי IP ובלי עוגיות: visitor = גיבוב יומי של
      // IP+דפדפן שמתחלף כל יום, כך שאי אפשר לעקוב אחרי אדם לאורך זמן או לשחזר את ה-IP
      `CREATE TABLE IF NOT EXISTS page_views (
        id          BIGSERIAL PRIMARY KEY,
        day         DATE NOT NULL,
        visitor     CHAR(16) NOT NULL,
        path        VARCHAR(200) NOT NULL,
        source      VARCHAR(100),
        device      VARCHAR(10),
        is_entry    BOOLEAN NOT NULL DEFAULT false,
        created_at  TIMESTAMP WITH TIME ZONE DEFAULT NOW()
      )`,
      `CREATE INDEX IF NOT EXISTS idx_page_views_day ON page_views(day)`,
      // קוד אישי בסימן המים → IP (middleware/antiScraping.js). נמחק אחרי 30 יום
      `CREATE TABLE IF NOT EXISTS watermark_codes (
        day         DATE NOT NULL,
        ip          VARCHAR(64) NOT NULL,
        code        CHAR(5) NOT NULL,
        user_agent  VARCHAR(300),
        views       INT NOT NULL DEFAULT 1,
        first_seen  TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
        last_seen   TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
        PRIMARY KEY (day, ip)
      )`,
      `CREATE INDEX IF NOT EXISTS idx_watermark_codes_code ON watermark_codes(code)`,
      // התראות דחיפה (services/webPush.js, services/userPush.js) — מפתחות VAPID + מנויים
      `CREATE TABLE IF NOT EXISTS app_settings (
        key    VARCHAR(100) PRIMARY KEY,
        value  TEXT NOT NULL
      )`,
      `CREATE TABLE IF NOT EXISTS push_subscriptions (
        endpoint    TEXT PRIMARY KEY,
        p256dh      TEXT NOT NULL,
        auth        TEXT NOT NULL,
        user_id     INT,
        user_agent  VARCHAR(300),
        created_at  TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
        last_ok     TIMESTAMP WITH TIME ZONE
      )`,
      // מי מקבל מה: admin_alerts = התראות הניהול (ברירת מחדל true — כל המנויים הקיימים הם אדמינים),
      // user_alerts = התראות למשתמשים (טורניר חדש במועדון שעוקבים אחריו). מכשיר אחד יכול לקבל את שתיהן.
      `ALTER TABLE push_subscriptions ADD COLUMN IF NOT EXISTS admin_alerts BOOLEAN NOT NULL DEFAULT true`,
      `ALTER TABLE push_subscriptions ADD COLUMN IF NOT EXISTS user_alerts BOOLEAN NOT NULL DEFAULT false`,
      `CREATE INDEX IF NOT EXISTS idx_push_subscriptions_user ON push_subscriptions(user_id)`,
      `CREATE TABLE IF NOT EXISTS venue_follows (
        user_id    INT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        venue_id   INT NOT NULL REFERENCES venues(id) ON DELETE CASCADE,
        created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
        PRIMARY KEY (user_id, venue_id)
      )`,
      `CREATE INDEX IF NOT EXISTS idx_venue_follows_venue ON venue_follows(venue_id)`,
      // days: ימים בשבוע (0=ראשון … 6=שבת) שבהם רוצים התראה + תזכורת ביום הטורניר. NULL = כל הימים (רק "טורניר חדש")
      `ALTER TABLE venue_follows ADD COLUMN IF NOT EXISTS days SMALLINT[]`,
      // ימים מועדפים בכל המועדונים
      `CREATE TABLE IF NOT EXISTS user_day_prefs (
        user_id INT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
        days    SMALLINT[] NOT NULL DEFAULT '{}'
      )`,
      // תזכורות שכבר נשלחו (משתמש + טורניר + תאריך) — כדי לא לשלוח פעמיים באותו יום
      `CREATE TABLE IF NOT EXISTS push_reminders (
        user_id       INT NOT NULL,
        tournament_id INT NOT NULL,
        day           DATE NOT NULL,
        PRIMARY KEY (user_id, tournament_id, day)
      )`,
      // "תזכיר לי" על טורניר ספציפי (כפתור בכרטיס): מופע אחד (טורניר + תאריך), נשלח פעם אחת
      `CREATE TABLE IF NOT EXISTS tournament_reminds (
        user_id       INT NOT NULL,
        tournament_id INT NOT NULL,
        day           DATE NOT NULL,
        created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        sent_at       TIMESTAMPTZ,
        PRIMARY KEY (user_id, tournament_id, day)
      )`,
      // חסימת IP ידנית מהאדמין — רק לנתוני הטורנירים (הדפים עצמם נטענים)
      `CREATE TABLE IF NOT EXISTS blocked_ips (
        ip          VARCHAR(64) PRIMARY KEY,
        reason      VARCHAR(200),
        created_at  TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
        expires_at  TIMESTAMP WITH TIME ZONE
      )`,
      // ── שעשועון הפוקר (services/quiz.js) ──────────────────────────────────
      // שאלות: נכנסות מ-data/quizQuestions.json כ-pending, ומופיעות לגולשים רק אחרי אישור בפאנל
      `CREATE TABLE IF NOT EXISTS quiz_questions (
        id            SERIAL PRIMARY KEY,
        question_key  CHAR(32) NOT NULL UNIQUE,
        category      VARCHAR(20) NOT NULL,
        difficulty    SMALLINT NOT NULL CHECK (difficulty BETWEEN 1 AND 3),
        question      TEXT NOT NULL,
        options       JSONB NOT NULL,
        correct       SMALLINT NOT NULL,
        explanation   TEXT,
        source        TEXT,
        status        VARCHAR(10) NOT NULL DEFAULT 'pending',
        times_shown   INT NOT NULL DEFAULT 0,
        times_correct INT NOT NULL DEFAULT 0,
        flags         INT NOT NULL DEFAULT 0,
        created_at    TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
        updated_at    TIMESTAMP WITH TIME ZONE DEFAULT NOW()
      )`,
      `CREATE INDEX IF NOT EXISTS idx_quiz_questions_status ON quiz_questions(status, category)`,
      // הסט היומי — נקבע בפעם הראשונה שמישהו משחק באותו יום, ואז זהה לכולם
      `CREATE TABLE IF NOT EXISTS quiz_daily_sets (
        day           DATE PRIMARY KEY,
        question_ids  INT[] NOT NULL,
        created_at    TIMESTAMP WITH TIME ZONE DEFAULT NOW()
      )`,
      // משחק: id אקראי ארוך (גם המפתח של אורח למשחק שלו). day = התאריך בישראל
      `CREATE TABLE IF NOT EXISTS quiz_games (
        id            CHAR(32) PRIMARY KEY,
        user_id       INT REFERENCES users(id) ON DELETE CASCADE,
        mode          VARCHAR(10) NOT NULL,
        topic         VARCHAR(20),
        day           DATE NOT NULL,
        question_ids  INT[] NOT NULL,
        idx           INT NOT NULL DEFAULT 0,
        stack         INT NOT NULL,
        bet           INT,
        revealed_at   TIMESTAMP WITH TIME ZONE,
        results       VARCHAR(60) NOT NULL DEFAULT '',
        status        VARCHAR(10) NOT NULL DEFAULT 'active',
        ranked        BOOLEAN NOT NULL DEFAULT false,
        points        INT NOT NULL DEFAULT 0,
        started_at    TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
        finished_at   TIMESTAMP WITH TIME ZONE
      )`,
      `CREATE INDEX IF NOT EXISTS idx_quiz_games_user_day ON quiz_games(user_id, day)`,
      `CREATE INDEX IF NOT EXISTS idx_quiz_games_ranked ON quiz_games(day) WHERE ranked`,
      // סט יומי מדורג אחד לכל משתמש ביום
      `CREATE UNIQUE INDEX IF NOT EXISTS uq_quiz_daily_once ON quiz_games(user_id, day) WHERE mode = 'daily' AND ranked`,
      `CREATE TABLE IF NOT EXISTS quiz_answers (
        game_id       CHAR(32) NOT NULL REFERENCES quiz_games(id) ON DELETE CASCADE,
        idx           INT NOT NULL,
        question_id   INT NOT NULL REFERENCES quiz_questions(id) ON DELETE CASCADE,
        user_id       INT,
        bet           INT NOT NULL,
        choice        SMALLINT,
        correct       BOOLEAN NOT NULL,
        ms            INT,
        created_at    TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
        PRIMARY KEY (game_id, idx)
      )`,
      `CREATE INDEX IF NOT EXISTS idx_quiz_answers_user ON quiz_answers(user_id, created_at)`,
      // דיווחי גולשים על שאלה שגויה
      `CREATE TABLE IF NOT EXISTS quiz_flags (
        id            SERIAL PRIMARY KEY,
        question_id   INT NOT NULL REFERENCES quiz_questions(id) ON DELETE CASCADE,
        user_id       INT,
        reason        VARCHAR(300),
        created_at    TIMESTAMP WITH TIME ZONE DEFAULT NOW()
      )`,
      // כינוי בטבלת הדירוג (אם ריק — שם פרטי + אות ראשונה של המשפחה)
      `ALTER TABLE users ADD COLUMN IF NOT EXISTS quiz_nickname VARCHAR(24)`,
      // גישה לשעשועון בשלב הסגור — המנהל מאשר משתמשים ידנית (או פותח לכולם: app_settings 'quiz_open_to_all')
      `ALTER TABLE users ADD COLUMN IF NOT EXISTS quiz_access BOOLEAN NOT NULL DEFAULT false`,
      // בודק שאלות: משחק גם בשאלות ממתינות ומאשר/פוסל/עורך שאלות (לא שאר פאנל הניהול)
      `ALTER TABLE users ADD COLUMN IF NOT EXISTS quiz_reviewer BOOLEAN NOT NULL DEFAULT false`,
      // מי אישר/פסל/ערך את השאלה לאחרונה
      `ALTER TABLE quiz_questions ADD COLUMN IF NOT EXISTS reviewed_by INT REFERENCES users(id) ON DELETE SET NULL`,
      `ALTER TABLE quiz_questions ADD COLUMN IF NOT EXISTS reviewed_at TIMESTAMP WITH TIME ZONE`,
      // שאלה של מועדון מסוים (צ'אלנג' QR) — NULL = שאלה כללית
      `ALTER TABLE quiz_questions ADD COLUMN IF NOT EXISTS venue_id INT REFERENCES venues(id) ON DELETE CASCADE`,
      // שפת השאלה — לשעשועון בכמה שפות בעתיד
      `ALTER TABLE quiz_questions ADD COLUMN IF NOT EXISTS lang VARCHAR(5) NOT NULL DEFAULT 'he'`,
      `ALTER TABLE quiz_games ADD COLUMN IF NOT EXISTS venue_id INT REFERENCES venues(id) ON DELETE SET NULL`,
      // ספק של בדיקת ה-AI: שאלה שלא אושרה אוטומטית — למה (מוצגת ראשונה בבדיקה; מתאפס כשאדם מטפל בה)
      `ALTER TABLE quiz_questions ADD COLUMN IF NOT EXISTS review_note TEXT`,
      // Hand Logger — מקור כל יד שנשמרה (רגיל / AI), לפאנל הניהול
      ...require('../services/handUsage').SCHEMA_SQL,
      // קהילת הידיים — פוסטים, הצבעות, תגובות, דיווחים
      ...require('../services/community').SCHEMA_SQL,
    ];
    for (const sql of MIGRATIONS) {
      try { await pool.query(sql); } catch (e) { console.error('migration failed:', e.message); }
    }

    // ודא שמשתמש אדמין קיים (תמיד — לא רק ביצירה ראשונה)
    const adminEmail = process.env.ADMIN_EMAIL || 'admin@pokerisrael.org';
    const adminPassword = process.env.ADMIN_PASSWORD || 'Aa123456!';
    const existingAdmin = await pool.query('SELECT id FROM users WHERE email = $1', [adminEmail]);
    if (existingAdmin.rows.length === 0) {
      const hash = await bcrypt.hash(adminPassword, 12);
      await pool.query(
        `INSERT INTO users (name, email, password, phone, role, is_active, email_verified)
         VALUES ($1, $2, $3, $4, 'admin', true, true)`,
        ['מנהל המערכת', adminEmail, hash, '0500000000']
      );
      console.log(`✅ משתמש אדמין נוצר: ${adminEmail}`);
    } else if (process.env.ADMIN_PASSWORD) {
      // אם הוגדר ADMIN_PASSWORD — מעדכן את סיסמת האדמין הקיים (וגם משחרר נעילה)
      const hash = await bcrypt.hash(adminPassword, 12);
      await pool.query(
        `UPDATE users SET password = $1, is_locked = false, failed_login_attempts = 0, role = 'admin', is_active = true
         WHERE email = $2`,
        [hash, adminEmail]
      );
      console.log(`🔑 סיסמת האדמין עודכנה: ${adminEmail}`);
    }
  } catch (err) {
    console.error('❌ שגיאה ביצירת הסכמה:', err.message);
  }
}

module.exports = ensureSchema;
