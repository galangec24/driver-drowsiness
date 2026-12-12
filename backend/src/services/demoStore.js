const fs = require('fs');
const path = require('path');
const mongoose = require('mongoose');
const DemoSession = require('../models/DemoSession');

/** GridFS bucket for demo videos and crop sheets (MongoDB is the only data store). */
function bucket() {
  return new mongoose.mongo.GridFSBucket(mongoose.connection.db, { bucketName: 'demo' });
}

function upload(file, contentType, metadata) {
  return new Promise((resolve, reject) => {
    const stream = bucket().openUploadStream(path.basename(file), {
      metadata: { ...metadata, contentType },
    });
    fs.createReadStream(file)
      .on('error', reject)
      .pipe(stream)
      .on('error', reject)
      .on('finish', () => resolve(stream.id));
  });
}

async function deleteFiles(doc) {
  const ids = [doc.videoFileId, ...doc.steps.map((s) => s.sheetFileId)].filter(Boolean);
  await Promise.all(
    ids.map((id) =>
      bucket()
        .delete(id)
        .catch(() => {}),
    ),
  );
}

/**
 * Upload one demo package (ml/data/demo/<session>/: manifest.json, demo.mp4, sheet-*.png),
 * replacing an earlier upload of the same session.
 */
async function publish(dir) {
  const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8'));
  const video = path.join(dir, 'demo.mp4');
  if (!fs.existsSync(video))
    throw new Error(`${dir}: demo.mp4 missing (run ml/scripts/make_demo.py)`);
  const meta = { session: manifest.session };
  const videoFileId = await upload(video, 'video/mp4', meta);
  const steps = [];
  for (const s of manifest.steps) {
    const sheet = s.sheet ? path.join(dir, s.sheet) : null;
    const sheetFileId =
      sheet && fs.existsSync(sheet) ? await upload(sheet, 'image/png', meta) : null;
    steps.push({ ...s, sheetFileId });
  }
  const old = await DemoSession.findOne({ session: manifest.session });
  const doc = await DemoSession.findOneAndUpdate(
    { session: manifest.session },
    {
      session: manifest.session,
      driver: manifest.driver,
      recorded: manifest.recorded ? new Date(manifest.recorded) : null,
      complete: manifest.complete,
      duration: manifest.duration,
      size: manifest.size,
      videoFileId,
      videoBytes: fs.statSync(video).size,
      steps,
    },
    { upsert: true, new: true, setDefaultsOnInsert: true },
  );
  if (old) await deleteFiles(old);
  return doc;
}

async function list() {
  const docs = await DemoSession.find().sort({ recorded: -1 });
  return docs.map((d) => d.toPublic());
}

/** A stored file (video or sheet) that belongs to a demo session, or null. */
async function findFile(id) {
  if (!mongoose.isValidObjectId(id)) return null;
  const [file] = await bucket()
    .find({ _id: new mongoose.Types.ObjectId(id) })
    .toArray();
  return file || null;
}

function openFile(id, range) {
  return bucket().openDownloadStream(new mongoose.Types.ObjectId(id), range);
}

async function remove(id) {
  if (!mongoose.isValidObjectId(id)) return false;
  const doc = await DemoSession.findById(id);
  if (!doc) return false;
  await deleteFiles(doc);
  await doc.deleteOne();
  return true;
}

module.exports = { publish, list, findFile, openFile, remove };
