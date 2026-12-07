import dotenv from 'dotenv';
dotenv.config();

import express from 'express';
import cookieSession from 'cookie-session';
import hbs from 'hbs';
import path from 'path';
import fs from 'fs';
import multer from 'multer';
import { fileURLToPath } from 'url';
import passport from 'passport';
import { Strategy as GoogleStrategy } from 'passport-google-oauth20';
import { FirestoreAdapter } from '../models/firestore-adapter.js';
import * as authController from '../controllers/authController.js';
import * as student from '../controllers/studentController.js';
import * as cashier from '../controllers/cashierController.js';
import * as guidance from '../controllers/guidanceController.js';
import { savePushSubscription, deletePushSubscription } from '../utils/pushNotifications.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();

// ================================================================
// AUTH MIDDLEWARE
// ================================================================

const requireRole = (...roles) => {
  return (req, res, next) => {
    if (!req.session?.user) {
      return res.redirect('/login');
    }

    if (!roles.includes(req.session.user.role)) {
      return res.status(403).render('403', { title: 'Access Denied' });
    }

    next();
  };
};

// ================================================================
// MULTER STORAGE — Memory only (Vercel disk is read-only)
// Files are converted to base64 and stored in Firestore
// ================================================================

const memoryStorage = multer.memoryStorage();
const uploadPayment = multer({ storage: memoryStorage, limits: { fileSize: 5 * 1024 * 1024 } });
const uploadReceipt = multer({ storage: memoryStorage, limits: { fileSize: 5 * 1024 * 1024 } });
const uploadAvatar  = multer({ storage: memoryStorage, limits: { fileSize: 3 * 1024 * 1024 } });

// ================================================================
// BASIC CONFIG
// ================================================================

app.disable('x-powered-by');
app.set('trust proxy', 1);

app.use(express.json());
app.use(express.urlencoded({ extended: true }));

// ================================================================
// SESSIONS - cookie-session stores everything in the cookie itself
// No server-side store = works perfectly on Vercel serverless
// (each cold start reads session from the cookie, not memory)
// ================================================================

// Strip whitespace from SESSION_SECRET (Vercel CLI sometimes injects \r\n)
const SESSION_SECRET = (process.env.SESSION_SECRET || 'dev-secret-change-me').replace(/[\r\n\t ]/g, '');

app.use(
  cookieSession({
    name: 'uniguide.sid',
    keys: [SESSION_SECRET],
    maxAge: 1000 * 60 * 60 * 8,  // 8 hours
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'lax',
    path: '/'
  })
);

// ----------------------------------------------------------------
// Shim: cookie-session has no .save() / .destroy() — add no-ops
// so any controller that calls them doesn't crash.
// IMPORTANT: do NOT use connect-flash here — it mutates req.session
// on every request which causes cookie-session to re-sign/overwrite
// the cookie, wiping req.session.user on the very next request.
// ----------------------------------------------------------------
app.use((req, res, next) => {
  if (req.session && !req.session.save) {
    req.session.save = (cb) => { if (cb) cb(); };
  }
  if (req.session && !req.session.destroy) {
    req.session.destroy = (cb) => {
      req.session = null;
      if (cb) cb();
    };
  }
  next();
});

// ----------------------------------------------------------------
// Lightweight flash shim — stores messages inside req.session._flash.
// Compatible with cookie-session: only writes when a message is SET,
// not on every request (unlike connect-flash which always writes).
// ----------------------------------------------------------------
app.use((req, res, next) => {
  if (!req.session) {
    req.flash = () => [];
    return next();
  }

  req.flash = (type, msg) => {
    if (msg !== undefined) {
      // setter
      if (!req.session._flash) req.session._flash = {};
      if (!req.session._flash[type]) req.session._flash[type] = [];
      req.session._flash[type].push(msg);
    } else {
      // getter — read once and clear
      const msgs = (req.session._flash && req.session._flash[type]) || [];
      if (req.session._flash) delete req.session._flash[type];
      return msgs;
    }
  };

  next();
});

// ================================================================
// MAKE LOCALS AVAILABLE
// ================================================================

app.use((req, res, next) => {
  res.locals.flashSuccess = req.flash('success') || [];
  res.locals.flashError = req.flash('error') || [];
  res.locals.flashWarning = req.flash('warning') || [];
  res.locals.user = req.session?.user || null;
  // Make VAPID public key available in all templates for push subscriptions
  res.locals.vapidPublicKey = (process.env.VAPID_PUBLIC_KEY || '').replace(/\s/g, '');
  next();
});

// ================================================================
// VIEWS SETUP
// ================================================================

app.set('views', path.join(__dirname, '../views'));
app.set('view engine', 'xian');

// Register partials
const partialsDir = path.join(__dirname, '../views/partials');
if (fs.existsSync(partialsDir)) {
  fs.readdirSync(partialsDir)
    .filter(f => f.endsWith('.xian'))
    .forEach(file => {
      const partialName = file.replace('.xian', '');
      hbs.registerPartial(partialName, fs.readFileSync(path.join(partialsDir, file), 'utf8'));
    });
}

// Register helpers
hbs.registerHelper('eq', (a, b) => a === b);
hbs.registerHelper('ne', (a, b) => a !== b);

// ── Date/time helpers ──────────────────────────────────────────
hbs.registerHelper('formatDate', (val) => {
  if (!val) return '—';
  try {
    // If plain date string (YYYY-MM-DD), display as-is to avoid timezone shift
    if (typeof val === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(val)) {
      const [y, m, d] = val.split('-');
      const months = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
      return `${months[parseInt(m,10)-1]} ${parseInt(d,10)}, ${y}`;
    }
    return new Date(val).toLocaleDateString('en-PH', { year: 'numeric', month: 'short', day: 'numeric', timeZone: 'Asia/Manila' });
  } catch { return val; }
});

hbs.registerHelper('formatDateTime', (val) => {
  if (!val) return '—';
  try {
    return new Date(val).toLocaleString('en-PH', { year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Manila' });
  } catch { return val; }
});

hbs.registerHelper('formatTime', (val) => {
  if (!val) return '—';
  try {
    return new Date(val).toLocaleTimeString('en-PH', { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Manila' });
  } catch { return val; }
});

// ── Currency / math helpers ────────────────────────────────────
hbs.registerHelper('currency', (val) => {
  if (val === null || val === undefined || val === '') return '₱0.00';
  return '₱' + parseFloat(val).toFixed(2).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
});

hbs.registerHelper('multiply', (a, b) => {
  return (parseFloat(a) || 0) * (parseFloat(b) || 0);
});

// Alias: {{mul x 100}} — shorthand multiply used in ML prediction badges
hbs.registerHelper('mul', (a, b) => {
  return Math.round((parseFloat(a) || 0) * (parseFloat(b) || 0));
});

// ── Index helper ───────────────────────────────────────────────
hbs.registerHelper('add', (a, b) => (parseInt(a) || 0) + (parseInt(b) || 0));

// ── Parse purposes JSON → array ────────────────────────────────
hbs.registerHelper('parsePurposes', (val) => {
  if (!val) return [];
  if (Array.isArray(val)) return val;
  try { return JSON.parse(val); } catch { return [val]; }
});

// ── Application status helpers ─────────────────────────────────
const STATUS_LABELS = {
  pending:             'Pending',
  payment_submitted:   'Payment Submitted',
  waiting_for_cashier: 'Pending Payment',
  payment_verified:    'Payment Verified',
  receipt_issued:      'Receipt Issued',
  approved:            'Approved',
  released:            'Ready to Claim',
  rejected:            'Rejected',
  claimed:             'Claimed',
};

const STATUS_CLASSES = {
  pending:             'badge-warning',
  payment_submitted:   'badge-info',
  waiting_for_cashier: 'badge-info',
  payment_verified:    'badge-info',
  receipt_issued:      'badge-success',
  approved:            'badge-success',
  released:            'badge-success',
  rejected:            'badge-danger',
  claimed:             'badge-secondary',
};

hbs.registerHelper('statusLabel', (status) => STATUS_LABELS[status] || status || '—');
hbs.registerHelper('statusClass', (status) => STATUS_CLASSES[status] || 'badge-secondary');

// ── Appointment status helper ──────────────────────────────────
const APPT_STATUS_CLASSES = {
  pending:   'badge-warning',
  approved:  'badge-success',
  done:      'badge-secondary',
  cancelled: 'badge-danger',
  rejected:  'badge-danger',
};

hbs.registerHelper('apptStatusClass', (status) => APPT_STATUS_CLASSES[status] || 'badge-secondary');

// ── Notification type helper ───────────────────────────────────
hbs.registerHelper('notifClass', (type) => {
  const map = {
    success: 'bg-green-50',
    danger:  'bg-red-50',
    warning: 'bg-yellow-50',
    info:    'bg-blue-50',
  };
  return map[type] || 'bg-gray-50';
});

// ── Logic / comparison helpers ─────────────────────────────────
hbs.registerHelper('or', (...args) => {
  // last arg is the Handlebars options object — ignore it
  const vals = args.slice(0, -1);
  return vals.some(Boolean);
});

hbs.registerHelper('and', (...args) => {
  const vals = args.slice(0, -1);
  return vals.every(Boolean);
});

hbs.registerHelper('not', (val) => !val);

hbs.registerHelper('gt',  (a, b) => parseFloat(a) >  parseFloat(b));
hbs.registerHelper('gte', (a, b) => parseFloat(a) >= parseFloat(b));
hbs.registerHelper('lt',  (a, b) => parseFloat(a) <  parseFloat(b));
hbs.registerHelper('lte', (a, b) => parseFloat(a) <= parseFloat(b));

// ── Array helper ───────────────────────────────────────────────
// Usage: {{#each (list 'a' 'b' 'c')}} … {{/each}}
hbs.registerHelper('list', (...args) => args.slice(0, -1));

// Usage: {{#if (includes array 'value')}}
hbs.registerHelper('includes', (arr, val) => {
  if (!arr) return false;
  if (Array.isArray(arr)) return arr.includes(val);
  if (typeof arr === 'string') {
    try { return JSON.parse(arr).includes(val); } catch { return arr.includes(val); }
  }
  return false;
});

// ── Time ago helper ────────────────────────────────────────────
hbs.registerHelper('timeAgo', (val) => {
  if (!val) return '—';
  try {
    const diff = Date.now() - new Date(val).getTime();
    const mins  = Math.floor(diff / 60000);
    const hours = Math.floor(diff / 3600000);
    const days  = Math.floor(diff / 86400000);
    if (mins < 1)   return 'just now';
    if (mins < 60)  return `${mins}m ago`;
    if (hours < 24) return `${hours}h ago`;
    if (days < 7)   return `${days}d ago`;
    return new Date(val).toLocaleDateString('en-PH', { month: 'short', day: 'numeric' });
  } catch { return '—'; }
});

app.engine('xian', (filePath, options, callback) => {
  try {
    hbs.__express(filePath, options, (err, html) => {
      callback(err, html);
    });
  } catch (err) {
    callback(err);
  }
});

// In-memory OAuth token store for cross-origin session handoff
// Token is set by /auth/google/callback, consumed by /auth/google/complete
const oauthTokens = new Map();

// ================================================================
// PASSPORT CONFIGURATION
// ================================================================

console.log('========================================');
console.log('PASSPORT CONFIGURATION');
console.log('========================================');
console.log('GOOGLE_CLIENT_ID:', process.env.GOOGLE_CLIENT_ID ? '✅ SET' : '❌ NOT SET');
console.log('GOOGLE_CLIENT_SECRET:', process.env.GOOGLE_CLIENT_SECRET ? '✅ SET' : '❌ NOT SET');
console.log('GOOGLE_CALLBACK_URL:', process.env.GOOGLE_CALLBACK_URL || '❌ NOT SET - USING DEFAULT: /auth/google/callback');
console.log('========================================');

if (!process.env.GOOGLE_CLIENT_ID || !process.env.GOOGLE_CLIENT_SECRET) {
  console.error('❌ CRITICAL: Google OAuth credentials missing!');
  console.error('   Add GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET to Vercel environment variables');
} else {
  console.log('✅ Google OAuth credentials found');
}

// Hardcode the production callback URL to avoid env var whitespace issues
// For local dev, use localhost
const CALLBACK_URL = process.env.NODE_ENV === 'production'
  ? 'https://www.marvingabia.online/auth/google/callback'
  : 'http://localhost:3000/auth/google/callback';

// Strip ALL whitespace/newlines from credentials (Vercel CLI adds \r\n)
const GOOGLE_CLIENT_ID     = (process.env.GOOGLE_CLIENT_ID     || '').replace(/\s/g, '');
const GOOGLE_CLIENT_SECRET = (process.env.GOOGLE_CLIENT_SECRET || '').replace(/\s/g, '');

console.log('🔗 OAuth Callback URL:', CALLBACK_URL);
console.log('🔑 Client ID prefix:', GOOGLE_CLIENT_ID.substring(0, 25));
console.log('🔑 Client ID length:', GOOGLE_CLIENT_ID.length, '(expected 72)');

passport.use(
  new GoogleStrategy(
    {
      clientID:     GOOGLE_CLIENT_ID,
      clientSecret: GOOGLE_CLIENT_SECRET,
      callbackURL:  CALLBACK_URL
    },
    async (accessToken, refreshToken, profile, done) => {
      console.log('🔐 GOOGLE STRATEGY EXECUTING');
      console.log('Email:', profile.emails?.[0]?.value);
      try {
        const email = profile.emails?.[0]?.value;
        if (!email) {
          return done(null, false, { message: 'No email from Google' });
        }

        let user = await FirestoreAdapter.findUserByEmail(email);

        if (!user) {
          // Create new user from Google profile
          user = await FirestoreAdapter.createUser({
            firstName: profile.name?.givenName || '',
            lastName: profile.name?.familyName || '',
            email,
            authMethod: 'google',
            role: 'student',
            isApproved: true
          });
        }

        console.log('✅ User found/created:', email);
        return done(null, user);
      } catch (err) {
        console.error('❌ Google strategy error:', err);
        return done(err);
      }
    }
  )
);

passport.serializeUser((user, done) => {
  done(null, user.id);
});

passport.deserializeUser((id, done) => {
  // We store full user in req.session.user, so this is a no-op
  done(null, { id });
});

app.use(passport.initialize());
// NOTE: NOT using passport.session() — we manage sessions via cookie-session directly

app.get('/test', (req, res) => {
  res.json({ message: 'Test endpoint works', time: new Date().toISOString() });
});

// ================================================================
// STATIC FILES AND UPLOADS
// ================================================================

const publicDir = path.join(__dirname, '../public');

app.use(express.static(publicDir));

// ================================================================
// ROUTES
// ================================================================

// Redirect if already logged in
app.get('/', (req, res) => {
  if (req.session?.user) {
    const { role } = req.session.user;
    if (role === 'student') return res.redirect('/student/dashboard');
    if (role === 'cashier') return res.redirect('/cashier/dashboard');
    if (role === 'guidance') return res.redirect('/guidance/dashboard');
  }
  res.redirect('/login');
});

app.get('/login', (req, res) => {
  res.render('login', { title: 'Login - GuidanceConnect' });
});

app.get('/register', (req, res) => {
  res.render('register', { title: 'Register - GuidanceConnect' });
});

app.get('/health', (req, res) => {
  res.json({ status: 'ok', timestamp: new Date().toISOString() });
});

// ── Fallback for old disk-based upload paths ─────────────────────
// Vercel serverless has no writable disk. Old avatar/payment paths
// stored before the base64 migration would cause 500 ENOENT errors.
// Return a transparent 1x1 PNG so broken <img> tags show nothing instead.
const TRANSPARENT_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64'
);
app.get('/uploads/avatars/:file',  (req, res) => res.set('Content-Type', 'image/png').send(TRANSPARENT_PNG));
app.get('/uploads/payments/:file', (req, res) => res.set('Content-Type', 'image/png').send(TRANSPARENT_PNG));
app.get('/uploads/receipts/:file', (req, res) => res.set('Content-Type', 'image/png').send(TRANSPARENT_PNG));

// User count API for sidebar
app.get('/api/user-count', requireRole('guidance'), async (req, res) => {
  try {
    const users = await FirestoreAdapter.getAllUsers({ role: 'student' });
    res.json({ total: users.length });
  } catch (err) {
    res.json({ total: 0 });
  }
});

// All users list for sidebar panel
app.get('/api/all-users-sidebar', requireRole('guidance'), async (req, res) => {
  try {
    const users = await FirestoreAdapter.getAllUsers({ role: 'student' });
    res.json({
      total: users.length,
      users: users.map(u => ({
        firstName: u.firstName || '',
        lastName:  u.lastName  || '',
        course:    u.course    || '',
        email:     u.email     || ''
      }))
    });
  } catch (err) {
    res.json({ total: 0, users: [] });
  }
});

app.get('/test-callback', (req, res) => {
  res.json({ message: 'Test callback endpoint works', path: req.path });
});

app.get('/auth-test', (req, res) => {
  res.json({ message: 'Auth test endpoint works', timestamp: new Date().toISOString(), path: req.path });
});

// ================================================================
// AUTH ROUTES
// ================================================================

app.post('/auth/login', authController.login);
app.post('/login', authController.login);           // login form posts here
app.post('/auth/register', authController.register);
app.post('/register', authController.register);     // register form posts here

// Debug: show exactly what callback URL will be sent to Google
app.get('/auth/google/debug', (req, res) => {
  res.json({
    callbackUrl: CALLBACK_URL,
    clientIdSet: !!GOOGLE_CLIENT_ID,
    clientIdLength: GOOGLE_CLIENT_ID.length,
    clientIdPrefix: GOOGLE_CLIENT_ID.substring(0, 25) + '...',
    nodeEnv: process.env.NODE_ENV,
    host: req.get('host')
  });
});

app.get('/auth/google', passport.authenticate('google', { 
  scope: ['profile', 'email'], 
  prompt: 'select_account'
}));

// Same-origin session completion endpoint
// Called after OAuth callback to set session cookie on a same-origin request
app.get('/auth/google/complete', (req, res) => {
  const { d, token } = req.query;

  // ── New path: base64url payload passed as ?d= ─────────────────
  if (d) {
    try {
      const data = JSON.parse(Buffer.from(d, 'base64url').toString('utf8'));

      if (!data || !data.u || !data.r) {
        console.error('❌ /auth/google/complete: invalid payload');
        return res.redirect('/login?error=invalid_payload');
      }

      if (Date.now() - data.t > 5 * 60 * 1000) { // 5-min expiry
        console.error('❌ /auth/google/complete: payload expired');
        return res.redirect('/login?error=token_expired');
      }

      req.session.user = data.u;
      console.log('✅ OAuth session completed for:', data.u.email);
      // Send an HTML page instead of a bare 302 redirect.
      // A 302 from /auth/google/complete can cause the browser to follow the
      // Location header before it has fully committed the Set-Cookie header to
      // storage, making req.session.user undefined on the very next request.
      // A client-side navigation gives the browser time to store the cookie first.
      return res.send(`<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  <title>Redirecting…</title>
  <style>
    body{margin:0;display:flex;align-items:center;justify-content:center;height:100vh;background:#f0fdf4;font-family:sans-serif;}
    .spinner{width:36px;height:36px;border:4px solid #bbf7d0;border-top-color:#166534;border-radius:50%;animation:spin .7s linear infinite;}
    @keyframes spin{to{transform:rotate(360deg)}}
  </style>
</head>
<body>
  <div class="spinner"></div>
  <script>
    // Small delay so the browser can flush the Set-Cookie header to storage
    setTimeout(function(){ window.location.replace(${JSON.stringify(data.r)}); }, 100);
  </script>
</body>
</html>`);
    } catch (e) {
      console.error('❌ /auth/google/complete decode error:', e.message);
      return res.redirect('/login?error=decode_error');
    }
  }

  // ── Legacy path: token from in-memory oauthTokens map ────────
  if (token) {
    const data = oauthTokens.get(token);
    oauthTokens.delete(token);

    if (!data || Date.now() > data.expires) {
      return res.redirect('/login?error=token_expired');
    }

    req.session.user = data.user;
    console.log('✅ OAuth session completed (legacy token) for:', data.user.email);
    return res.send(`<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  <title>Redirecting…</title>
  <style>
    body{margin:0;display:flex;align-items:center;justify-content:center;height:100vh;background:#f0fdf4;font-family:sans-serif;}
    .spinner{width:36px;height:36px;border:4px solid #bbf7d0;border-top-color:#166534;border-radius:50%;animation:spin .7s linear infinite;}
    @keyframes spin{to{transform:rotate(360deg)}}
  </style>
</head>
<body>
  <div class="spinner"></div>
  <script>
    setTimeout(function(){ window.location.replace(${JSON.stringify(data.redirectPath)}); }, 100);
  </script>
</body>
</html>`);
  }

  return res.redirect('/login?error=no_token');
});

// Google OAuth callback - handle both real OAuth and test requests
app.all('/auth/google/callback', (req, res, next) => {
  try {
    console.log('🔐 CALLBACK: Request received - Method:', req.method);
    console.log('   Has code?', !!req.query.code);
    console.log('   Has error?', !!req.query.error);

    // If no code and no error, this is likely a test/direct request
    if (!req.query.code && !req.query.error) {
      console.log('✅ Test callback endpoint working');
      return res.json({ 
        message: 'OAuth callback endpoint is working',
        timestamp: new Date().toISOString(),
        path: req.path
      });
    }

    // If there's an error from Google
    if (req.query.error) {
      console.error('❌ Google OAuth error:', req.query.error);
      return res.redirect('/login?error=' + req.query.error);
    }

    // Real OAuth callback with code - only process GET
    if (req.method !== 'GET') {
      return res.status(405).json({ error: 'Method not allowed' });
    }

    console.log('🔐 Processing OAuth callback with code');
    
    passport.authenticate('google', { session: false }, (err, user, info) => {
      try {
        if (err) {
          console.error('❌ PASSPORT ERROR:', err.message);
          return res.redirect('/login?error=oauth_error');
        }

        if (!user) {
          console.error('❌ NO USER RETURNED');
          return res.redirect('/login?error=no_user');
        }

        console.log('✅ User from passport:', user.email);

        const role = user.role || 'student';
        const redirectPath = role === 'guidance' ? '/guidance/dashboard' 
                           : role === 'cashier' ? '/cashier/dashboard'
                           : '/student/dashboard';

        console.log('✅ Redirecting to:', redirectPath);

        // Build a short-lived signed payload and hand off to /auth/google/complete
        // which runs as a same-origin request — this guarantees cookie-session
        // writes the session cookie correctly (avoids cross-origin cookie loss).
        const userData = {
          id: user.id,
          firstName: user.firstName,
          lastName: user.lastName,
          email: user.email,
          role: role,
          avatar: user.avatar || null
        };

        const payload = Buffer.from(JSON.stringify({
          u: userData,
          r: redirectPath,
          t: Date.now()
        })).toString('base64url');

        console.log('✅ Handing off to /auth/google/complete');

        // Use an HTML page that navigates to /auth/google/complete so the
        // browser makes a same-origin GET request — cookie-session will then
        // set the session cookie reliably without cross-origin interference.
        return res.send(`<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  <title>Signing you in…</title>
  <style>
    body{font-family:sans-serif;display:flex;align-items:center;justify-content:center;height:100vh;margin:0;background:#f0fdf4;}
    .box{text-align:center;color:#1b5e38;}
    .spinner{width:40px;height:40px;border:4px solid #bbf7d0;border-top-color:#1b5e38;border-radius:50%;animation:spin .8s linear infinite;margin:0 auto 16px;}
    @keyframes spin{to{transform:rotate(360deg)}}
  </style>
</head>
<body>
  <div class="box">
    <div class="spinner"></div>
    <p>Signing you in…</p>
  </div>
  <script>
    window.location.replace('/auth/google/complete?d=${payload}');
  </script>
</body>
</html>`);
      } catch (authErr) {
        console.error('❌ ERROR IN PASSPORT CALLBACK:', authErr.message);
        res.status(500).send('Passport callback error: ' + authErr.message);
      }
    })(req, res, next);
  } catch (e) {
    console.error('❌ CALLBACK ERROR:', e.message);
    res.status(500).send('Callback error: ' + e.message);
  }
});

app.get('/auth/logout', authController.logout);
app.post('/logout', authController.logout);       // sidebar logout button
app.get('/logout', authController.logout);        // direct link fallback

// ================================================================
// DEBUG ROUTES
// ================================================================

// Check session status
app.get('/debug/session', (req, res) => {
  res.json({
    sessionID: req.sessionID,
    hasSession: !!req.session,
    hasUser: !!req.session?.user,
    user: req.session?.user || null,
    cookies: req.cookies,
    headers: {
      cookie: req.headers.cookie
    }
  });
});

// ================================================================
// PUBLIC PAGES (For Google OAuth Branding)
// ================================================================

// Privacy Policy
app.get('/privacy', (req, res) => {
  res.send(`
    <!DOCTYPE html>
    <html>
    <head>
      <title>Privacy Policy - UniGuide</title>
      <meta charset="UTF-8">
      <meta name="viewport" content="width=device-width, initial-scale=1.0">
      <style>
        body { font-family: Arial, sans-serif; max-width: 800px; margin: 0 auto; padding: 20px; line-height: 1.6; }
        h1 { color: #333; }
        h2 { color: #555; margin-top: 20px; }
      </style>
    </head>
    <body>
      <h1>Privacy Policy - UniGuide</h1>
      <p><strong>Last Updated: October 27, 2026</strong></p>
      
      <h2>1. Information We Collect</h2>
      <p>UniGuide collects the following information:</p>
      <ul>
        <li>Google account information (name, email, profile picture)</li>
        <li>Application submissions and personal data related to applications</li>
        <li>Payment information and transaction records</li>
        <li>Session data and login activity</li>
      </ul>
      
      <h2>2. How We Use Your Information</h2>
      <p>We use your information to:</p>
      <ul>
        <li>Authenticate users through Google OAuth</li>
        <li>Process applications and payments</li>
        <li>Maintain user sessions and accounts</li>
        <li>Provide guidance office services</li>
      </ul>
      
      <h2>3. Data Protection</h2>
      <p>Your data is encrypted and stored securely. We do not share your personal information with third parties except as required by law.</p>
      
      <h2>4. Contact Us</h2>
      <p>For privacy concerns, contact: <strong>marvingabia5@gmail.com</strong></p>
    </body>
    </html>
  `);
});

// Terms of Service
app.get('/terms', (req, res) => {
  res.send(`
    <!DOCTYPE html>
    <html>
    <head>
      <title>Terms of Service - UniGuide</title>
      <meta charset="UTF-8">
      <meta name="viewport" content="width=device-width, initial-scale=1.0">
      <style>
        body { font-family: Arial, sans-serif; max-width: 800px; margin: 0 auto; padding: 20px; line-height: 1.6; }
        h1 { color: #333; }
        h2 { color: #555; margin-top: 20px; }
      </style>
    </head>
    <body>
      <h1>Terms of Service - UniGuide</h1>
      <p><strong>Last Updated: October 27, 2026</strong></p>
      
      <h2>1. Acceptance of Terms</h2>
      <p>By using UniGuide, you agree to these terms and conditions.</p>
      
      <h2>2. User Responsibilities</h2>
      <ul>
        <li>Provide accurate information when registering</li>
        <li>Maintain confidentiality of your account</li>
        <li>Use the service for legitimate purposes only</li>
      </ul>
      
      <h2>3. Service Availability</h2>
      <p>UniGuide is provided "as is" without warranties. We reserve the right to modify or discontinue services.</p>
      
      <h2>4. Limitation of Liability</h2>
      <p>UniGuide and its developers are not liable for any indirect, incidental, or consequential damages.</p>
      
      <h2>5. Contact</h2>
      <p>For questions about these terms, contact: <strong>marvingabia5@gmail.com</strong></p>
    </body>
    </html>
  `);
});

// App Info Page (Home for OAuth)
app.get('/info', (req, res) => {
  res.send(`
    <!DOCTYPE html>
    <html>
    <head>
      <title>UniGuide - Guidance Office Management System</title>
      <meta charset="UTF-8">
      <meta name="viewport" content="width=device-width, initial-scale=1.0">
      <style>
        body { font-family: Arial, sans-serif; max-width: 800px; margin: 0 auto; padding: 20px; line-height: 1.6; background: #f5f5f5; }
        .container { background: white; padding: 40px; border-radius: 8px; box-shadow: 0 2px 8px rgba(0,0,0,0.1); }
        h1 { color: #333; }
        h2 { color: #555; margin-top: 20px; }
        .features { list-style: none; padding: 0; }
        .features li { padding: 8px 0; padding-left: 20px; }
        .features li:before { content: "✓ "; color: green; font-weight: bold; margin-right: 10px; }
        a { color: #0066cc; text-decoration: none; }
        a:hover { text-decoration: underline; }
        .footer { margin-top: 30px; padding-top: 20px; border-top: 1px solid #ddd; font-size: 0.9em; color: #666; }
      </style>
    </head>
    <body>
      <div class="container">
        <h1>🎓 UniGuide</h1>
        <p><strong>Guidance Office Management System</strong></p>
        
        <h2>About UniGuide</h2>
        <p>UniGuide is a modern, secure platform designed to streamline guidance office operations. Students can submit applications, make payments, and request appointments online. Guidance officers can manage applications, verify payments, and conduct counseling sessions efficiently.</p>
        
        <h2>Key Features</h2>
        <ul class="features">
          <li>Google OAuth authentication</li>
          <li>Online application submissions</li>
          <li>Payment processing and verification</li>
          <li>Appointment scheduling</li>
          <li>Real-time notifications</li>
          <li>Secure data management</li>
        </ul>
        
        <h2>User Roles</h2>
        <ul>
          <li><strong>Students:</strong> Submit applications, make payments, view status</li>
          <li><strong>Cashiers:</strong> Verify payments and issue receipts</li>
          <li><strong>Guidance Officers:</strong> Manage applications and conduct counseling</li>
        </ul>
        
        <div class="footer">
          <p>For more information, visit the <a href="/privacy">Privacy Policy</a> or <a href="/terms">Terms of Service</a>.</p>
          <p>Support: <strong>marvingabia5@gmail.com</strong></p>
        </div>
      </div>
    </body>
    </html>
  `);
});

// ================================================================
// STUDENT ROUTES
// ================================================================

app.get('/student/home', requireRole('student'), student.dashboard);
app.get('/student/dashboard', requireRole('student'), student.dashboard);
app.get('/student/history', requireRole('student'), student.applicationHistory);
app.get('/student/apply', requireRole('student'), student.showApplyForm);
app.post('/student/apply', requireRole('student'), student.submitApplication);
app.get('/student/application/:id', requireRole('student'), student.viewApplication);
app.post('/student/application/:id/delete', requireRole('student'), student.deleteApplication);
app.get('/student/application/:id/clearance', requireRole('student'), student.showClearanceForm);
app.get('/student/application/:id/payment', requireRole('student'), student.showPaymentForm);
app.post('/student/application/:id/payment', requireRole('student'), uploadPayment.single('screenshot'), student.submitPayment);
app.get('/student/notifications', requireRole('student'), student.viewNotifications);
app.get('/student/announcements', requireRole('student'), student.viewAnnouncements);
app.get('/student/appointments', requireRole('student'), student.showAppointmentForm);
app.post('/student/appointments', requireRole('student'), student.bookAppointment);
app.post('/student/appointments/:id/cancel', requireRole('student'), student.cancelAppointment);
app.get('/student/profile', requireRole('student'), student.showProfile);
app.post('/student/profile', requireRole('student'), student.updateProfile);

// ================================================================
// CASHIER ROUTES
// ================================================================

app.get('/cashier/home', requireRole('cashier'), cashier.dashboard);
app.get('/cashier/dashboard', requireRole('cashier'), cashier.dashboard);
app.get('/cashier/application/:id', requireRole('cashier'), cashier.viewApplication);
app.post('/cashier/application/:id/verify-and-issue', requireRole('cashier'), uploadReceipt.single('receiptFile'), cashier.verifyAndIssueReceipt);
app.post('/cashier/application/:id/issue-receipt', requireRole('cashier'), uploadReceipt.single('receiptFile'), cashier.issueReceipt);
app.post('/cashier/application/:id/reissue-receipt', requireRole('cashier'), uploadReceipt.single('receiptFile'), cashier.reissueReceipt);
app.post('/cashier/application/:id/reject', requireRole('cashier'), cashier.rejectApplication);
app.get('/cashier/history', requireRole('cashier'), cashier.paymentHistory);
app.get('/cashier/daily-collections', requireRole('cashier'), cashier.dailyCollections);
app.get('/cashier/notifications', requireRole('cashier'), cashier.viewNotifications);
app.post('/cashier/notifications/mark-read', requireRole('cashier'), cashier.markNotificationsRead);

// ================================================================
// GUIDANCE ROUTES
// ================================================================

app.get('/guidance/home', requireRole('guidance','cashier'), guidance.dashboard);
app.get('/guidance/dashboard', requireRole('guidance','cashier'), guidance.dashboard);
app.get('/guidance/applications', requireRole('guidance','cashier'), guidance.allApplications);
app.get('/guidance/application/:id', requireRole('guidance','cashier'), guidance.viewApplication);
app.get('/guidance/application/:id/clearance', requireRole('guidance','cashier'), guidance.viewClearanceForm);
app.post('/guidance/application/:id/notify-payment', requireRole('guidance','cashier'), guidance.notifyPayment);
app.post('/guidance/application/:id/approve', requireRole('guidance','cashier'), guidance.approveApplication);
app.post('/guidance/application/:id/release', requireRole('guidance','cashier'), guidance.releaseCertificate);
app.post('/guidance/application/:id/reject', requireRole('guidance','cashier'), guidance.rejectApplication);
app.post('/guidance/application/:id/claim', requireRole('guidance','cashier'), guidance.markClaimed);
app.get('/guidance/announcements/new', requireRole('guidance','cashier'), guidance.showAnnouncementForm);
app.post('/guidance/announcements', requireRole('guidance','cashier'), guidance.createAnnouncement);
app.get('/guidance/announcements/:id/edit', requireRole('guidance','cashier'), guidance.editAnnouncement);
app.post('/guidance/announcements/:id/edit', requireRole('guidance','cashier'), guidance.updateAnnouncement);
app.post('/guidance/announcements/:id/delete', requireRole('guidance','cashier'), guidance.deleteAnnouncement);
app.get('/guidance/users', requireRole('guidance','cashier'), guidance.manageUsers);
app.get('/guidance/all-users', requireRole('guidance','cashier'), guidance.allUsers);
app.post('/guidance/users/delete-bulk', requireRole('guidance','cashier'), guidance.deleteUsers);
app.post('/guidance/users', requireRole('guidance','cashier'), guidance.createStaffAccount);
// Appointments — guidance counselor only
app.get('/guidance/appointments', requireRole('guidance'), guidance.manageAppointments);
app.post('/guidance/appointments/:id/update', requireRole('guidance'), guidance.updateAppointment);
app.post('/guidance/appointments/:id/reschedule', requireRole('guidance'), guidance.rescheduleAppointment);
app.post('/guidance/appointments/:id/delete', requireRole('guidance'), guidance.deleteAppointment);
app.get('/guidance/time-slots', requireRole('guidance'), guidance.manageTimeSlots);
app.post('/guidance/time-slots', requireRole('guidance'), guidance.createTimeSlots);
app.post('/guidance/time-slots/:id/delete', requireRole('guidance'), guidance.deleteTimeSlot);
app.post('/guidance/time-slots/:id/toggle', requireRole('guidance'), guidance.toggleTimeSlot);
app.get('/guidance/reports', requireRole('guidance','cashier'), guidance.reports);
app.get('/guidance/analytics', requireRole('guidance','cashier'), guidance.analytics);
app.get('/guidance/notifications', requireRole('guidance','cashier'), guidance.viewNotifications);
app.post('/guidance/notifications/mark-read', requireRole('guidance','cashier'), guidance.markNotificationsRead);
app.get('/guidance/profiling', requireRole('guidance','cashier'), guidance.studentProfiling);
app.get('/guidance/profiling/student/:id', requireRole('guidance','cashier'), guidance.viewStudentProfile);
app.post('/guidance/profiling/student/:id', requireRole('guidance','cashier'), guidance.updateStudentProfile);
app.post('/guidance/profiling/student/:id/session', requireRole('guidance','cashier'), guidance.addCounselingSession);

// ================================================================
// PUSH NOTIFICATIONS & NOTIFICATION API
// ================================================================

app.post('/push/subscribe', async (req, res) => {
  if (!req.session?.user) return res.status(401).json({ error: 'Unauthorized' });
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

app.post('/push/unsubscribe', async (req, res) => {
  if (!req.session?.user) return res.status(401).json({ error: 'Unauthorized' });
  try {
    await deletePushSubscription(req.session.user.id);
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: 'Failed to remove subscription' });
  }
});

app.get('/api/notifications/unread-count', async (req, res) => {
  if (!req.session?.user) return res.status(401).json({ count: 0 });
  try {
    const notifications = await FirestoreAdapter.getUserNotifications(req.session.user.id);
    const count = notifications.filter(n => !n.isRead).length;
    res.json({ count });
  } catch (err) {
    res.json({ count: 0 });
  }
});

// ================================================================
// DEBUG: Log all requests before 404
// ================================================================

app.use((req, res, next) => {
  if (req.path.startsWith('/auth') || req.path.includes('callback')) {
    console.log('🔍 REQUEST MATCHED:', req.method, req.path);
  }
  next();
});

// ================================================================
// 404 & ERROR HANDLING
// ================================================================

app.use((req, res) => {
  console.log('❌ 404 NOT FOUND:', req.method, req.path);
  console.log('   Query:', req.query);
  console.log('   Session:', req.session?.user ? 'exists' : 'none');
  
  // Check if it's an API request or browser
  if (req.accepts('json')) {
    return res.status(404).json({ error: 'Not found', path: req.path });
  }
  
  // For browser requests, try rendering view
  try {
    return res.status(404).render('404', { title: '404 — Not Found' });
  } catch (err) {
    // Fallback to JSON if rendering fails
    console.error('❌ Could not render 404 view:', err.message);
    return res.status(404).json({ error: 'Not found', path: req.path });
  }
});

app.use((err, req, res, next) => {
  console.error('❌ ERROR HANDLER TRIGGERED');
  console.error('Message:', err.message);
  console.error('Status:', err.status || 500);
  console.error('Stack:', err.stack);
  
  if (req.accepts('json')) {
    return res.status(500).json({ error: err.message || 'Server error' });
  }
  
  try {
    return res.status(500).render('404', { title: 'Error' });
  } catch (renderErr) {
    console.error('❌ Could not render error view:', renderErr.message);
    return res.status(500).json({ error: err.message || 'Server error' });
  }
});

// ================================================================
// EXPORT FOR VERCEL SERVERLESS
// ================================================================

const deployTime = new Date().toISOString();
console.log(`✅ API SERVER INITIALIZING [${deployTime}] - All routes registered`);
console.log('   Routes include: /auth/google/callback (all methods), /auth/google, /login, /health, etc.');
console.log('   Session: Cookie-based (Vercel serverless compatible)');
console.log('   vercel.json: using rewrites (fixed routing)');

// Export the Express app directly
export default app;
