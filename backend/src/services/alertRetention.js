/**
 * Old alerts are deleted automatically, so the database (and the parents' lists) don't keep
 * growing: alerts are kept for ALERT_KEEP_DAYS local days (default 2 = today and yesterday, in
 * ALERT_TIMEZONE). Monday's alerts disappear when Wednesday starts.
 *
 * Every hour (and at server start):
 *   1. alerts older than that are taken off the parents' lists, live (socket "alert:removed", the
 *      same event as removing one by hand), and their photos are deleted;
 *   2. their records are then deleted from the database, except the ones a parent marked
 *      "False alarm" / "Real alarm": those few stay hidden as training labels for the false-alarm
 *      verifier (ml/, `npm run export:feedback`), without a photo.
 */
const Alert = require('../models/Alert');
const { env } = require('../config/env');
const logger = require('../config/logger');
const alertDispatcher = require('./alertDispatcher');
const snapshotCleanup = require('./snapshotCleanup');
const { startOfLocalDay } = require('../utils/alertDay');

const DAY_MS = 24 * 60 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;

/** Alerts created before this are deleted (null = keep forever). */
function cutoff(now = new Date(), keepDays = env.alertKeepDays, timeZone = env.alertTimezone) {
  if (!keepDays) return null;
  // Start of the oldest day still kept: today for 1, yesterday for 2...
  return startOfLocalDay(new Date(now.getTime() - (keepDays - 1) * DAY_MS), timeZone);
}

/** Delete alerts older than the retention window. Returns { hidden, deleted, kept }. */
async function sweep(now = new Date(), keepDays = env.alertKeepDays) {
  const before = cutoff(now, keepDays);
  if (!before) return { hidden: 0, deleted: 0, kept: 0 };
  const old = { createdAt: { $lt: before } };

  // 1. Off the parents' lists (live) and photos deleted.
  const visible = await Alert.find({ ...old, removedAt: null })
    .select('_id parentId driverId snapshotUrl')
    .lean();
  if (visible.length) {
    await Alert.updateMany({ _id: { $in: visible.map((a) => a._id) } }, { removedAt: now });
    const byParent = new Map();
    for (const a of visible) {
      const key = String(a.parentId);
      byParent.set(key, [...(byParent.get(key) || []), String(a._id)]);
    }
    for (const [parentId, ids] of byParent) alertDispatcher.dispatchRemoved(parentId, ids);
  }
  // Photos of every old alert, also ones removed by hand earlier whose photo delete failed.
  const withPhoto = await Alert.find({ ...old, snapshotUrl: { $exists: true, $ne: null } })
    .select('_id driverId snapshotUrl')
    .lean();
  await snapshotCleanup.forgetPhotos(withPhoto);

  // 2. Records gone, except parent-labelled ones (training labels, no photo, hidden).
  const labelled = { 'feedback.falseAlarm': { $in: [true, false] } };
  const { deletedCount } = await Alert.deleteMany({ ...old, $nor: [labelled] });
  const kept = await Alert.countDocuments({ ...old, ...labelled });
  const result = { hidden: visible.length, deleted: deletedCount, kept };
  if (visible.length || deletedCount) logger.info({ ...result, before }, 'old alerts deleted');
  return result;
}

/** Sweep now and every hour (unref'd: never keeps the process alive). Returns a stopper. */
function schedule(everyMs = HOUR_MS) {
  const tick = () =>
    sweep().catch((err) => logger.warn({ err: err.message }, 'old alert clean-up failed'));
  tick();
  const timer = setInterval(tick, everyMs);
  timer.unref();
  return { stop: () => clearInterval(timer) };
}

module.exports = { cutoff, sweep, schedule };
