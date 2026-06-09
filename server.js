/**
 * AI Training Program — Multi-Track, Multi-Batch, Multi-Instructor Submission Tracker
 * Pure JavaScript — no native compilation required
 */

const express = require('express');
const cors    = require('cors');
const path    = require('path');
const fs      = require('fs');
const multer  = require('multer');
const { v4: uuidv4 } = require('uuid');

const app         = express();
const PORT        = process.env.PORT        || 3000;
const ADMIN_KEY   = process.env.ADMIN_KEY   || 'admin1234';
const DATA_DIR    = process.env.DATA_DIR    || './data';
const UPLOADS_DIR = process.env.UPLOADS_DIR || path.join(DATA_DIR, 'uploads');

[DATA_DIR, UPLOADS_DIR].forEach(d => { if (!fs.existsSync(d)) fs.mkdirSync(d, { recursive: true }); });

app.use(cors());
app.use(express.json());
app.use(express.urlencoded({ extended: true }));
app.use('/uploads', express.static(UPLOADS_DIR));
app.use(express.static(path.join(__dirname, 'public')));

// ── JSON Store ─────────────────────────────────────────────────────────────────
function load(file, fallback = []) {
  try { return JSON.parse(fs.readFileSync(path.join(DATA_DIR, file), 'utf8')); }
  catch { return fallback; }
}
function save(file, data) {
  fs.writeFileSync(path.join(DATA_DIR, file), JSON.stringify(data, null, 2));
}

const getInstructors = () => load('instructors.json');
const getTracks      = () => load('tracks.json');
const getBatches     = () => load('batches.json');
const getStudents    = () => load('students.json');
const getSessions    = () => load('sessions.json');
const getSubmissions = () => load('submissions.json');
const getMissed      = () => load('missed.json');

// ── Scoring ────────────────────────────────────────────────────────────────────
const SCORE = { VALID: 1, MISSED: -1, INVALID: -2 };
const PASS_THRESHOLD = 0.75;

function getStudentScore(studentId) {
  const student = getStudents().find(s => s.id === studentId);
  if (!student) return { validCount:0, invalidCount:0, missedCount:0, score:0, maxPossible:0, percentage:'0.0', passing:false };

  const batchSessions = getSessions().filter(s => s.batch_id === student.batch_id);
  const sessionIds    = new Set(batchSessions.map(s => s.id));
  const subs          = getSubmissions().filter(s => s.student_id === studentId && sessionIds.has(s.session_id));
  const missed        = getMissed().filter(m => m.student_id === studentId && sessionIds.has(m.session_id));

  const validCount   = subs.filter(s => s.is_valid && !s.is_late).length;
  const invalidCount = subs.filter(s => !s.is_valid || s.is_late).length;
  const missedCount  = missed.length;
  const score        = validCount * SCORE.VALID + invalidCount * SCORE.INVALID + missedCount * SCORE.MISSED;
  const completed    = batchSessions.filter(s => !s.is_open && s.closes_at).length;

  return { validCount, invalidCount, missedCount, score, maxPossible: completed,
    percentage: completed > 0 ? (validCount / completed * 100).toFixed(1) : '0.0',
    passing: completed > 0 && (validCount / completed) >= PASS_THRESHOLD };
}

function getBatchSummary(batchId) {
  const students = getStudents().filter(s => s.batch_id === batchId);
  const scores   = students.map(s => getStudentScore(s.id));
  const passing  = scores.filter(s => s.passing).length;
  return { total: students.length, passing, failing: students.length - passing,
    passRate: students.length > 0 ? (passing / students.length * 100).toFixed(1) : '0.0',
    students: students.map((s, i) => ({ ...s, score: scores[i] })) };
}

// ── Validation ─────────────────────────────────────────────────────────────────
function validateSubmission(type, content, fileName) {
  if (type === 'text') {
    if (!content || content.trim().length < 30) return { valid:false, notes:'Text too short (min 30 chars).' };
    if (/^(n\/a|none|nothing|blank|test|hello|hi|\.+)$/i.test(content.trim())) return { valid:false, notes:'Submission looks like a placeholder.' };
    return { valid:true, notes:'Text submission accepted.' };
  }
  if (type === 'link') {
    try {
      const u = new URL(content);
      if (!['http:','https:'].includes(u.protocol)) return { valid:false, notes:'Invalid URL protocol.' };
      return { valid:true, notes:'Link submission accepted.' };
    } catch { return { valid:false, notes:'Invalid URL.' }; }
  }
  if (type === 'file') {
    if (!fileName) return { valid:false, notes:'No file received.' };
    return { valid:true, notes:`File "${fileName}" accepted.` };
  }
  return { valid:false, notes:'Unknown submission type.' };
}

// ── Auth Middleware ────────────────────────────────────────────────────────────
function adminAuth(req, res, next) {
  const key = req.headers['x-admin-key'] || req.query.adminKey;
  if (key !== ADMIN_KEY) return res.status(401).json({ error:'Unauthorized' });
  next();
}

function instructorAuth(req, res, next) {
  const key        = req.headers['x-instructor-key'] || req.query.instructorKey;
  const instructor = getInstructors().find(i => i.key === key);
  if (!instructor) return res.status(401).json({ error:'Unauthorized' });
  req.instructor = instructor;
  next();
}

// Admin OR the instructor who owns the relevant batch
function flexAuth(req, res, next) {
  const adminKey = req.headers['x-admin-key'] || req.query.adminKey;
  if (adminKey === ADMIN_KEY) { req.isAdmin = true; return next(); }
  const instrKey   = req.headers['x-instructor-key'] || req.query.instructorKey;
  const instructor = getInstructors().find(i => i.key === instrKey);
  if (!instructor) return res.status(401).json({ error:'Unauthorized' });
  req.instructor = instructor;
  next();
}

function genKey() { return Math.random().toString(36).slice(2,10).toUpperCase(); }

// ── File Upload ────────────────────────────────────────────────────────────────
const upload = multer({
  dest: UPLOADS_DIR,
  limits: { fileSize: 20 * 1024 * 1024 },
  fileFilter: (req, file, cb) => {
    const ok = ['.pdf','.docx','.xlsx','.txt','.html','.zip','.png','.jpg','.jpeg'];
    cb(null, ok.includes(path.extname(file.originalname).toLowerCase()));
  }
});

// ══════════════════════════════════════════════════════════════════════════════
// STUDENT ROUTES
// ══════════════════════════════════════════════════════════════════════════════

app.get('/api/status', (req, res) => {
  const { batchId } = req.query;
  const now = Date.now();
  let open = getSessions().filter(s => s.is_open);
  if (batchId) open = open.filter(s => s.batch_id === batchId);
  res.json({
    openSessions: open.map(s => ({ ...s,
      seconds_remaining: s.closes_at ? Math.max(0, Math.floor((new Date(s.closes_at) - now) / 1000)) : 0 })),
    serverTime: new Date().toISOString()
  });
});

app.get('/api/student/:id', (req, res) => {
  const student = getStudents().find(s => s.id === req.params.id);
  if (!student) return res.status(404).json({ error:'Student not found' });

  const batch      = getBatches().find(b => b.id === student.batch_id)           || {};
  const track      = getTracks().find(t => t.id === batch.track_id)              || {};
  const instructor = getInstructors().find(i => i.id === batch.instructor_id)    || {};
  const sessions   = getSessions().filter(s => s.batch_id === student.batch_id);
  const sessionIds = new Set(sessions.map(s => s.id));
  const submissions = getSubmissions()
    .filter(s => s.student_id === student.id && sessionIds.has(s.session_id))
    .map(sub => { const ses = sessions.find(s => s.id === sub.session_id) || {};
      return { ...sub, day_number: ses.day_number, exercise_number: ses.exercise_number, title: ses.title }; })
    .sort((a,b) => (a.day_number - b.day_number) || (a.exercise_number - b.exercise_number));

  res.json({ student: { ...student, batch_name: batch.name, track_name: track.name, instructor_name: instructor.name },
    score: getStudentScore(student.id), submissions });
});

app.post('/api/submit', upload.single('file'), (req, res) => {
  const { studentId, sessionId, submissionType, content } = req.body;
  const student = getStudents().find(s => s.id === studentId);
  if (!student) return res.status(404).json({ error:'Student ID not found. Ask your instructor.' });

  const session = getSessions().find(s => s.id === sessionId);
  if (!session)            return res.status(404).json({ error:'Session not found.' });
  if (!session.is_open)    return res.status(400).json({ error:'This exercise window is closed.' });
  if (session.batch_id !== student.batch_id) return res.status(403).json({ error:'This session is not for your batch.' });

  const subs = getSubmissions();
  if (subs.find(s => s.student_id === studentId && s.session_id === sessionId))
    return res.status(400).json({ error:'You already submitted for this exercise.' });

  const now    = new Date();
  const isLate = !!(session.closes_at && now > new Date(session.closes_at));
  const fileName = req.file ? req.file.originalname : null;
  const { valid, notes } = validateSubmission(submissionType, content, fileName);

  subs.push({ id: uuidv4(), student_id: studentId, session_id: sessionId, submitted_at: now.toISOString(),
    submission_type: submissionType, content: submissionType === 'file' ? (req.file?.filename || null) : content,
    file_name: fileName, file_size: req.file?.size || null,
    is_valid: valid, is_late: isLate, score_impact: valid && !isLate ? SCORE.VALID : SCORE.INVALID, validator_notes: notes });
  save('submissions.json', subs);

  res.json({ success:true, message: valid ? '✅ Submission received!' : '⚠️ Flagged as invalid.', notes, isLate,
    currentScore: getStudentScore(studentId) });
});

// ══════════════════════════════════════════════════════════════════════════════
// ADMIN — INSTRUCTORS
// ══════════════════════════════════════════════════════════════════════════════

app.get('/admin/instructors', adminAuth, (req, res) => {
  const batches = getBatches();
  res.json(getInstructors().map(i => ({ ...i, batch_count: batches.filter(b => b.instructor_id === i.id).length })));
});

app.post('/admin/instructors', adminAuth, (req, res) => {
  const { name, email } = req.body;
  if (!name) return res.status(400).json({ error:'Name required' });
  const instructors = getInstructors();
  const instructor  = { id: uuidv4(), name, email: email || null, key: genKey(), created_at: new Date().toISOString() };
  instructors.push(instructor);
  save('instructors.json', instructors);
  res.json({ success:true, instructor });
});

app.delete('/admin/instructors/:id', adminAuth, (req, res) => {
  save('instructors.json', getInstructors().filter(i => i.id !== req.params.id));
  res.json({ success:true });
});

app.post('/admin/instructors/:id/regenerate-key', adminAuth, (req, res) => {
  const instructors = getInstructors();
  const idx = instructors.findIndex(i => i.id === req.params.id);
  if (idx === -1) return res.status(404).json({ error:'Not found' });
  instructors[idx].key = genKey();
  save('instructors.json', instructors);
  res.json({ success:true, key: instructors[idx].key });
});

// ══════════════════════════════════════════════════════════════════════════════
// ADMIN — TRACKS
// ══════════════════════════════════════════════════════════════════════════════

app.get('/admin/tracks', adminAuth, (req, res) => {
  const batches = getBatches();
  res.json(getTracks().map(t => ({ ...t, batch_count: batches.filter(b => b.track_id === t.id).length })));
});

app.post('/admin/tracks', adminAuth, (req, res) => {
  const { name, description } = req.body;
  if (!name) return res.status(400).json({ error:'Name required' });
  const tracks = getTracks();
  const track  = { id: uuidv4(), name, description: description || '', created_at: new Date().toISOString() };
  tracks.push(track);
  save('tracks.json', tracks);
  res.json({ success:true, track });
});

app.delete('/admin/tracks/:id', adminAuth, (req, res) => {
  save('tracks.json', getTracks().filter(t => t.id !== req.params.id));
  res.json({ success:true });
});

// ══════════════════════════════════════════════════════════════════════════════
// ADMIN — BATCHES
// ══════════════════════════════════════════════════════════════════════════════

app.get('/admin/batches', adminAuth, (req, res) => {
  const tracks = getTracks(); const instructors = getInstructors(); const sessions = getSessions();
  res.json(getBatches().map(b => {
    const track = tracks.find(t => t.id === b.track_id) || {};
    const instr = instructors.find(i => i.id === b.instructor_id) || {};
    const sum   = getBatchSummary(b.id);
    return { ...b, track_name: track.name, instructor_name: instr.name,
      student_count: sum.total, pass_rate: sum.passRate,
      session_count: sessions.filter(s => s.batch_id === b.id).length,
      open_sessions: sessions.filter(s => s.batch_id === b.id && s.is_open).length };
  }));
});

app.post('/admin/batches', adminAuth, (req, res) => {
  const { name, track_id, instructor_id, start_date } = req.body;
  if (!name || !track_id || !instructor_id) return res.status(400).json({ error:'name, track_id, instructor_id required' });
  const batches = getBatches();
  const batch   = { id: uuidv4(), name, track_id, instructor_id, start_date: start_date || null, status:'active', created_at: new Date().toISOString() };
  batches.push(batch);
  save('batches.json', batches);
  res.json({ success:true, batch });
});

app.patch('/admin/batches/:id', adminAuth, (req, res) => {
  const batches = getBatches();
  const idx = batches.findIndex(b => b.id === req.params.id);
  if (idx === -1) return res.status(404).json({ error:'Not found' });
  batches[idx] = { ...batches[idx], ...req.body, id: batches[idx].id };
  save('batches.json', batches);
  res.json({ success:true });
});

app.delete('/admin/batches/:id', adminAuth, (req, res) => {
  save('batches.json', getBatches().filter(b => b.id !== req.params.id));
  res.json({ success:true });
});

// ══════════════════════════════════════════════════════════════════════════════
// ADMIN / INSTRUCTOR — STUDENTS
// ══════════════════════════════════════════════════════════════════════════════

app.get('/admin/students', flexAuth, (req, res) => {
  const { batch_id } = req.query;
  const batches = getBatches(); const tracks = getTracks();
  let students = getStudents();

  if (req.instructor && !req.isAdmin) {
    const myBatchIds = new Set(batches.filter(b => b.instructor_id === req.instructor.id).map(b => b.id));
    students = students.filter(s => myBatchIds.has(s.batch_id));
  }
  if (batch_id) students = students.filter(s => s.batch_id === batch_id);

  res.json(students.sort((a,b) => a.name.localeCompare(b.name)).map(s => {
    const batch = batches.find(b => b.id === s.batch_id) || {};
    const track = tracks.find(t => t.id === batch.track_id) || {};
    return { ...s, batch_name: batch.name, track_name: track.name, score: getStudentScore(s.id) };
  }));
});

app.post('/admin/students', flexAuth, (req, res) => {
  const { students: newStudents, batch_id } = req.body;
  if (req.instructor && !req.isAdmin) {
    const myBatchIds = new Set(getBatches().filter(b => b.instructor_id === req.instructor.id).map(b => b.id));
    if (batch_id && !myBatchIds.has(batch_id)) return res.status(403).json({ error:'Not your batch.' });
  }
  const students = getStudents(); const results = [];
  for (const s of newStudents) {
    const bId = s.batch_id || batch_id;
    if (!bId) continue;
    if (s.email && students.find(ex => ex.email === s.email)) continue;
    const id = uuidv4().split('-')[0].toUpperCase();
    students.push({ id, name: s.name, email: s.email || null, batch_id: bId, created_at: new Date().toISOString() });
    results.push({ id, name: s.name });
  }
  save('students.json', students);
  res.json({ added: results });
});

app.delete('/admin/students/:id', flexAuth, (req, res) => {
  if (req.instructor && !req.isAdmin) {
    const student = getStudents().find(s => s.id === req.params.id);
    const batch   = getBatches().find(b => b.id === student?.batch_id);
    if (!batch || batch.instructor_id !== req.instructor.id) return res.status(403).json({ error:'Not your batch.' });
  }
  save('students.json', getStudents().filter(s => s.id !== req.params.id));
  res.json({ success:true });
});

// ══════════════════════════════════════════════════════════════════════════════
// ADMIN / INSTRUCTOR — SESSIONS
// ══════════════════════════════════════════════════════════════════════════════

app.get('/admin/sessions', flexAuth, (req, res) => {
  const { batch_id } = req.query;
  const subs = getSubmissions(); const missed = getMissed();
  let sessions = getSessions().sort((a,b) => a.day_number - b.day_number || a.exercise_number - b.exercise_number);

  if (req.instructor && !req.isAdmin) {
    const myBatchIds = new Set(getBatches().filter(b => b.instructor_id === req.instructor.id).map(b => b.id));
    sessions = sessions.filter(s => myBatchIds.has(s.batch_id));
  }
  if (batch_id) sessions = sessions.filter(s => s.batch_id === batch_id);

  res.json(sessions.map(s => ({ ...s,
    valid_submissions: subs.filter(sub => sub.session_id === s.id && sub.is_valid).length,
    total_submissions: subs.filter(sub => sub.session_id === s.id).length,
    missed_count:      missed.filter(m => m.session_id === s.id).length })));
});

app.post('/admin/sessions', flexAuth, (req, res) => {
  const { batch_id, dayNumber, exerciseNumber, title, description, durationMinutes } = req.body;
  if (req.instructor && !req.isAdmin) {
    const batch = getBatches().find(b => b.id === batch_id);
    if (!batch || batch.instructor_id !== req.instructor.id) return res.status(403).json({ error:'Not your batch.' });
  }
  const sessions = getSessions();
  const session  = { id: uuidv4(), batch_id, day_number: dayNumber, exercise_number: exerciseNumber,
    title: title || `Day ${dayNumber} – Exercise ${exerciseNumber}`, description: description || '',
    opens_at: null, closes_at: null, duration_minutes: durationMinutes || 60, is_open: false,
    created_at: new Date().toISOString() };
  sessions.push(session);
  save('sessions.json', sessions);
  res.json({ success:true, sessionId: session.id });
});

app.post('/admin/sessions/:id/open', flexAuth, (req, res) => {
  const sessions = getSessions();
  const idx = sessions.findIndex(s => s.id === req.params.id);
  if (idx === -1) return res.status(404).json({ error:'Session not found' });
  if (req.instructor && !req.isAdmin) {
    const batch = getBatches().find(b => b.id === sessions[idx].batch_id);
    if (!batch || batch.instructor_id !== req.instructor.id) return res.status(403).json({ error:'Not your batch.' });
  }
  const opensAt  = new Date().toISOString();
  const closesAt = new Date(Date.now() + sessions[idx].duration_minutes * 60000).toISOString();
  sessions[idx]  = { ...sessions[idx], is_open: true, opens_at: opensAt, closes_at: closesAt };
  save('sessions.json', sessions);
  res.json({ success:true, opensAt, closesAt, message:`Session opened. Closes at ${new Date(closesAt).toLocaleTimeString()}` });
});

app.post('/admin/sessions/:id/close', flexAuth, (req, res) => {
  const sessions = getSessions();
  const idx = sessions.findIndex(s => s.id === req.params.id);
  if (idx === -1) return res.status(404).json({ error:'Session not found' });
  if (req.instructor && !req.isAdmin) {
    const batch = getBatches().find(b => b.id === sessions[idx].batch_id);
    if (!batch || batch.instructor_id !== req.instructor.id) return res.status(403).json({ error:'Not your batch.' });
  }
  sessions[idx].is_open = false;
  save('sessions.json', sessions);

  const batchStudents = getStudents().filter(s => s.batch_id === sessions[idx].batch_id);
  const submitted     = getSubmissions().filter(s => s.session_id === req.params.id).map(s => s.student_id);
  const missed        = getMissed();
  let missedCount     = 0;
  for (const s of batchStudents) {
    if (!submitted.includes(s.id) && !missed.find(m => m.student_id === s.id && m.session_id === req.params.id)) {
      missed.push({ id: uuidv4(), student_id: s.id, session_id: req.params.id, marked_at: new Date().toISOString() });
      missedCount++;
    }
  }
  save('missed.json', missed);
  res.json({ success:true, missedCount, message:`Session closed. ${missedCount} students marked absent.` });
});

app.patch('/admin/submissions/:id', flexAuth, (req, res) => {
  const { isValid, notes } = req.body;
  const subs = getSubmissions();
  const idx  = subs.findIndex(s => s.id === req.params.id);
  if (idx === -1) return res.status(404).json({ error:'Not found' });
  subs[idx] = { ...subs[idx], is_valid: isValid, score_impact: isValid ? SCORE.VALID : SCORE.INVALID, validator_notes: notes || '' };
  save('submissions.json', subs);
  res.json({ success:true });
});

// ══════════════════════════════════════════════════════════════════════════════
// INSTRUCTOR PORTAL
// ══════════════════════════════════════════════════════════════════════════════

app.get('/instructor/me', instructorAuth, (req, res) => {
  const tracks  = getTracks();
  const students = getStudents();
  const sessions = getSessions();
  const batches  = getBatches().filter(b => b.instructor_id === req.instructor.id);
  res.json({
    instructor: { id: req.instructor.id, name: req.instructor.name, email: req.instructor.email },
    batches: batches.map(b => {
      const track = tracks.find(t => t.id === b.track_id) || {};
      const sum   = getBatchSummary(b.id);
      return { ...b, track_name: track.name, student_count: sum.total,
        session_count: sessions.filter(s => s.batch_id === b.id).length,
        open_sessions: sessions.filter(s => s.batch_id === b.id && s.is_open).length,
        passing: sum.passing, failing: sum.failing, pass_rate: sum.passRate };
    })
  });
});

// ══════════════════════════════════════════════════════════════════════════════
// ADMIN — SUMMARY + EXPORT
// ══════════════════════════════════════════════════════════════════════════════

app.get('/admin/summary', adminAuth, (req, res) => {
  const students    = getStudents();
  const sessions    = getSessions();
  const submissions = getSubmissions();
  const batches     = getBatches();
  const tracks      = getTracks();
  const instructors = getInstructors();

  const openSessions = sessions.filter(s => s.is_open).map(s => {
    const b = batches.find(b => b.id === s.batch_id) || {};
    const t = tracks.find(t => t.id === b.track_id) || {};
    const i = instructors.find(i => i.id === b.instructor_id) || {};
    return { ...s, batch_name: b.name, track_name: t.name, instructor_name: i.name,
      seconds_remaining: s.closes_at ? Math.max(0, Math.floor((new Date(s.closes_at) - Date.now()) / 1000)) : 0 };
  });

  const trackStats = tracks.map(t => {
    const tBatches  = batches.filter(b => b.track_id === t.id);
    const tStudents = students.filter(s => tBatches.some(b => b.id === s.batch_id));
    const scores    = tStudents.map(s => getStudentScore(s.id));
    return { ...t, batch_count: tBatches.length, student_count: tStudents.length,
      pass_count: scores.filter(s => s.passing).length,
      pass_rate: tStudents.length > 0 ? (scores.filter(s => s.passing).length / tStudents.length * 100).toFixed(1) : '0.0' };
  });

  const instructorStats = instructors.map(i => {
    const iBatches  = batches.filter(b => b.instructor_id === i.id);
    const iStudents = students.filter(s => iBatches.some(b => b.id === s.batch_id));
    const scores    = iStudents.map(s => getStudentScore(s.id));
    return { id: i.id, name: i.name, email: i.email, batch_count: iBatches.length, student_count: iStudents.length,
      pass_rate: iStudents.length > 0 ? (scores.filter(s => s.passing).length / iStudents.length * 100).toFixed(1) : '0.0',
      batches: iBatches.map(b => { const t = tracks.find(t => t.id === b.track_id) || {}; return { ...b, track_name: t.name, ...getBatchSummary(b.id) }; }) };
  });

  const batchStats = batches.map(b => {
    const t = tracks.find(t => t.id === b.track_id) || {};
    const i = instructors.find(i => i.id === b.instructor_id) || {};
    const sum = getBatchSummary(b.id);
    return { ...b, track_name: t.name, instructor_name: i.name, ...sum,
      session_count: sessions.filter(s => s.batch_id === b.id).length,
      open_sessions: sessions.filter(s => s.batch_id === b.id && s.is_open).length };
  });

  res.json({
    counts: { instructors: instructors.length, tracks: tracks.length, batches: batches.length,
      students: students.length, sessions: sessions.length,
      submissions: submissions.length, valid: submissions.filter(s => s.is_valid && !s.is_late).length,
      open_sessions: openSessions.length },
    openSessions, trackStats, instructorStats, batchStats
  });
});

app.get('/admin/export', adminAuth, async (req, res) => {
  const { batch_id } = req.query;
  const ExcelJS = require('exceljs');
  const wb = new ExcelJS.Workbook();
  const allStudents = getStudents(); const allSessions = getSessions();
  const allSubs = getSubmissions();  const allMissed = getMissed();
  const batches = getBatches();      const tracks = getTracks(); const instructors = getInstructors();

  const H = { font:{bold:true,color:{argb:'FFFFFFFF'}}, fill:{type:'pattern',pattern:'solid',fgColor:{argb:'FF1E3A5F'}}, alignment:{horizontal:'center'} };
  function applyH(ws) { const r = ws.getRow(1); r.font=H.font; r.fill=H.fill; r.alignment=H.alignment; }
  function alt(row) { row.fill={type:'pattern',pattern:'solid',fgColor:{argb:row.number%2===0?'FFF0F4F8':'FFFFFFFF'}}; }

  // Sheet 1: Program Overview
  const ov = wb.addWorksheet('📋 Program Overview');
  ov.columns = [
    {header:'Track',key:'track',width:26},{header:'Batch',key:'batch',width:22},
    {header:'Instructor',key:'instr',width:20},{header:'Status',key:'status',width:12},
    {header:'Students',key:'students',width:10},{header:'Sessions',key:'sessions',width:10},
    {header:'Passing',key:'passing',width:10},{header:'Pass Rate',key:'pass_rate',width:12}];
  applyH(ov);
  for (const b of (batch_id ? batches.filter(b=>b.id===batch_id) : batches)) {
    const t = tracks.find(t=>t.id===b.track_id)||{}; const i = instructors.find(i=>i.id===b.instructor_id)||{};
    const s = getBatchSummary(b.id);
    const row = ov.addRow({track:t.name,batch:b.name,instr:i.name,status:b.status,students:s.total,
      sessions:allSessions.filter(se=>se.batch_id===b.id).length,passing:s.passing,pass_rate:parseFloat(s.passRate)});
    row.getCell('pass_rate').numFmt = '0.0"%"'; alt(row);
  }

  // Per-batch scoreboard sheets
  for (const b of (batch_id ? batches.filter(b=>b.id===batch_id) : batches)) {
    const t = tracks.find(t=>t.id===b.track_id)||{}; const ins = instructors.find(i=>i.id===b.instructor_id)||{};
    const ws = wb.addWorksheet(b.name.slice(0,31));
    ws.addRow([`Track: ${t.name}  |  Instructor: ${ins.name}  |  Status: ${b.status}`]);
    ws.getRow(1).font = {bold:true,color:{argb:'FF1E3A5F'}};
    ws.addRow([]);
    ws.addRow(['Student ID','Name','Valid ✅','Invalid ⚠️','Missed ❌','Score','% Valid','Status']);
    ws.getRow(3).font = H.font; ws.getRow(3).fill = H.fill; ws.getRow(3).alignment = H.alignment;
    ws.getColumn(1).width=14; ws.getColumn(2).width=24; for(let i=3;i<=8;i++) ws.getColumn(i).width=12;
    for (const s of allStudents.filter(s=>s.batch_id===b.id).sort((a,b)=>a.name.localeCompare(b.name))) {
      const sc = getStudentScore(s.id);
      const row = ws.addRow([s.id,s.name,sc.validCount,sc.invalidCount,sc.missedCount,sc.score,parseFloat(sc.percentage),sc.passing?'PASS ✅':'FAIL ❌']);
      row.getCell(7).numFmt='0.0"%"'; row.alignment={horizontal:'center'}; row.getCell(2).alignment={horizontal:'left'};
      row.getCell(8).font={bold:true,color:{argb:sc.passing?'FF006400':'FFCC0000'}}; alt(row);
    }
  }

  // Full Attendance Grid
  const grid = wb.addWorksheet('📅 Attendance Grid');
  const wStudents = batch_id ? allStudents.filter(s=>s.batch_id===batch_id) : allStudents;
  const wSessions = (batch_id ? allSessions.filter(s=>s.batch_id===batch_id) : allSessions)
    .sort((a,b)=>a.day_number-b.day_number||a.exercise_number-b.exercise_number);
  const cols = ['Name','Student ID','Batch','Track'];
  for (const s of wSessions) { const b=batches.find(b=>b.id===s.batch_id)||{}; cols.push(batch_id?`D${s.day_number}-E${s.exercise_number}`:`${(b.name||'').slice(0,6)} D${s.day_number}-E${s.exercise_number}`); }
  cols.push('Total ✅','% Valid','Status');
  const gh = grid.addRow(cols); gh.font=H.font; gh.fill=H.fill; gh.alignment=H.alignment;
  grid.getColumn(1).width=22; grid.getColumn(2).width=14; grid.getColumn(3).width=16; grid.getColumn(4).width=16;
  for (let i=5;i<=cols.length;i++) grid.getColumn(i).width=8;
  for (const st of wStudents.sort((a,b)=>a.name.localeCompare(b.name))) {
    const b=batches.find(b=>b.id===st.batch_id)||{}; const t=tracks.find(t=>t.id===b.track_id)||{};
    const rd=[st.name,st.id,b.name||'',t.name||'']; let vt=0;
    for (const se of wSessions) {
      if (se.batch_id!==st.batch_id) { rd.push('—'); continue; }
      const sub=allSubs.find(s=>s.student_id===st.id&&s.session_id===se.id);
      const mis=allMissed.find(m=>m.student_id===st.id&&m.session_id===se.id);
      if (sub) { if(sub.is_valid&&!sub.is_late){rd.push('✅');vt++;}else rd.push('⚠️'); }
      else if(mis) rd.push('❌'); else rd.push('—');
    }
    const sc=getStudentScore(st.id); rd.push(vt,parseFloat(sc.percentage),sc.passing?'PASS':'FAIL');
    const row=grid.addRow(rd); alt(row);
    row.getCell(cols.length).font={bold:true,color:{argb:sc.passing?'FF006400':'FFCC0000'}};
  }

  // Submission Log
  const log = wb.addWorksheet('📋 Submission Log');
  log.columns = [{header:'Student Name',key:'name',width:20},{header:'ID',key:'sid',width:12},
    {header:'Batch',key:'batch',width:16},{header:'Track',key:'track',width:18},
    {header:'Day',key:'day',width:6},{header:'Ex',key:'ex',width:6},
    {header:'Type',key:'type',width:10},{header:'Submitted At',key:'at',width:20},
    {header:'Valid?',key:'valid',width:8},{header:'Impact',key:'impact',width:8},{header:'Notes',key:'notes',width:36}];
  applyH(log);
  const logSubs = batch_id ? allSubs.filter(s=>{const st=allStudents.find(s2=>s2.id===s.student_id);return st?.batch_id===batch_id;}) : allSubs;
  for (const sub of logSubs) {
    const st=allStudents.find(s=>s.id===sub.student_id)||{}; const se=allSessions.find(s=>s.id===sub.session_id)||{};
    const b=batches.find(b=>b.id===st.batch_id)||{}; const t=tracks.find(t=>t.id===b.track_id)||{};
    const row=log.addRow({name:st.name,sid:sub.student_id,batch:b.name,track:t.name,day:se.day_number,ex:se.exercise_number,type:sub.submission_type,at:sub.submitted_at,valid:sub.is_valid?'Yes':'No',impact:sub.score_impact>0?'+1':sub.score_impact===-1?'-1':'-2',notes:sub.validator_notes});
    alt(row);
  }

  const fname = batch_id
    ? `Tracker_${(batches.find(b=>b.id===batch_id)?.name||'batch').replace(/\s+/g,'_')}_${new Date().toISOString().slice(0,10)}.xlsx`
    : `AI_Training_Full_Report_${new Date().toISOString().slice(0,10)}.xlsx`;
  res.setHeader('Content-Type','application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition',`attachment; filename="${fname}"`);
  await wb.xlsx.write(res);
});

// ── Pages ──────────────────────────────────────────────────────────────────────
app.get('/',           (req,res) => res.sendFile(path.join(__dirname,'public','index.html')));
app.get('/admin',      (req,res) => res.sendFile(path.join(__dirname,'public','admin.html')));
app.get('/instructor', (req,res) => res.sendFile(path.join(__dirname,'public','instructor.html')));

app.listen(PORT, () => {
  console.log(`\n🎓 AI Training Submission Tracker (Multi-Batch)`);
  console.log(`   Student Portal:    http://localhost:${PORT}`);
  console.log(`   Admin Panel:       http://localhost:${PORT}/admin`);
  console.log(`   Instructor Portal: http://localhost:${PORT}/instructor`);
  console.log(`   Admin Key:         ${ADMIN_KEY}`);
  console.log(`   Data:              ${path.resolve(DATA_DIR)}`);
  console.log(`   Uploads:           ${path.resolve(UPLOADS_DIR)}\n`);
});
