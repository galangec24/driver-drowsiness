/**
 * Old alerts are deleted automatically: kept for today and yesterday (ALERT_KEEP_DAYS = 2, the
 * family's local day), so Monday's alerts are gone when Wednesday starts.
 */
const fs = require('fs');
const path = require('path');
const request = require('supertest');
const Alert = require('../src/models/Alert');
const media = require('../src/services/mediaStorage');
const alertDispatcher = require('../src/services/alertDispatcher');
const { cutoff, sweep } = require('../src/services/alertRetention');
const { startStack, registerParent, createDriver } = require('./helpers');

let stack;
beforeAll(async () => {
  stack = await startStack();
});
afterAll(async () => stack.stop());
beforeEach(async () => stack.reset());
afterEach(() => jest.restoreAllMocks());

const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46, 0xff, 0xd9]);
const auth = (t) => ({ Authorization: `Bearer ${t}` });
// Wednesday 2026-12-16, 09:00 in Manila (UTC+8)
const NOW = new Date('2026-12-16T01:00:00Z');
const manila = (iso) => new Date(`${iso}+08:00`);

async function alertAt(driver, createdAt, extra = {}) {
  return Alert.create({
    driverId: driver._id,
    parentId: driver.parentId,
    type: 'drowsy',
    confidence: 0.9,
    createdAt,
    ...extra,
  });
}

test('the cutoff is the start of yesterday in the family time zone', () => {
  expect(cutoff(NOW, 2, 'Asia/Manila').toISOString()).toBe(
    manila('2026-12-15T00:00:00').toISOString(),
  );
  expect(cutoff(NOW, 1, 'Asia/Manila').toISOString()).toBe(
    manila('2026-12-16T00:00:00').toISOString(),
  );
  expect(cutoff(NOW, 0, 'Asia/Manila')).toBeNull(); // keep forever
});

test("Monday's alerts are deleted on Wednesday; yesterday's and today's stay", async () => {
  const parent = await registerParent(stack.app);
  const driver = await createDriver(parent.user.id);
  const monday = await alertAt(driver, manila('2026-12-14T23:59:00'));
  const tuesday = await alertAt(driver, manila('2026-12-15T00:01:00'));
  const today = await alertAt(driver, manila('2026-12-16T08:00:00'));

  const res = await sweep(NOW, 2);
  expect(res).toEqual({ hidden: 1, deleted: 1, kept: 0 });
  expect(await Alert.exists({ _id: monday._id })).toBeNull();
  expect(await Alert.exists({ _id: tuesday._id })).not.toBeNull();
  expect(await Alert.exists({ _id: today._id })).not.toBeNull();
});

test('open apps drop the deleted alerts live (same event as removing one by hand)', async () => {
  const parent = await registerParent(stack.app);
  const driver = await createDriver(parent.user.id);
  const old = await alertAt(driver, manila('2026-12-13T10:00:00'));
  const spy = jest.spyOn(alertDispatcher, 'dispatchRemoved');

  await sweep(NOW, 2);
  expect(spy).toHaveBeenCalledWith(String(parent.user.id), [String(old._id)]);
  const list = await request(stack.app).get('/api/alerts').set(auth(parent.token)).expect(200);
  expect(list.body.alerts.map((a) => a.id)).not.toContain(String(old._id));
});

test('their photos are deleted', async () => {
  const parent = await registerParent(stack.app);
  const driver = await createDriver(parent.user.id);
  const old = await alertAt(driver, manila('2026-12-13T10:00:00'));
  old.snapshotUrl = await media.storeAlertSnapshot(
    String(driver._id),
    String(old._id),
    JPEG,
    'jpeg',
  );
  await old.save();
  const file = path.join(media.UPLOAD_DIR, 'alerts', String(driver._id), `${old._id}.jpg`);
  expect(fs.existsSync(file)).toBe(true);

  await sweep(NOW, 2);
  expect(fs.existsSync(file)).toBe(false);
});

test('alerts a parent labelled stay hidden, without a photo, as training labels', async () => {
  const parent = await registerParent(stack.app);
  const driver = await createDriver(parent.user.id);
  const labelled = await alertAt(driver, manila('2026-12-13T10:00:00'), {
    feedback: { falseAlarm: true, by: 'web', at: manila('2026-12-13T10:05:00') },
  });
  const realAlarm = await alertAt(driver, manila('2026-12-13T11:00:00'), {
    feedback: { falseAlarm: false, by: 'apk', at: manila('2026-12-13T11:05:00') },
  });

  expect(await sweep(NOW, 2)).toEqual({ hidden: 2, deleted: 0, kept: 2 });
  const kept = await Alert.find({ _id: { $in: [labelled._id, realAlarm._id] } }).lean();
  expect(kept).toHaveLength(2);
  expect(kept.every((a) => a.removedAt && !a.snapshotUrl)).toBe(true);
  // Running again changes nothing.
  expect(await sweep(NOW, 2)).toEqual({ hidden: 0, deleted: 0, kept: 2 });
});

test('ALERT_KEEP_DAYS=0 keeps everything', async () => {
  const parent = await registerParent(stack.app);
  const driver = await createDriver(parent.user.id);
  await alertAt(driver, manila('2026-01-01T10:00:00'));
  expect(await sweep(NOW, 0)).toEqual({ hidden: 0, deleted: 0, kept: 0 });
  expect(await Alert.countDocuments()).toBe(1);
});
