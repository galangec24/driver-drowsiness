const fs = require('fs');
const os = require('os');
const path = require('path');
const mongoose = require('mongoose');
const request = require('supertest');
const User = require('../src/models/User');
const DemoSession = require('../src/models/DemoSession');
const demoStore = require('../src/services/demoStore');
const { startStack, registerParent } = require('./helpers');

let stack;
let dir;
beforeAll(async () => {
  stack = await startStack();
});
afterAll(async () => {
  await stack.stop();
});
beforeEach(async () => {
  await stack.reset();
  // GridFS collections aren't models, so the stack reset leaves them: clear them here.
  await Promise.all(
    ['demo.files', 'demo.chunks'].map((c) => mongoose.connection.db.collection(c).deleteMany({})),
  );
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gd-demo-'));
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

const auth = (t) => ({ Authorization: `Bearer ${t}` });
const VIDEO = Buffer.from('0123456789abcdefghij'); // stands in for demo.mp4

function writePackage({ session = 'galang-20261212-1509', video = VIDEO } = {}) {
  fs.writeFileSync(path.join(dir, 'demo.mp4'), video);
  fs.writeFileSync(path.join(dir, 'sheet-left-eye-shut.png'), Buffer.from('PNG'));
  fs.writeFileSync(
    path.join(dir, 'manifest.json'),
    JSON.stringify({
      session,
      driver: 'galang',
      recorded: '2026-12-12T15:13:00',
      complete: true,
      duration: 260,
      size: [640, 480],
      steps: [
        {
          key: 'calibrate',
          title: 'Look ahead',
          teaches: 'baseline',
          start: 4,
          end: 34,
          open: 150,
          closed: 0,
          sheet: null,
        },
        {
          key: 'left-eye-shut',
          title: 'Close your LEFT eye only',
          teaches: 'One eye shut is NOT drowsiness',
          start: 38,
          end: 58,
          open: 21,
          closed: 27,
          sheet: 'sheet-left-eye-shut.png',
        },
      ],
    }),
  );
}

async function admin() {
  const parent = await registerParent(stack.app);
  await User.updateOne({ _id: parent.user.id }, { role: 'admin' });
  return parent;
}

const demoFiles = () => mongoose.connection.db.collection('demo.files').countDocuments();

test('a published session is listed for admins with its steps, video and crop sheets', async () => {
  writePackage();
  await demoStore.publish(dir);
  const { token } = await admin();

  const res = await request(stack.app).get('/api/admin/demo').set(auth(token)).expect(200);
  expect(res.body.sessions).toHaveLength(1);
  const s = res.body.sessions[0];
  expect(s).toMatchObject({
    session: 'galang-20261212-1509',
    driver: 'galang',
    duration: 260,
    videoBytes: 20,
  });
  expect(s.steps.map((x) => [x.key, x.open, x.closed])).toEqual([
    ['calibrate', 150, 0],
    ['left-eye-shut', 21, 27],
  ]);
  expect(s.steps[0].sheetFileId).toBeNull();

  const video = await request(stack.app)
    .get(`/api/admin/demo/files/${s.videoFileId}`)
    .set(auth(token))
    .expect(200);
  expect(video.headers['content-type']).toBe('video/mp4');
  expect(Buffer.from(video.body).toString()).toBe(VIDEO.toString());
  const sheet = await request(stack.app)
    .get(`/api/admin/demo/files/${s.steps[1].sheetFileId}`)
    .set(auth(token));
  expect(sheet.status).toBe(200);
  expect(sheet.headers['content-type']).toBe('image/png');
});

test('the video supports byte ranges so the player can seek', async () => {
  writePackage();
  const doc = await demoStore.publish(dir);
  const { token } = await admin();
  const url = `/api/admin/demo/files/${doc.videoFileId}`;

  const part = await request(stack.app)
    .get(url)
    .set(auth(token))
    .set('Range', 'bytes=10-14')
    .expect(206);
  expect(part.headers['content-range']).toBe('bytes 10-14/20');
  expect(Buffer.from(part.body).toString()).toBe('abcde');
  const tail = await request(stack.app)
    .get(url)
    .set(auth(token))
    .set('Range', 'bytes=-3')
    .expect(206);
  expect(Buffer.from(tail.body).toString()).toBe('hij');
  await request(stack.app).get(url).set(auth(token)).set('Range', 'bytes=50-').expect(416);
});

test('parents and signed-out users cannot see the recordings (they show a face)', async () => {
  writePackage();
  const doc = await demoStore.publish(dir);
  const parent = await registerParent(stack.app);

  await request(stack.app).get('/api/admin/demo').set(auth(parent.token)).expect(403);
  await request(stack.app)
    .get(`/api/admin/demo/files/${doc.videoFileId}`)
    .set(auth(parent.token))
    .expect(403);
  await request(stack.app).get(`/api/admin/demo/files/${doc.videoFileId}`).expect(401);
});

test('re-publishing replaces the session and its old files', async () => {
  writePackage();
  await demoStore.publish(dir);
  writePackage({ video: Buffer.from('a newer, longer video file') });
  const doc = await demoStore.publish(dir);

  expect(await DemoSession.countDocuments()).toBe(1);
  expect(doc.videoBytes).toBe(26);
  expect(await demoFiles()).toBe(2); // one video + one sheet, the old pair deleted
});

test('deleting a session removes its files; unknown ids are 404', async () => {
  writePackage();
  const doc = await demoStore.publish(dir);
  const { token } = await admin();

  await request(stack.app).delete(`/api/admin/demo/${doc.id}`).set(auth(token)).expect(204);
  expect(await DemoSession.countDocuments()).toBe(0);
  expect(await demoFiles()).toBe(0);
  await request(stack.app).delete(`/api/admin/demo/${doc.id}`).set(auth(token)).expect(404);
  await request(stack.app)
    .get(`/api/admin/demo/files/${doc.videoFileId}`)
    .set(auth(token))
    .expect(404);
  await request(stack.app).get('/api/admin/demo/files/not-an-id').set(auth(token)).expect(404);
});
