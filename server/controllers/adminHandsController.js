// Admin panel: every recorded hand and monthly feature usage (services/handUsage.js).
// Mounted under routes/admin.js, which already requires an authenticated admin.
const pool = require('../config/db');
const { loadUsageData, listHands, monthlyUsage, NARRATION_LOG_START } = require('../services/handUsage');

const FLOWS = ['', 'regular', 'ai', 'audio', 'unknown'];

exports.getHands = async (req, res) => {
  const limit = req.query.limit === undefined ? 50 : Number(req.query.limit);
  const offset = req.query.offset === undefined ? 0 : Number(req.query.offset);
  const flow = req.query.flow || '';
  const search = typeof req.query.search === 'string' ? req.query.search : '';
  if (!Number.isInteger(limit) || limit < 1 || !Number.isInteger(offset) || offset < 0 || !FLOWS.includes(flow)) {
    return res.status(400).json({ message: 'פרמטרים לא תקינים' });
  }
  try {
    const { rows, logs } = await loadUsageData(pool);
    res.json(listHands(rows, logs, { flow, search, limit: Math.min(limit, 200), offset }));
  } catch (err) {
    console.error('[AdminHands] list failed:', err);
    res.status(500).json({ message: 'שגיאת שרת' });
  }
};

exports.getUsage = async (req, res) => {
  try {
    const { rows, logs } = await loadUsageData(pool);
    res.json({ months: monthlyUsage(rows, logs), narration_log_start: NARRATION_LOG_START });
  } catch (err) {
    console.error('[AdminHands] usage failed:', err);
    res.status(500).json({ message: 'שגיאת שרת' });
  }
};
