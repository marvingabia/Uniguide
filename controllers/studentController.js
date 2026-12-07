import { FirestoreAdapter } from '../models/firestore-adapter.js';
import { createNotification, notifyAllRole } from '../utils/notifications.js';
import { recommendSlot, recommendSlotWithRisk, trainModel, predictNoShow, isModelStale } from '../utils/appointmentML.js';
import { fileToDataUri } from '../utils/firebaseStorage.js';

// Helper to safely get empty defaults
const safeRender = (res, template, data) => {
  res.render(template, {
    ...data
  });
};

// Dashboard
export const dashboard = async (req, res) => {
  try {
    let applications = [];
    let announcements = [];
    let notifications = [];
    let appointments = [];
    let activeCount = 0;
    let releasedCount = 0;

    // Fetch from Firestore
    try {
      applications = await FirestoreAdapter.getAllApplications({ userId: req.session.user.id });
      
      const activeStatuses = ['pending', 'payment_submitted', 'payment_verified', 'receipt_issued', 'approved', 'waiting_for_cashier'];
      activeCount = applications.filter(a => activeStatuses.includes(a.status)).length;
      releasedCount = applications.filter(a => a.status === 'released').length;
      
      console.log(`📊 Student Dashboard: ${applications.length} total, ${activeCount} active, ${releasedCount} released`);
    } catch (e) {
      console.error('Error fetching applications from Firestore:', e.message);
    }

    // Fetch announcements from Firestore
    try {
      announcements = await FirestoreAdapter.getAllAnnouncements();
      console.log(`📢 Dashboard: Found ${announcements.length} announcements`);
    } catch (e) {
      console.error('Error fetching announcements:', e.message);
      announcements = [];
    }

    // Fetch notifications from Firestore
    try {
      notifications = await FirestoreAdapter.getUserNotifications(req.session.user.id);
      console.log(`🔔 Dashboard: Found ${notifications.length} notifications`);
    } catch (e) {
      console.error('Error fetching notifications:', e.message);
      notifications = [];
    }

    const unreadNotifCount = notifications.filter(n => !n.isRead).length;

    safeRender(res, 'student/dashboard', {
      title: 'Student Dashboard — GuidanceConnect',
      user: req.session.user,
      applications,
      announcements,
      notifications,
      appointments,
      activeCount,
      releasedCount,
      unreadNotifCount
    });
  } catch (error) {
    console.error('Dashboard error:', error.message);
    safeRender(res, 'student/dashboard', {
      title: 'Student Dashboard — GuidanceConnect',
      user: req.session.user,
      applications: [],
      announcements: [],
      notifications: [],
      appointments: [],
      activeCount: 0,
      releasedCount: 0,
      unreadNotifCount: 0
    });
  }
};

// Application History
// Application History
export const applicationHistory = async (req, res) => {
  try {
    let applications = [];
    
    // Fetch all applications for this student from Firestore
    try {
      applications = await FirestoreAdapter.getAllApplications({ userId: req.session.user.id });
      console.log(`📊 Student history: ${applications.length} applications`);
    } catch (e) {
      console.error('Error fetching history from Firestore:', e.message);
    }

    safeRender(res, 'student/history', {
      title: 'Application History — GuidanceConnect',
      user: req.session.user,
      applications
    });
  } catch (error) {
    console.error('History error:', error.message);
    safeRender(res, 'student/history', {
      title: 'Application History — GuidanceConnect',
      user: req.session.user,
      applications: []
    });
  }
};

// Show apply form
export const showApplyForm = (req, res) => {
  safeRender(res, 'student/apply', {
    title: 'Apply for Good Moral — UniGuide',
    user: req.session.user
  });
};

// Submit application
export const submitApplication = async (req, res) => {
  console.log('');
  console.log('========================================');
  console.log('📝 SUBMIT APPLICATION');
  console.log('========================================');
  console.log('Session User:', req.session?.user?.email);

  try {
    const { surname, givenName, middleName, gender, contactNumber, course, major, yearLevel, section,
      enrollmentStatus, academicYear, semester, monthYearGraduated, purposes, otherPurpose,
      qtyGoodMoral, qtyCTC, requestDate } = req.body;

    const purposeArray = Array.isArray(purposes) ? purposes : (purposes ? [purposes] : []);
    const toStr = (v) => {
      if (!v) return null;
      if (Array.isArray(v)) return v.find(x => x && x.trim()) || null;
      return v || null;
    };

    const goodMoralQty = parseInt(qtyGoodMoral) || 0;
    const ctcQty = parseInt(qtyCTC) || 0;
    const totalAmount = (goodMoralQty * 70) + (ctcQty * 10);

    if (goodMoralQty === 0 && ctcQty === 0) {
      req.flash('error', 'Please select at least one item');
      return req.session.save((err) => {
        if (err) console.error('Session save error:', err.message);
        res.redirect('/student/apply');
      });
    }

    // Create application object with all fields, replacing undefined with null
    const applicationData = {
      userId: req.session.user.id || '',
      surname: surname || '',
      givenName: givenName || '',
      middleName: middleName || '',
      gender: gender || '',
      contactNumber: contactNumber || '',
      course: course || '',
      major: toStr(major),
      yearLevel: toStr(yearLevel),
      section: toStr(section),
      enrollmentStatus: toStr(enrollmentStatus),
      academicYear: toStr(academicYear),
      semester: toStr(semester),
      monthYearGraduated: toStr(monthYearGraduated),
      purposes: JSON.stringify(purposeArray),
      otherPurpose: otherPurpose || '',
      qtyGoodMoral: goodMoralQty,
      qtyCTC: ctcQty,
      totalAmount: totalAmount,
      status: 'pending',
      paymentStatus: 'unpaid',
      // Use custom date if provided (for entering past records), otherwise use now
      // Save custom date as plain YYYY-MM-DD so it displays exactly as entered
      createdAt: requestDate
        ? requestDate  // keep as "YYYY-MM-DD" — no timezone conversion needed
        : new Date().toISOString()
    };

    console.log('📋 Application data:', applicationData);

    // Create application in Firestore
    const application = await FirestoreAdapter.createApplication(applicationData);

    // Send notification to student that application was submitted
    await FirestoreAdapter.createNotification({
      userId: req.session.user.id,
      type: 'success',
      title: 'Application Submitted',
      message: `📝 Your Good Moral Certificate request #${application.id} has been submitted successfully. Please proceed to payment.`,
      applicationId: application.id,
      isRead: false
    });

    // Notify guidance that a new application was submitted
    await notifyAllRole(
      'guidance',
      `📝 New application #${application.id} from ${givenName || ''} ${surname || ''}. Waiting for payment.`,
      'info',
      `/guidance/application/${application.id}`
    );

    console.log('✅ Application created successfully:', application.id);
    req.flash('success', 'Application submitted! Please print your clearance form.');
    // Redirect to clearance form for printing
    res.redirect(`/student/application/${application.id}/clearance`);

  } catch (err) {
    console.error('❌ Submit error:', err.message);
    console.error('Full error:', err);
    req.flash('error', `Failed: ${err.message}`);
    return req.session.save((err) => {
      if (err) console.error('Session save error:', err.message);
      res.redirect('/student/apply');
    });
  }
};

// Show payment form
// Show clearance form (printable MSU form)
export const showClearanceForm = async (req, res) => {
  try {
    const app = await FirestoreAdapter.getApplicationById(req.params.id);
    if (!app || app.userId !== req.session.user.id) {
      return res.redirect('/student/dashboard');
    }
    let purposes = [];
    try { purposes = JSON.parse(app.purposes || '[]'); } catch {}
    res.render('student/clearance', {
      title: 'Clearance Form — UniGuide',
      user: req.session.user,
      app,
      purposes,
      dateToday: new Date().toLocaleDateString('en-PH', { year: 'numeric', month: 'long', day: 'numeric' })
    });
  } catch (error) {
    console.error('Clearance form error:', error.message);
    res.redirect('/student/dashboard');
  }
};

export const showPaymentForm = async (req, res) => {
  try {
    console.log('');
    console.log('========================================');
    console.log('📋 SHOW PAYMENT FORM');
    console.log('========================================');
    console.log('Application ID:', req.params.id);
    console.log('User ID:', req.session.user.id);

    // Get application from Firestore
    const app = await FirestoreAdapter.getApplicationById(req.params.id);

    if (!app || app.userId !== req.session.user.id) {
      console.log('❌ Application not found or unauthorized');
      return res.redirect('/student/dashboard');
    }

    console.log('✅ Application found:', app.surname);

    res.render('student/payment', {
      title: 'Submit Payment — UniGuide',
      user: req.session.user,
      app
    });
  } catch (error) {
    console.error('❌ Payment form error:', error.message);
    res.redirect('/student/dashboard');
  }
};

// Submit payment
export const submitPayment = async (req, res) => {
  try {
    console.log('');
    console.log('========================================');
    console.log('💳 SUBMIT PAYMENT');
    console.log('========================================');
    console.log('Application ID:', req.params.id);
    console.log('Payment Method:', req.body.paymentMethod);

    const { referenceNumber, paymentMethod, paymentDate, paymentType } = req.body;
    
    // Get application from Firestore
    const app = await FirestoreAdapter.getApplicationById(req.params.id);
    
    if (!app || app.userId !== req.session.user.id) {
      console.log('❌ Application not found or unauthorized');
      return res.redirect('/student/dashboard');
    }

    // MANUAL PAYMENT: Send to cashier, don't require screenshot
    if (paymentMethod === 'Manual Transfer' || paymentType === 'manual') {
      console.log('📋 MANUAL PAYMENT - Sending to cashier');

      // Update application status to waiting_for_cashier
      await FirestoreAdapter.updateApplication(req.params.id, {
        paymentMethod: 'Manual Transfer',
        status: 'waiting_for_cashier',
        paymentStatus: 'pending_manual'
      });

      // Look up cashier's real Firestore ID then send notification
      try {
        const cashierUser = await FirestoreAdapter.findUserByEmail('cashier@minsu.edu.ph');
        const cashierUserId = cashierUser?.id || 'cashier@minsu.edu.ph';
        await FirestoreAdapter.createNotification({
          userId: cashierUserId,
          type: 'manual_payment',
          title: 'Manual Payment Pending',
          message: `${app.givenName} ${app.surname} needs to pay ₱${app.totalAmount} in person`,
          applicationId: req.params.id,
          relatedUserId: req.session.user.id,
          isRead: false
        });
      } catch (notifErr) {
        console.error('⚠️ Could not send cashier notification:', notifErr.message);
      }

      console.log('✅ Application sent to cashier for manual payment');
      req.flash('success', 'Application sent to cashier. Please proceed to pay in person.');
      return res.redirect('/student/dashboard');
    }

    // ONLINE PAYMENT: Require screenshot and reference
    if (!referenceNumber) {
      req.flash('error', 'Reference number is required');
      return res.redirect(`/student/application/${req.params.id}/payment`);
    }

    const screenshot = req.file ? fileToDataUri(req.file) : null;

    if (!screenshot) {
      req.flash('error', 'Payment screenshot is required');
      return res.redirect(`/student/application/${req.params.id}/payment`);
    }

    // Set paymentDate to current date/time when payment is submitted
    const currentPaymentDate = new Date().toISOString();

    // Update application in Firestore
    await FirestoreAdapter.updateApplication(req.params.id, {
      referenceNumber,
      paymentMethod,
      paymentDate: currentPaymentDate,
      paymentScreenshot: screenshot,
      status: 'payment_submitted'
    });

    // Send notification to cashier about online payment submission
    try {
      const cashierUser = await FirestoreAdapter.findUserByEmail('cashier@minsu.edu.ph');
      const cashierUserId = cashierUser?.id || 'cashier@minsu.edu.ph';
      await FirestoreAdapter.createNotification({
        userId: cashierUserId,
        type: 'online_payment_submitted',
        title: 'Online Payment Submitted',
        message: `${app.givenName} ${app.surname} submitted payment proof for ₱${app.totalAmount}. Reference: ${referenceNumber}`,
        applicationId: req.params.id,
        relatedUserId: req.session.user.id,
        isRead: false
      });
    } catch (notifErr) {
      console.error('⚠️ Could not send cashier notification:', notifErr.message);
    }

    console.log('✅ Payment proof submitted');
    req.flash('success', 'Payment proof submitted! Waiting for cashier verification.');
    res.redirect('/student/dashboard');
  } catch (err) {
    console.error('❌ Payment error:', err.message);
    req.flash('error', `Failed: ${err.message}`);
    res.redirect('/student/dashboard');
  }
};

// View application
export const viewApplication = async (req, res) => {
  try {
    const app = await FirestoreAdapter.getApplicationById(req.params.id);

    if (!app || app.userId !== req.session.user.id) {
      return res.redirect('/student/dashboard');
    }

    safeRender(res, 'student/view-application', {
      title: 'Application Details — UniGuide',
      user: req.session.user,
      app
    });
  } catch (error) {
    console.error('View application error:', error.message);
    res.redirect('/student/dashboard');
  }
};

// View notifications
export const viewNotifications = async (req, res) => {
  try {
    let notifications = [];
    
    try {
      // Get notifications from Firestore
      notifications = await FirestoreAdapter.getUserNotifications(req.session.user.id);
      
      // Mark all as read
      for (const notif of notifications) {
        if (!notif.isRead) {
          await FirestoreAdapter.markNotificationAsRead(notif.id);
        }
      }
      
      console.log(`📬 Loaded ${notifications.length} notifications for student`);
    } catch (e) {
      console.error('Error fetching notifications:', e.message);
    }

    safeRender(res, 'student/notifications', {
      title: 'Notifications — UniGuide',
      user: req.session.user,
      notifications
    });
  } catch (error) {
    console.error('Notifications error:', error.message);
    safeRender(res, 'student/notifications', {
      title: 'Notifications — UniGuide',
      user: req.session.user,
      notifications: []
    });
  }
};

// View announcements
export const viewAnnouncements = async (req, res) => {
  try {
    // Fetch active announcements from Firebase
    const announcements = await FirestoreAdapter.getAllAnnouncements();

    safeRender(res, 'student/announcements', {
      title: 'Announcements — UniGuide',
      user: req.session.user,
      announcements: announcements || []
    });
  } catch (error) {
    console.error('Announcements error:', error.message);
    safeRender(res, 'student/announcements', {
      title: 'Announcements — UniGuide',
      user: req.session.user,
      announcements: []
    });
  }
};

// Show appointment form
export const showAppointmentForm = async (req, res) => {
  try {
    // Fetch student's appointment requests from Firestore
    let myAppointments = [];
    let studentRisk    = null;

    try {
      myAppointments = await FirestoreAdapter.getAppointmentRequests({
        userId: req.session.user.id
      });
    } catch (e) {
      console.error('Error fetching appointments:', e.message);
    }

    // ── Compute student's historical cancel rate for the risk preview ──
    try {
      const finished  = myAppointments.filter(a => ['done','cancelled','approved'].includes(a.status));
      const cancelled = myAppointments.filter(a => a.status === 'cancelled');
      const cancelRate = finished.length > 0 ? cancelled.length / finished.length : 0;
      const history    = { cancelRate, total: finished.length };

      // Draft prediction (purpose-agnostic) using a neutral Counseling purpose
      const draft = { purpose: 'Counseling', userId: req.session.user.id, createdAt: new Date().toISOString() };
      studentRisk = predictNoShow(draft, history);
      studentRisk.cancelRate    = Math.round(cancelRate * 100);
      studentRisk.totalHistory  = finished.length;
    } catch (riskErr) {
      console.error('⚠️ Risk preview error (non-critical):', riskErr.message);
    }

    safeRender(res, 'student/appointments', {
      title:         'Request Appointment — Uniguide',
      user:          req.session.user,
      myAppointments,
      studentRisk,
    });
  } catch (error) {
    console.error('Appointment form error:', error.message);
    safeRender(res, 'student/appointments', {
      title:         'Request Appointment — Uniguide',
      user:          req.session.user,
      myAppointments: [],
      studentRisk:    null,
    });
  }
};

// Book appointment
export const bookAppointment = async (req, res) => {
  try {
    const { purpose, notes } = req.body;

    if (!purpose || purpose.trim().length < 2) {
      req.flash('error', 'Please enter a purpose for your appointment');
      return res.redirect('/student/appointments');
    }

    const finalPurpose = purpose.trim();
    const studentId    = req.session.user.id;

    // ── Step 1: Build student cancel history ─────────────────────────────
    let studentHistory = { cancelRate: 0, total: 0 };
    try {
      const allMyAppts = await FirestoreAdapter.getAppointmentRequests({ userId: studentId });
      const finished   = allMyAppts.filter(a => a.status === 'done' || a.status === 'cancelled' || a.status === 'approved');
      const cancelled  = allMyAppts.filter(a => a.status === 'cancelled');
      studentHistory = {
        total:      finished.length,
        cancelled:  cancelled.length,
        cancelRate: finished.length > 0 ? cancelled.length / finished.length : 0,
      };
    } catch (histErr) {
      console.error('⚠️ Could not fetch student history:', histErr.message);
    }

    // ── Step 2: Train/retrain ML model if stale ───────────────────────────
    try {
      if (isModelStale()) {
        const doneCancelled = await Promise.all([
          FirestoreAdapter.getAppointmentRequests({ status: 'done'      }).catch(() => []),
          FirestoreAdapter.getAppointmentRequests({ status: 'cancelled' }).catch(() => []),
          FirestoreAdapter.getAppointmentRequests({ status: 'approved'  }).catch(() => []),
        ]);
        trainModel([...doneCancelled[0], ...doneCancelled[1], ...doneCancelled[2]]);
      }
    } catch (trainErr) {
      console.error('⚠️ ML train error (non-critical):', trainErr.message);
    }

    // ── Step 3: ML combined risk + slot recommendation ────────────────────
    let mlResult    = null;
    let riskResult  = null;
    let strategy    = 'none';
    let assignedDate      = null;
    let assignedTime      = null;
    let assignedSlotId    = null;

    try {
      const availableSlots  = await FirestoreAdapter.getTimeSlots({ isAvailable: true }).catch(() => []);
      const existingBookings = await FirestoreAdapter.getAppointmentRequests({ status: 'approved' }).catch(() => []);

      if (availableSlots.length > 0) {
        const combined = recommendSlotWithRisk(
          finalPurpose,
          req.session.user,
          studentHistory,
          availableSlots,
          existingBookings
        );
        mlResult   = combined.slotResult;
        riskResult = combined.riskResult;
        strategy   = combined.strategy;

        if (mlResult?.recommended) {
          assignedDate   = mlResult.recommended.date;
          assignedTime   = mlResult.recommended.time || mlResult.recommended.timeSlot;
          assignedSlotId = mlResult.recommended.id;
          console.log(`🤖 ML [${strategy}] risk=${riskResult.riskLevel} → auto-assigned: ${assignedDate} ${assignedTime}`);
        }
      }
    } catch (mlErr) {
      console.error('⚠️ ML recommendation failed (non-critical):', mlErr.message);
    }

    // ── Step 4: Save appointment request ─────────────────────────────────
    // Status = 'approved' if ML found a slot, else 'pending'
    const status = assignedDate ? 'approved' : 'pending';

    const appointmentRequest = await FirestoreAdapter.createAppointmentRequest({
      userId:         studentId,
      firstName:      req.session.user.firstName,
      lastName:       req.session.user.lastName,
      email:          req.session.user.email,
      purpose:        finalPurpose,
      notes:          notes || '',
      status,
      // ML-assigned scheduling fields
      date:            assignedDate   || null,
      assignedDate:    assignedDate   || null,
      timeSlot:        assignedTime   || null,
      assignedTime:    assignedTime   || null,
      assignedSlotId:  assignedSlotId || null,
      mlAssigned:      !!assignedDate,
      mlReason:        mlResult?.reason      || null,
      mlConfidence:    mlResult?.confidence  || null,
      // ML risk fields — stored for guidance counselor to see
      mlRiskLevel:     riskResult?.riskLevel  || 'MODERATE',
      mlRiskLabel:     riskResult?.riskLabel  || '🟡 Insufficient Data',
      mlRiskColor:     riskResult?.riskColor  || 'yellow',
      mlProbNoShow:    riskResult?.probNoShow  ?? 0.5,
      mlProbShow:      riskResult?.probShow    ?? 0.5,
      mlStrategy:      strategy,
      createdAt:       new Date().toISOString(),
    });

    // ── Step 5: Notify guidance counselor ────────────────────────────────
    try {
      const guidanceUsers = await FirestoreAdapter.getAllUsers({ role: 'guidance' }).catch(() => []);
      const riskTag = riskResult ? `[${riskResult.riskLevel} RISK]` : '';

      for (const gUser of guidanceUsers) {
        await FirestoreAdapter.createNotification({
          userId:  gUser.id,
          role:    'guidance',
          type:    riskResult?.riskLevel === 'HIGH' ? 'danger' : 'info',
          title:   `📅 New Appointment ${riskTag}`,
          message: assignedDate
            ? `${req.session.user.firstName} ${req.session.user.lastName} → ${finalPurpose}. 🤖 ML scheduled: ${assignedDate} at ${assignedTime} (${riskResult?.riskLabel || ''})`
            : `${req.session.user.firstName} ${req.session.user.lastName} → ${finalPurpose}. No slots available — please assign manually. ${riskResult ? `Risk: ${riskResult.riskLabel}` : ''}`,
          appointmentId: appointmentRequest.id,
          isRead:  false,
        });
      }
    } catch (notifErr) {
      console.error('⚠️ Guidance notification error:', notifErr.message);
    }

    // ── Step 6: Notify student ────────────────────────────────────────────
    try {
      if (assignedDate) {
        const riskMsg = riskResult?.riskLevel === 'HIGH'
          ? `\n⚠️ Based on your appointment history, we scheduled you as early as possible.`
          : '';
        await FirestoreAdapter.createNotification({
          userId: studentId,
          role:   'student',
          type:   'success',
          title:  '✅ Appointment Scheduled by Smart System',
          message: `🤖 Your appointment was automatically scheduled!\n📅 Date: ${assignedDate}\n⏰ Time: ${assignedTime}\n📌 Purpose: ${finalPurpose}${riskMsg}`,
          appointmentId: appointmentRequest.id,
          isRead: false,
        });
        req.flash('success', `✅ Appointment auto-scheduled! 📅 ${assignedDate} at ${assignedTime}`);
      } else {
        req.flash('success', '✓ Request submitted! You will be notified once a schedule is assigned.');
      }
    } catch (notifErr) {
      console.error('⚠️ Student notification error:', notifErr.message);
      req.flash('success', assignedDate
        ? `✅ Appointment scheduled: ${assignedDate} at ${assignedTime}`
        : '✓ Appointment request submitted!');
    }

    res.redirect('/student/appointments');
  } catch (err) {
    console.error('Booking error:', err.message);
    req.flash('error', `Failed to submit appointment: ${err.message}`);
    res.redirect('/student/appointments');
  }
};

// Show profile
export const showProfile = async (req, res) => {
  try {
    // Use Firestore to get latest user data
    const profileUser = await FirestoreAdapter.findUserById(req.session.user.id).catch(() => req.session.user);

    safeRender(res, 'student/profile', {
      title: 'My Profile — UniGuide',
      user: req.session.user,
      profileUser: profileUser || req.session.user
    });
  } catch (error) {
    console.error('Profile error:', error.message);
    safeRender(res, 'student/profile', {
      title: 'My Profile — UniGuide',
      user: req.session.user,
      profileUser: req.session.user
    });
  }
};

// Update profile
export const updateProfile = async (req, res) => {
  try {
    const { firstName, lastName, contactNo, course, yearLevel, section, studentId, bio,
      birthdate, address, emergencyContact, guardianName, guardianContact,
      previousSchool, scholarshipInfo, avatarBase64 } = req.body;

    const raw = { firstName, lastName, contactNo, course, yearLevel, section, studentId, bio,
      birthdate, address, emergencyContact, guardianName, guardianContact,
      previousSchool, scholarshipInfo };

    // Remove undefined fields — Firestore rejects them
    const updates = Object.fromEntries(
      Object.entries(raw).filter(([, v]) => v !== undefined && v !== null)
    );

    if (avatarBase64 && avatarBase64.startsWith('data:image')) {
      // Client-side compressed base64 (canvas resize → JPEG ~30-60KB)
      updates.avatar = avatarBase64;
      updates.profileImage = null; // clear old disk path
    } else if (req.file) {
      // Fallback: raw file upload → convert to base64 (may be large if >700KB)
      updates.avatar = fileToDataUri(req.file);
      updates.profileImage = null;
    } else {
      // No new photo — clear any stale disk path that breaks Vercel
      const currentUser = await FirestoreAdapter.findUserById(req.session.user.id).catch(() => null);
      const oldAvatar = currentUser?.avatar || currentUser?.profileImage || '';
      if (oldAvatar && oldAvatar.startsWith('/uploads/')) {
        updates.avatar = null;
        updates.profileImage = null;
      }
    }
    await FirestoreAdapter.updateUser(req.session.user.id, updates);

    Object.assign(req.session.user, updates);
    if (updates.avatar) req.session.user.avatar = updates.avatar;
    if (updates.profileImage === null) req.session.user.profileImage = null;

    req.flash('success', 'Profile updated!');
    res.redirect('/student/profile');
  } catch (err) {
    console.error('Update error:', err.message);
    req.flash('error', `Failed: ${err.message}`);
    res.redirect('/student/profile');
  }
};

// Delete application
export const deleteApplication = async (req, res) => {
  try {
    const app = await FirestoreAdapter.getApplicationById(req.params.id);

    if (!app || app.userId !== req.session.user.id) {
      req.flash('error', 'Application not found');
      return res.redirect('/student/history');
    }

    if (app.status !== 'pending' && app.status !== 'rejected') {
      req.flash('error', 'Can only delete pending or rejected applications');
      return res.redirect('/student/history');
    }

    await FirestoreAdapter.deleteDocument('applications', req.params.id);
    req.flash('success', 'Application deleted successfully');
    res.redirect('/student/history');
  } catch (err) {
    console.error('Delete error:', err.message);
    req.flash('error', `Failed to delete: ${err.message}`);
    res.redirect('/student/history');
  }
};


// Cancel own appointment (pending or approved — student can cancel either)
export const cancelAppointment = async (req, res) => {
  try {
    const all  = await FirestoreAdapter.getCollectionData('appointmentRequests');
    const appt = all.find(a => a.id === req.params.id);

    if (!appt || appt.userId !== req.session.user.id) {
      req.flash('error', 'Appointment not found.');
      return res.redirect('/student/appointments');
    }

    if (!['pending', 'approved'].includes(appt.status)) {
      req.flash('error', 'This appointment can no longer be cancelled.');
      return res.redirect('/student/appointments');
    }

    const cancelledAt = new Date().toISOString();

    await FirestoreAdapter.updateAppointmentRequest(req.params.id, {
      status:         'cancelled',
      cancelReason:   'Cancelled by student',
      cancelledBy:    'student',
      cancelledAt,
    });

    // ── Notify guidance counselor ─────────────────────────────
    try {
      const guidanceUsers = await FirestoreAdapter.getAllUsers({ role: 'guidance' }).catch(() => []);
      for (const gUser of guidanceUsers) {
        await FirestoreAdapter.createNotification({
          userId:  gUser.id,
          role:    'guidance',
          type:    'danger',
          title:   '❌ Appointment Cancelled by Student',
          message: `${appt.firstName} ${appt.lastName} cancelled their ${appt.purpose} appointment` +
                   (appt.assignedDate ? `\n📅 Was scheduled: ${appt.assignedDate} at ${appt.assignedTime || appt.timeSlot}` : '') +
                   `\n🤖 System will auto-assign freed slot to next priority student.`,
          appointmentId: req.params.id,
          isRead:  false,
        });
      }
    } catch (notifErr) {
      console.error('⚠️ Guidance cancel notif error:', notifErr.message);
    }

    // ── Waitlist fill — auto-assign freed slot to next priority student ──
    if (appt.assignedDate && (appt.assignedTime || appt.timeSlot)) {
      try {
        const freedSlot = {
          date:           appt.assignedDate || appt.date,
          timeSlot:       appt.assignedTime || appt.timeSlot,
          assignedSlotId: appt.assignedSlotId || null,
        };

        // Get ALL pending — sort by priority score
        const allAppts   = await FirestoreAdapter.getCollectionData('appointmentRequests');
        const pending    = allAppts.filter(a => a.status === 'pending');

        if (pending.length > 0) {
          // Build history map for priority scoring
          const histMap = {};
          for (const a of allAppts) {
            if (!a.userId) continue;
            if (!histMap[a.userId]) histMap[a.userId] = { total: 0, cancelled: 0 };
            if (['done','cancelled','approved'].includes(a.status)) histMap[a.userId].total++;
            if (a.status === 'cancelled') histMap[a.userId].cancelled++;
          }
          for (const uid of Object.keys(histMap)) {
            histMap[uid].cancelRate = histMap[uid].total > 0
              ? histMap[uid].cancelled / histMap[uid].total : 0;
          }

          // Use ML priority sort to pick the best next student
          const { sortByPriority } = await import('../utils/appointmentML.js');
          const sorted = sortByPriority(pending, histMap);
          const next   = sorted[0]; // highest priority pending student

          if (next) {
            await FirestoreAdapter.updateAppointmentRequest(next.id, {
              status:         'approved',
              date:           freedSlot.date,
              assignedDate:   freedSlot.date,
              timeSlot:       freedSlot.timeSlot,
              assignedTime:   freedSlot.timeSlot,
              assignedSlotId: freedSlot.assignedSlotId,
              mlAssigned:     true,
              mlReason:       `🔄 Auto-promoted from priority queue — slot freed by ${appt.firstName} ${appt.lastName}'s cancellation.`,
              autoFilledFrom: req.params.id,
            });

            await FirestoreAdapter.createNotification({
              userId:        next.userId,
              role:          'student',
              type:          'success',
              title:         '🎉 You\'ve Been Promoted — Slot Available!',
              message:       `Great news! A slot opened up and our system automatically assigned you based on your priority.\n` +
                             `📅 Date: ${freedSlot.date}\n⏰ Time: ${freedSlot.timeSlot}\n📌 Purpose: ${next.purpose}\n\n` +
                             `Priority Queue Position: #${next.queuePosition || 1}`,
              appointmentId: next.id,
              isRead:        false,
            });

            // Notify guidance of the auto-promotion
            const guidanceUsers2 = await FirestoreAdapter.getAllUsers({ role: 'guidance' }).catch(() => []);
            for (const gUser of guidanceUsers2) {
              await FirestoreAdapter.createNotification({
                userId:  gUser.id,
                role:    'guidance',
                type:    'success',
                title:   '🔄 Slot Auto-Filled by ML System',
                message: `Freed slot from ${appt.firstName} ${appt.lastName}'s cancellation was automatically assigned to:\n` +
                         `👤 ${next.firstName} ${next.lastName} (${next.purpose})\n` +
                         `📅 ${freedSlot.date} at ${freedSlot.timeSlot}\n` +
                         `Priority Score: ${next.priorityScore || 'N/A'}`,
                isRead:  false,
              });
            }

            console.log(`✅ ML Priority Fill: slot from ${appt.firstName} → ${next.firstName} ${next.lastName} (${next.purpose})`);
          }
        }
      } catch (fillErr) {
        console.error('⚠️ Priority fill error (non-critical):', fillErr.message);
      }
    }

    req.flash('success', '✓ Appointment cancelled. If you had a scheduled slot, it has been reassigned to the next student in the priority queue.');
    res.redirect('/student/appointments');
  } catch (err) {
    console.error('Cancel appointment error:', err.message);
    req.flash('error', 'Failed to cancel appointment.');
    res.redirect('/student/appointments');
  }
};
