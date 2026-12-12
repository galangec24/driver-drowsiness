const demoStore = require('../services/demoStore');
const HttpError = require('../utils/httpError');

/** GET /api/admin/demo: the guided training sessions published for presentations. */
async function list(_req, res) {
  res.json({ sessions: await demoStore.list() });
}

/**
 * GET /api/admin/demo/files/:id: the session video or a crop sheet. Supports byte ranges so the
 * browser can seek (the web app fetches it with the admin's token and plays it from memory).
 */
async function file(req, res) {
  const f = await demoStore.findFile(req.params.id);
  if (!f) throw new HttpError(404, 'File not found');
  const type = (f.metadata && f.metadata.contentType) || 'application/octet-stream';
  res.set({
    'Content-Type': type,
    'Accept-Ranges': 'bytes',
    'Cache-Control': 'private, max-age=3600',
  });
  const m = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');
  if (m && (m[1] || m[2])) {
    const start = m[1] ? Number(m[1]) : Math.max(0, f.length - Number(m[2]));
    const end = m[1] && m[2] ? Math.min(Number(m[2]), f.length - 1) : f.length - 1;
    if (start > end || start >= f.length) {
      res.status(416).set('Content-Range', `bytes */${f.length}`).end();
      return;
    }
    res
      .status(206)
      .set({
        'Content-Range': `bytes ${start}-${end}/${f.length}`,
        'Content-Length': end - start + 1,
      });
    demoStore.openFile(req.params.id, { start, end: end + 1 }).pipe(res);
    return;
  }
  res.set('Content-Length', f.length);
  demoStore.openFile(req.params.id).pipe(res);
}

/** DELETE /api/admin/demo/:id: remove a session and its files (it shows the driver's face). */
async function remove(req, res) {
  if (!(await demoStore.remove(req.params.id))) throw new HttpError(404, 'Session not found');
  res.status(204).end();
}

module.exports = { list, file, remove };
