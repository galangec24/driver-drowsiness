const mongoose = require('mongoose');

/**
 * A guided training session shown in the admin console's Recordings tab (presentations / defense):
 * the session video and per-step sample eye crops live in GridFS (bucket "demo"), admin-only.
 * Made by ml/scripts/make_demo.py, uploaded by `npm run demo:publish`.
 */
const stepSchema = new mongoose.Schema(
  {
    key: String,
    title: String,
    hint: String,
    teaches: String,
    video: String, // 'alert' | 'drowsy' (which original clip)
    start: Number, // seconds in the demo video
    end: Number,
    open: Number, // eye crops labelled Open / Closed from this step
    closed: Number,
    sheetFileId: mongoose.Schema.Types.ObjectId,
  },
  { _id: false },
);

const demoSessionSchema = new mongoose.Schema(
  {
    session: { type: String, required: true, unique: true },
    driver: String,
    recorded: Date,
    complete: Boolean,
    duration: Number,
    size: [Number],
    videoFileId: { type: mongoose.Schema.Types.ObjectId, required: true },
    videoBytes: Number,
    steps: [stepSchema],
  },
  { timestamps: true },
);

demoSessionSchema.methods.toPublic = function toPublic() {
  return {
    id: this._id.toString(),
    session: this.session,
    driver: this.driver,
    recorded: this.recorded,
    complete: this.complete,
    duration: this.duration,
    videoFileId: this.videoFileId.toString(),
    videoBytes: this.videoBytes,
    publishedAt: this.createdAt,
    steps: this.steps.map((s) => ({
      key: s.key,
      title: s.title,
      hint: s.hint,
      teaches: s.teaches,
      video: s.video,
      start: s.start,
      end: s.end,
      open: s.open,
      closed: s.closed,
      sheetFileId: s.sheetFileId ? s.sheetFileId.toString() : null,
    })),
  };
};

module.exports = mongoose.model('DemoSession', demoSessionSchema);
