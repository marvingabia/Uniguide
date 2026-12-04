import express from 'express';
import multer from 'multer';
import passport from '../config/passport.js';import * as auth     from '../controllers/authController.js';
import * as student  from '../controllers/studentController.js';
import * as cashier  from '../controllers/cashierController.js';
import * as guidance from '../controllers/guidanceController.js';
import { requireRole } from '../middleware/auth.js';
import { savePushSubscription, deletePushSubscription } from '../utils/pushNotifications.js';
import { FirestoreAdapter } from '../models/firestore-adapter.js';

const router = express.Router();

// ── Multer storage ──────────────────────────────────────────────
// Avatar uses memory storage (buffer → base64 → stored in Firestore)
// Works on Vercel serverless where disk is read-only
const memoryStorage = multer.memoryStorage();
const uploadAvatar  = multer({ storage: memoryStorage, limits: { fileSize: 3 * 1024 * 1024 } });

// Payments & receipts also use memory storage on Vercel
const uploadPayment = multer({ storage: memoryStorage, limits: { fileSize: 5 * 1024 * 1024 } });
const uploadReceipt = multer({ storage: memoryStorage, limits: { fileSize: 5 * 1024 * 1024 } });

// ── Public ──────────────────────────────────────────────────────
router.get('/', (req, res) => {
  if (req.session.user) {
    const { role } = req.session.user;
    if (role === 'student')  return res.redirect('/student/dashboard');
    if (role === 'cashier')  return res.redirect('/cashier/dashboard');
    if (role === 'guidance') return res.redirect('/guidance/dashboard');
  }
  res.redirect('/login');
});
router.get('/login',     auth.showLogin);
router.post('/login',    auth.login);
router.get('/register',  auth.showRegister);
router.post('/register', auth.register);
router.post('/logout',   auth.logout);

// ── Health Check ────────────────────────────────────────────────
router.get('/health', (req, res) => res.json({ status: 'ok', timestamp: new Date() }));

// ── Fallback for old disk-based upload paths (Vercel has no /uploads/ disk) ──
// Returns a transparent 1x1 PNG so broken <img> tags don't cause 500 errors
const TRANSPARENT_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64'
);
router.get('/uploads/avatars/:file',  (req, res) => res.set('Content-Type','image/png').send(TRANSPARENT_PNG));
router.get('/uploads/payments/:file', (req, res) => res.set('Content-Type','image/png').send(TRANSPARENT_PNG));
router.get('/uploads/receipts/:file', (req, res) => res.set('Content-Type','image/png').send(TRANSPARENT_PNG));

// ── Google OAuth ─────────────────────────────────────────────────
console.log('🔐 Registering Google OAuth routes...');

router.get('/auth/google',
  passport.authenticate('google', { scope: ['profile', 'email'], prompt: 'select_account' })
);

console.log('✅ Registered /auth/google');

// Debug endpoint to see what Vercel URL we're on
router.get('/auth/debug/vercel-url', (req, res) => {
  res.json({
    vercelUrl: process.env.VERCEL_URL || 'NOT SET',
    nodeEnv: process.env.NODE_ENV,
    requestUrl: req.originalUrl,
    requestHost: req.get('host'),
    protocol: req.protocol,
    expectedCallbackUrl: `https://${process.env.VERCEL_URL || 'unknown'}/auth/google/callback`
  });
});

router.get('/auth/google/callback',
  passport.authenticate('google', { failureRedirect: '/login', failureFlash: true, session: false }),
  auth.googleCallback
);

console.log('✅ Registered /auth/google/callback');

// ── Student ──────────────────────────────────────────────────────
router.get('/student/home',                     requireRole('student'), student.dashboard);
router.get('/student/dashboard',                requireRole('student'), student.dashboard);
router.get('/student/history',                  requireRole('student'), student.applicationHistory);
router.get('/student/apply',                    requireRole('student'), student.showApplyForm);
router.post('/student/apply',                   requireRole('student'), student.submitApplication);
router.get('/student/application/:id',          requireRole('student'), student.viewApplication);
router.post('/student/application/:id/delete',  requireRole('student'), student.deleteApplication);
router.get('/student/application/:id/payment',  requireRole('student'), student.showPaymentForm);
router.post('/student/application/:id/payment', requireRole('student'), uploadPayment.single('screenshot'), student.submitPayment);
router.get('/student/notifications',            requireRole('student'), student.viewNotifications);
router.get('/student/announcements',            requireRole('student'), student.viewAnnouncements);
router.get('/student/appointments',             requireRole('student'), student.showAppointmentForm);
router.post('/student/appointments',            requireRole('student'), student.bookAppointment);
router.post('/student/appointments/:id/cancel', requireRole('student'), student.cancelAppointment);
router.get('/student/profile',                  requireRole('student'), student.showProfile);
router.post('/student/profile',                 requireRole('student'), uploadAvatar.single('profileImage'), student.updateProfile);

// ── Cashier ──────────────────────────────────────────────────────
router.get('/cashier/home',                                 requireRole('cashier'), cashier.dashboard);
router.get('/cashier/dashboard',                            requireRole('cashier'), cashier.dashboard);
router.get('/cashier/application/:id',                      requireRole('cashier'), cashier.viewApplication);
router.post('/cashier/application/:id/verify-and-issue',    requireRole('cashier'), uploadReceipt.single('receiptFile'), cashier.verifyAndIssueReceipt);
router.post('/cashier/application/:id/issue-receipt',       requireRole('cashier'), uploadReceipt.single('receiptFile'), cashier.issueReceipt);
router.post('/cashier/application/:id/reissue-receipt',     requireRole('cashier'), uploadReceipt.single('receiptFile'), cashier.reissueReceipt);
router.post('/cashier/application/:id/reject',              requireRole('cashier'), cashier.rejectApplication);
router.get('/cashier/history',                              requireRole('cashier'), cashier.paymentHistory);
router.get('/cashier/daily-collections',                    requireRole('cashier'), cashier.dailyCollections);
router.get('/cashier/notifications',                        requireRole('cashier'), cashier.viewNotifications);
router.post('/cashier/notifications/mark-read',             requireRole('cashier'), cashier.markNotificationsRead);

// ── Guidance ─────────────────────────────────────────────────────
router.get('/guidance/home',                                requireRole('guidance'), guidance.dashboard);
router.get('/guidance/dashboard',                           requireRole('guidance'), guidance.dashboard);
router.get('/guidance/applications',                        requireRole('guidance'), guidance.allApplications);
router.get('/guidance/home',                                requireRole('guidance','cashier'), guidance.dashboard);
router.get('/guidance/dashboard',                           requireRole('guidance','cashier'), guidance.dashboard);
router.get('/guidance/applications',                        requireRole('guidance','cashier'), guidance.allApplications);
router.get('/guidance/application/:id',                     requireRole('guidance','cashier'), guidance.viewApplication);
router.post('/guidance/application/:id/approve',            requireRole('guidance','cashier'), guidance.approveApplication);
router.post('/guidance/application/:id/release',            requireRole('guidance','cashier'), guidance.releaseCertificate);
router.post('/guidance/application/:id/reject',             requireRole('guidance','cashier'), guidance.rejectApplication);
router.post('/guidance/application/:id/claim',              requireRole('guidance','cashier'), guidance.markClaimed);
router.get('/guidance/announcements/new',                   requireRole('guidance','cashier'), guidance.showAnnouncementForm);
router.post('/guidance/announcements',                      requireRole('guidance','cashier'), guidance.createAnnouncement);
router.get('/guidance/announcements/:id/edit',              requireRole('guidance','cashier'), guidance.editAnnouncement);
router.post('/guidance/announcements/:id/edit',             requireRole('guidance','cashier'), guidance.updateAnnouncement);
router.post('/guidance/announcements/:id/delete',           requireRole('guidance','cashier'), guidance.deleteAnnouncement);
router.get('/guidance/users',                               requireRole('guidance','cashier'), guidance.manageUsers);
router.post('/guidance/users',                              requireRole('guidance','cashier'), guidance.createStaffAccount);
// Appointments — guidance counselor only
router.get('/guidance/appointments',                        requireRole('guidance'), guidance.manageAppointments);
router.post('/guidance/appointments/:id/update',            requireRole('guidance'), guidance.updateAppointment);
router.post('/guidance/appointments/:id/reschedule',        requireRole('guidance'), guidance.rescheduleAppointment);
router.get('/guidance/time-slots',                          requireRole('guidance'), guidance.manageTimeSlots);
router.post('/guidance/time-slots',                         requireRole('guidance'), guidance.createTimeSlots);
router.post('/guidance/time-slots/:id/delete',              requireRole('guidance'), guidance.deleteTimeSlot);
router.post('/guidance/time-slots/:id/toggle',              requireRole('guidance'), guidance.toggleTimeSlot);
router.get('/guidance/reports',                             requireRole('guidance','cashier'), guidance.reports);
router.get('/guidance/analytics',                           requireRole('guidance','cashier'), guidance.analytics);
router.get('/guidance/notifications',                       requireRole('guidance','cashier'), guidance.viewNotifications);
router.post('/guidance/notifications/mark-read',            requireRole('guidance','cashier'), guidance.markNotificationsRead);
router.get('/guidance/profiling',                           requireRole('guidance','cashier'), guidance.studentProfiling);
router.get('/guidance/profiling/student/:id',               requireRole('guidance','cashier'), guidance.viewStudentProfile);
router.post('/guidance/profiling/student/:id',              requireRole('guidance','cashier'), guidance.updateStudentProfile);
router.post('/guidance/profiling/student/:id/session',      requireRole('guidance','cashier'), guidance.addCounselingSession);
router.get('/guidance/all-users',                           requireRole('guidance','cashier'), guidance.allUsers);
router.post('/guidance/users/delete-bulk',                  requireRole('guidance','cashier'), guidance.deleteUsers);

// ── Push Notifications ──────────────────────────────────────────
// Save browser push subscription
router.post('/push/subscribe', async (req, res) => {
  if (!req.session.user) return res.status(401).json({ error: 'Unauthorized' });
  try {
    const { subscription } = req.body;
    if (!subscription) return res.status(400).json({ error: 'No subscription' });
    await savePushSubscription(req.session.user.id, subscription);
    res.json({ ok: true });
  } catch (err) {
    console.error('Push subscribe error:', err.message);
    res.status(500).json({ error: 'Failed to save subscription' });
  }
});

// Remove browser push subscription
router.post('/push/unsubscribe', async (req, res) => {
  if (!req.session.user) return res.status(401).json({ error: 'Unauthorized' });
  try {
    await deletePushSubscription(req.session.user.id);
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: 'Failed to remove subscription' });
  }
});

// API: unread notification count (used by polling)
router.get('/api/notifications/unread-count', async (req, res) => {
  if (!req.session.user) return res.status(401).json({ count: 0 });
  try {
    const notifications = await FirestoreAdapter.getUserNotifications(req.session.user.id);
    const count = notifications.filter(n => !n.isRead).length;
    res.json({ count });
  } catch (err) {
    res.json({ count: 0 });
  }
});

export default router;
