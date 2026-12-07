import { Application, User, Announcement, Appointment, Notification, StudentProfile, CounselingSession, TimeSlot } from '../models/index.js';
import { FirestoreAdapter } from '../models/firestore-adapter.js';
import { createNotification, notifyAllRole } from '../utils/notifications.js';
import { findBestWaitlistMatch, trainModel, predictNoShow, isModelStale, getModelStats, sortByPriority } from '../utils/appointmentML.js';
import { Op } from 'sequelize';

// Shared helper — fetch notifications for the sidebar (with limit to save quota)
const getSidebarNotifs = async (userId) => {
  try {
    const notifications = await FirestoreAdapter.getUserNotifications(userId);
    const sidebarNotifications = notifications.slice(0, 5); // reduced from 10 to save reads
    const unreadNotifCount = notifications.filter(n => !n.isRead).length;
    return { notifications: sidebarNotifications, unreadNotifCount };
  } catch (error) {
    console.error('getSidebarNotifs error:', error.message);
    return { notifications: [], unreadNotifCount: 0 };
  }
};

// Dashboard
export const dashboard = async (req, res) => {
  try {
    let toProcess = [];
    let approved = [];
    let released = [];
    let announcements = [];
    let appointments = [];
    let totalApps = 0;
    let pendingCount = 0;
    let verifiedCount = 0;
    let claimedCount = 0;
    let readyCount = 0;
    let releasedCount = 0;

    // Fetch from Firestore — single query then filter in memory to save quota
    try {
      const allApps = await FirestoreAdapter.getAllApplications();

      toProcess = allApps.filter(a => ['pending','waiting_for_cashier','payment_submitted','payment_verified','receipt_issued'].includes(a.status));
      approved  = allApps.filter(a => a.status === 'approved');
      released  = allApps.filter(a => a.status === 'released');

      totalApps    = allApps.length;
      pendingCount = allApps.filter(a => a.status === 'pending').length;
      verifiedCount = allApps.filter(a => ['payment_verified','receipt_issued','payment_submitted'].includes(a.status)).length;
      claimedCount  = allApps.filter(a => a.status === 'claimed').length;
      readyCount   = pendingCount + verifiedCount;
      releasedCount = allApps.filter(a => a.status === 'released').length;

      console.log(`📊 Guidance Dashboard: ${totalApps} total, ${readyCount} ready, ${releasedCount} released`);
    } catch (e) {
      console.error('Error fetching applications from Firestore:', e.message);
    }

    // Fetch announcements from Firestore
    try {
      const allAnnouncements = await FirestoreAdapter.getAllAnnouncements() || [];
      // Filter to only show current counselor's announcements
      announcements = allAnnouncements.filter(a => a.authorId === req.session.user.id);
      console.log(`📢 Dashboard: Found ${announcements.length} announcements by this counselor`);
    } catch (e) {
      console.error('Error fetching announcements from Firestore:', e.message);
    }

    // Fetch pending appointments from Firestore
    try {
      const allAppts = await FirestoreAdapter.getAppointmentRequests({ status: 'pending' });
      // Include mlRisk fields for the dashboard display
      appointments = allAppts.slice(0, 5);
    } catch (e) {
      console.error('Error fetching appointments:', e.message);
    }

    // ── ML: Fetch HIGH RISK appointments for the alert section ──────────
    let highRiskAppointments = [];
    try {
      const activeAppts = await Promise.all([
        FirestoreAdapter.getAppointmentRequests({ status: 'pending'  }).catch(() => []),
        FirestoreAdapter.getAppointmentRequests({ status: 'approved' }).catch(() => []),
      ]);
      const allActive = [...activeAppts[0], ...activeAppts[1]];
      highRiskAppointments = allActive
        .filter(a => a.mlRiskLevel === 'HIGH')
        .slice(0, 10); // cap at 10 for dashboard
      console.log(`🔴 ML High Risk appointments: ${highRiskAppointments.length}`);
    } catch (e) {
      console.error('Error fetching high risk appointments:', e.message);
    }

    const { notifications, unreadNotifCount } = await getSidebarNotifs(req.session.user.id);

    res.render('guidance/dashboard', {
      title: 'Guidance Home— UniGuide',
      user: req.session.user,
      toProcess, approved, released, announcements, appointments,
      highRiskAppointments,
      notifications, unreadNotifCount,
      totalApps, pendingCount, verifiedCount, claimedCount, readyCount, releasedCount,
      testMode: false
    });
  } catch (error) {
    console.error('Dashboard error:', error.message);
    const { notifications, unreadNotifCount } = await getSidebarNotifs(req.session.user.id).catch(() => ({ notifications: [], unreadNotifCount: 0 }));
    res.render('guidance/dashboard', {
      title: 'Guidance Home— UniGuide',
      user: req.session.user,
      toProcess: [], approved: [], released: [], announcements: [], appointments: [],
      highRiskAppointments: [],
      notifications, unreadNotifCount,
      totalApps: 0, pendingCount: 0, verifiedCount: 0, claimedCount: 0, readyCount: 0, releasedCount: 0,
      testMode: false
    });
  }
};

// All applications
// Notify student to proceed to cashier for payment
export const notifyPayment = async (req, res) => {
  try {
    const app = await FirestoreAdapter.getApplicationById(req.params.id);
    if (!app) {
      req.flash('error', 'Application not found');
      return res.redirect('/guidance/applications');
    }

    // Update status to waiting_for_cashier
    await FirestoreAdapter.updateApplication(req.params.id, {
      status: 'waiting_for_cashier',
      notifiedForPaymentAt: new Date().toISOString(),
      notifiedBy: req.session.user.email
    });

    // Notify student
    await FirestoreAdapter.createNotification({
      userId: app.userId,
      type: 'info',
      title: '💳 Proceed to Cashier for Payment',
      message: `Your Good Moral Certificate request has been reviewed. Please proceed to the Cashier to pay ₱${app.totalAmount}.00 and present your clearance form.`,
      applicationId: req.params.id,
      isRead: false
    });

    req.flash('success', 'Student has been notified to proceed to the cashier for payment.');
    res.redirect(`/guidance/application/${req.params.id}`);
  } catch (error) {
    console.error('Notify payment error:', error.message);
    req.flash('error', 'An error occurred. Please try again.');
    res.redirect(`/guidance/application/${req.params.id}`);
  }
};

// All Users page
export const allUsers = async (req, res) => {
  try {
    const users = await FirestoreAdapter.getAllUsers({ role: 'student' });
    const { notifications, unreadNotifCount } = await getSidebarNotifs(req.session.user.id);
    res.render('guidance/all-users', {
      title: 'All Users — UniGuide',
      user: req.session.user,
      users,
      totalUsers: users.length,
      notifications,
      unreadNotifCount
    });
  } catch (error) {
    console.error('All users error:', error.message);
    res.render('guidance/all-users', {
      title: 'All Users — UniGuide',
      user: req.session.user,
      users: [],
      totalUsers: 0,
      notifications: [],
      unreadNotifCount: 0
    });
  }
};

// Bulk delete users
export const deleteUsers = async (req, res) => {
  try {
    let userIds = req.body.userIds;
    if (!userIds) {
      req.flash('error', 'No users selected.');
      return res.redirect('/guidance/all-users');
    }
    // May come as a single string or an array
    if (!Array.isArray(userIds)) userIds = [userIds];

    let deleted = 0;
    for (const id of userIds) {
      try {
        await FirestoreAdapter.deleteUser(id);
        deleted++;
      } catch (e) {
        console.error(`Failed to delete user ${id}:`, e.message);
      }
    }

    req.flash('success', `${deleted} student account${deleted !== 1 ? 's' : ''} deleted successfully.`);
    res.redirect('/guidance/all-users');
  } catch (error) {
    console.error('Bulk delete users error:', error.message);
    req.flash('error', 'An error occurred while deleting users.');
    res.redirect('/guidance/all-users');
  }
};

// View clearance form (guidance can view/download student's clearance)
export const viewClearanceForm = async (req, res) => {
  try {
    const app = await FirestoreAdapter.getApplicationById(req.params.id);
    if (!app) {
      req.flash('error', 'Application not found');
      return res.redirect('/guidance/applications');
    }
    // Get student info for the form
    let studentUser = null;
    try { studentUser = await FirestoreAdapter.findUserById(app.userId); } catch {}

    let purposes = [];
    try { purposes = typeof app.purposes === 'string' ? JSON.parse(app.purposes) : (app.purposes || []); } catch {}

    res.render('student/clearance', {
      title: 'Clearance Form — UniGuide',
      user: req.session.user,
      app,
      purposes,
      studentUser,
      dateToday: new Date().toLocaleDateString('en-PH', { year: 'numeric', month: 'long', day: 'numeric' })
    });
  } catch (error) {
    console.error('View clearance form error:', error.message);
    res.redirect('/guidance/applications');
  }
};

// All Applications
export const allApplications = async (req, res) => {
  try {
    let applications = [];
    const { status, search } = req.query;

    try {
      // Fetch all applications from Firestore
      applications = await FirestoreAdapter.getAllApplications();

      // Filter by status if provided
      if (status) {
        applications = applications.filter(app => app.status === status);
      }

      // Filter by search term if provided
      if (search) {
        const searchLower = search.toLowerCase();
        applications = applications.filter(app =>
          (app.surname && app.surname.toLowerCase().includes(searchLower)) ||
          (app.givenName && app.givenName.toLowerCase().includes(searchLower)) ||
          (app.course && app.course.toLowerCase().includes(searchLower))
        );
      }

      console.log(`📊 Guidance all-applications: ${applications.length} applications found`);

      // Sort alphabetically by surname
      applications.sort((a, b) => {
        const surnameA = (a.surname || '').toUpperCase();
        const surnameB = (b.surname || '').toUpperCase();
        if (surnameA < surnameB) return -1;
        if (surnameA > surnameB) return 1;
        // If surname same, sort by given name
        return (a.givenName || '').toUpperCase().localeCompare((b.givenName || '').toUpperCase());
      });
    } catch (e) {
      console.error('Error fetching applications:', e.message);
    }

    const { notifications, unreadNotifCount } = await getSidebarNotifs(req.session.user.id);
    res.render('guidance/all-applications', {
      title: 'All Applications — GuidanceConnect',
      user: req.session.user,
      applications,
      filterStatus: status || '',
      search: search || '',
      notifications,
      unreadNotifCount
    });
  } catch (error) {
    console.error('All applications error:', error.message);
    const { notifications, unreadNotifCount } = await getSidebarNotifs(req.session.user.id);
    res.render('guidance/all-applications', {
      title: 'All Applications — GuidanceConnect',
      user: req.session.user,
      applications: [],
      filterStatus: '',
      search: '',
      notifications,
      unreadNotifCount,
      testMode: false
    });
  }
};;

// View single application
export const viewApplication = async (req, res) => {
  try {
    const { notifications, unreadNotifCount } = await getSidebarNotifs(req.session.user.id);
    
    // Use getApplicationById instead of getAllApplications to save quota
    const app = await FirestoreAdapter.getApplicationById(req.params.id);
    const appIndex = 0; // not needed for display

    if (!app) {
      req.flash('error', 'Application not found');
      return res.redirect('/guidance/applications');
    }
    
    // Parse purposes
    let purposes = [];
    try { 
      if (app.purposes) {
        purposes = typeof app.purposes === 'string' 
          ? JSON.parse(app.purposes) 
          : app.purposes;
      }
    } catch {}

    res.render('guidance/view-application', {
      title: `Application #${appIndex} — Uniguide`,
      user: req.session.user,
      app,
      appIndex: appIndex >= 0 ? appIndex : 0,
      purposes,
      notifications,
      unreadNotifCount
    });
  } catch (error) {
    console.error('View application error:', error.message);
    const { notifications, unreadNotifCount } = await getSidebarNotifs(req.session.user.id);
    res.render('guidance/view-application', {
      title: 'Application — Uniguide',
      user: req.session.user,
      app: null,
      appIndex: 0,
      purposes: [],
      notifications,
      unreadNotifCount,
      error: 'Error loading application'
    });
  }
};

// Approve request
export const approveApplication = async (req, res) => {
  try {
    const app = await FirestoreAdapter.getApplicationById(req.params.id);
    if (!app) {
      req.flash('error', 'Application not found');
      return res.redirect('/guidance/applications');
    }

    // Update status to approved
    await FirestoreAdapter.updateApplication(req.params.id, { 
      status: 'approved',
      approvedAt: new Date().toISOString(),
      approvedBy: req.session.user.email
    });

    // Notify student
    await FirestoreAdapter.createNotification({
      userId: app.userId,
      type: 'success',
      title: 'Application Approved',
      message: `✓ Your Good Moral Certificate request #${app.id} has been approved and is being prepared.`,
      applicationId: app.id,
      isRead: false
    });

    req.flash('success', 'Request approved. Certificate is being prepared.');
    res.redirect(`/guidance/application/${app.id}`);
  } catch (error) {
    console.error('Approve application error:', error.message);
    req.flash('error', 'An error occurred. Please try again.');
    res.redirect('/guidance/applications');
  }
};

// Reject application (guidance)
export const rejectApplication = async (req, res) => {
  try {
    const { remarks } = req.body;
    const app = await FirestoreAdapter.getApplicationById(req.params.id);
    if (!app) return res.redirect('/guidance/applications');

    await FirestoreAdapter.updateApplication(req.params.id, {
      status: 'rejected',
      remarks: remarks || '',
      rejectedAt: new Date().toISOString(),
      rejectedBy: req.session.user.email
    });

    await FirestoreAdapter.createNotification({
      userId: app.userId,
      type: 'danger',
      title: 'Application Rejected',
      message: `❌ Your Good Moral Certificate request #${req.params.id} was rejected. Reason: ${remarks || 'No reason provided'}`,
      applicationId: req.params.id,
      isRead: false
    });

    req.flash('success', 'Application rejected and student notified.');
    res.redirect('/guidance/applications');
  } catch (error) {
    console.error('Reject application error:', error.message);
    req.flash('error', 'An error occurred. Please try again.');
    res.redirect('/guidance/applications');
  }
};

// Release certificate
// Release Certificate
export const releaseCertificate = async (req, res) => {
  try {
    console.log('');
    console.log('========================================');
    console.log('🎓 RELEASE CERTIFICATE');
    console.log('========================================');
    console.log('Application ID:', req.params.id);

    // Get application from Firestore
    const app = await FirestoreAdapter.getApplicationById(req.params.id);
    if (!app) {
      return res.redirect('/guidance/applications');
    }

    // Update application status to released
    await FirestoreAdapter.updateApplication(req.params.id, {
      status: 'released',
      releasedAt: new Date().toISOString(),
      releasedBy: `${req.session.user.firstName} ${req.session.user.lastName}`,
      claimStatus: 'unclaimed'
    });

    // Send notification to student that certificate is ready for claim
    await FirestoreAdapter.createNotification({
      userId: app.userId,
      type: 'success',
      title: 'Certificate Ready for Claim',
      message: `🎓 Your Good Moral Certificate (Request #${req.params.id}) is ready for release at the Guidance Office! Please present your Official Receipt to claim it.`,
      applicationId: req.params.id,
      isRead: false
    });

    console.log('✅ Certificate released and student notified');
    req.flash('success', 'Certificate marked as ready for claim. Student has been notified.');
    res.redirect(`/guidance/application/${req.params.id}`);
  } catch (error) {
    console.error('❌ Release certificate error:', error.message);
    req.flash('error', `Error: ${error.message}`);
    res.redirect('/guidance/applications');
  }
};

// Mark as claimed
export const markClaimed = async (req, res) => {
  try {
    const app = await FirestoreAdapter.getApplicationById(req.params.id);
    if (!app) return res.redirect('/guidance/applications');

    await FirestoreAdapter.updateApplication(req.params.id, {
      status: 'claimed',           // ← change status so it shows "Claimed" in the list
      claimStatus: 'claimed',
      claimedAt: new Date().toISOString()
    });

    await FirestoreAdapter.createNotification({
      userId: app.userId,
      type: 'success',
      title: 'Certificate Claimed',
      message: `✅ Your Good Moral Certificate (Request #${req.params.id}) has been successfully claimed. Thank you!`,
      applicationId: req.params.id,
      isRead: false
    });

    req.flash('success', 'Certificate marked as claimed. Student has been notified.');
    res.redirect(`/guidance/application/${req.params.id}`);
  } catch (error) {
    console.error('Mark claimed error:', error.message);
    req.flash('error', 'An error occurred. Please try again.');
    res.redirect(`/guidance/application/${req.params.id}`);
  }
};

// Announcements
export const showAnnouncementForm = async (req, res) => {
  try {
    let announcements = [];
    
    try {
      const allAnnouncements = await FirestoreAdapter.getAllAnnouncements();
      // Filter to only show current counselor's announcements
      announcements = allAnnouncements.filter(a => a.authorId === req.session.user.id);
      console.log(`📢 Show form: Found ${announcements.length} announcements by this counselor`);
    } catch (e) {
      console.error('Error fetching announcements:', e.message);
    }
    
    const { notifications, unreadNotifCount } = await getSidebarNotifs(req.session.user.id);
    res.render('guidance/new-announcement', {
      title: 'New Announcement — Uniguide',
      user: req.session.user,
      announcements,
      notifications, unreadNotifCount
    });
  } catch (error) {
    console.error('Show announcement form error:', error.message);
    const { notifications, unreadNotifCount } = await getSidebarNotifs(req.session.user.id);
    res.render('guidance/new-announcement', {
      title: 'New Announcement — Uniguide',
      user: req.session.user,
      announcements: [],
      notifications, unreadNotifCount,
      error: 'Error loading announcements'
    });
  }
};

export const createAnnouncement = async (req, res) => {
  try {
    const { title, content, type, eventDate } = req.body;
    
    // Create announcement in Firestore
    const announcement = await FirestoreAdapter.createAnnouncement({
      title,
      content,
      type: type || 'general',
      eventDate: eventDate || null,
      authorId: req.session.user.id,
      authorEmail: req.session.user.email,
      isActive: true,
      createdAt: new Date().toISOString()
    });

    // Send notification to all students
    try {
      // Get ALL students (not just those with applications)
      const allStudents = await FirestoreAdapter.getAllUsers({ role: 'student' });
      
      // Send notification to each student
      for (const student of allStudents) {
        await FirestoreAdapter.createNotification({
          userId: student.id,
          type: 'info',
          title: `📢 New Announcement: ${title}`,
          message: content.substring(0, 150) + (content.length > 150 ? '...' : ''),
          announcementId: announcement.id,
          isRead: false
        });
      }
      
      console.log(`📢 Announcement created and ${allStudents.length} notifications sent to all students`);
    } catch (notifErr) {
      console.error('Error sending notifications:', notifErr.message);
      // Don't fail the announcement creation if notifications fail
    }

    // Return JSON response for AJAX
    res.json({
      success: true,
      announcement: {
        id: announcement.id,
        title,
        content,
        type: type || 'general',
        eventDate: eventDate || null,
        isActive: true,
        createdAt: new Date().toISOString()
      }
    });
  } catch (error) {
    console.error('Create announcement error:', error.message);
    res.status(500).json({ success: false, error: error.message });
  }
};

/* =========================================================
   EDIT ANNOUNCEMENT - Show Edit Form
========================================================= */

export const editAnnouncement = async (req, res) => {
  try {
    const announcement = await FirestoreAdapter.getAnnouncementById(req.params.id);
    
    if (!announcement) {
      req.flash('error', 'Announcement not found.');
      return res.redirect('/guidance/announcements/new');
    }

    // Check if user is the author (lenient � allow if no authorId set)
    if (announcement.authorId && announcement.authorId !== req.session.user.id) {
      req.flash('error', 'You can only edit your own announcements.');
      return res.redirect('/guidance/announcements/new');
    }

    res.render('guidance/edit-announcement', {
      title: 'Edit Announcement — UniGuide',
      user: req.session.user,
      announcement
    });
  } catch (error) {
    console.error('Edit announcement error:', error.message);
    req.flash('error', 'An error occurred. Please try again.');
    res.redirect('/guidance/announcements/new');
  }
};

/* =========================================================
   UPDATE ANNOUNCEMENT
========================================================= */

export const updateAnnouncement = async (req, res) => {
  try {
    const { title, content, type, eventDate } = req.body;
    const announcementId = req.params.id;

    // Get the announcement first
    const announcement = await FirestoreAdapter.getAnnouncementById(announcementId);
    
    if (!announcement) {
      req.flash('error', 'Announcement not found.');
      return res.redirect('/guidance/announcements/new');
    }

    // Check if user is the author (lenient � allow if no authorId set)
    if (announcement.authorId && announcement.authorId !== req.session.user.id) {
      req.flash('error', 'You can only edit your own announcements.');
      return res.redirect('/guidance/announcements/new');
    }

    // Update announcement in Firestore
    await FirestoreAdapter.updateAnnouncement(announcementId, {
      title,
      content,
      type: type || 'general',
      eventDate: eventDate || null,
      updatedAt: new Date().toISOString()
    });

    // Send update notification to all students
    try {
      const allStudents = await FirestoreAdapter.getAllUsers({ role: 'student' });
      
      for (const student of allStudents) {
        await FirestoreAdapter.createNotification({
          userId: student.id,
          type: 'info',
          title: `📝 Updated Announcement: ${title}`,
          message: `The announcement has been updated. ${content.substring(0, 100)}${content.length > 100 ? '...' : ''}`,
          announcementId: announcementId,
          isRead: false
        });
      }
      
      console.log(`📝 Announcement updated and ${allStudents.length} update notifications sent`);
    } catch (notifErr) {
      console.error('Error sending update notifications:', notifErr.message);
    }

    req.flash('success', 'Announcement updated and students have been notified.');
    res.redirect('/guidance/announcements/new');
  } catch (error) {
    console.error('Update announcement error:', error.message);
    req.flash('error', 'An error occurred. Please try again.');
    res.redirect('/guidance/announcements/new');
  }
};;

export const deleteAnnouncement = async (req, res) => {
  try {
    const announcementId = req.params.id;
    
    // Get the announcement first
    const announcement = await FirestoreAdapter.getAnnouncementById(announcementId);
    
    if (!announcement) {
      req.flash('error', 'Announcement not found.');
      return res.redirect('/guidance/announcements/new');
    }

    // Check if user is the author (lenient � allow if no authorId set)
    if (announcement.authorId && announcement.authorId !== req.session.user.id) {
      req.flash('error', 'You can only delete your own announcements.');
      return res.redirect('/guidance/announcements/new');
    }

    // Soft delete by marking as inactive
    await FirestoreAdapter.updateAnnouncement(announcementId, {
      isActive: false,
      deletedAt: new Date().toISOString()
    });

    req.flash('success', 'Announcement deleted.');
    res.redirect('/guidance/announcements/new');
  } catch (error) {
    console.error('Delete announcement error:', error.message);
    req.flash('error', 'An error occurred. Please try again.');
    res.redirect('/guidance/announcements/new');
  }
};;

// User management
export const manageUsers = async (req, res) => {
  try {
    let users = [];
    if (User) {
      users = await User.findAll({ order: [['role', 'ASC'], ['createdAt', 'DESC']] });
    }
    const { notifications, unreadNotifCount } = await getSidebarNotifs(req.session.user.id);
    res.render('guidance/users', {
      title: 'Manage Users — GuidanceConnect',
      user: req.session.user,
      users,
      notifications, unreadNotifCount,
      testMode: false
    });
  } catch (error) {
    console.error('Manage users error:', error.message);
    const { notifications, unreadNotifCount } = await getSidebarNotifs(req.session.user.id);
    res.render('guidance/users', {
      title: 'Manage Users — GuidanceConnect',
      user: req.session.user,
      users: [],
      notifications, unreadNotifCount,
      testMode: false
    });
  }
};

export const createStaffAccount = async (req, res) => {
  try {
    const bcrypt = await import('bcrypt');
    const { firstName, lastName, email, password, role, customRole, staffId } = req.body;

    // Use custom role if "Other" was selected
    const finalRole = role === '__custom__' ? (customRole || 'staff') : role;

    const existing = await FirestoreAdapter.findUserByEmail(email);
    if (existing) {
      req.flash('error', 'Email already exists.');
      return res.redirect('/guidance/users');
    }

    const hashed = await bcrypt.default.hash(password, 10);
    await FirestoreAdapter.createUser({
      firstName, lastName, email,
      password: hashed,
      role: finalRole,
      staffId: staffId || null,
      authMethod: 'local',
      isApproved: true
    });

    req.flash('success', `${finalRole.charAt(0).toUpperCase() + finalRole.slice(1)} account created.`);
    res.redirect('/guidance/users');
  } catch (error) {
    console.error('Create staff account error:', error.message);
    req.flash('error', 'An error occurred. Please try again.');
    res.redirect('/guidance/users');
  }
};

// Appointments management
export const manageAppointments = async (req, res) => {
  try {
    let appointments = [];
    let timeSlots    = [];
    let mlStats      = { trained: false, totalSamples: 0 };
    let cancelledLog = [];

    // Fetch from Firestore
    try {
      appointments = await FirestoreAdapter.getAppointmentRequests({ status: 'pending' }) || [];
      const approvedAppts = await FirestoreAdapter.getAppointmentRequests({ status: 'approved' }) || [];
      appointments = [...appointments, ...approvedAppts];
      console.log(`📅 Guidance appointments: Found ${appointments.length} pending+approved appointment requests`);

      // Enrich each appointment with student name (use stored name first, fallback to lookup)
      appointments = await Promise.all(appointments.map(async (appt) => {
        // If name already stored in appointment record, use it
        if (appt.firstName || appt.lastName) return appt;
        // Otherwise look up from users collection with timeout
        try {
          const timeout = new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), 3000));
          const student = await Promise.race([FirestoreAdapter.findUserById(appt.userId), timeout]);
          return {
            ...appt,
            firstName: student?.firstName || 'Unknown',
            lastName: student?.lastName || 'Student',
            email: student?.email || ''
          };
        } catch {
          return { ...appt, firstName: 'Unknown', lastName: 'Student' };
        }
      }));

      timeSlots = await FirestoreAdapter.getCollectionData('timeSlots') || [];
      console.log(`⏰ Time slots: Found ${timeSlots.length} time slots`);

      // ── Fetch recently cancelled appointments (for activity log) ──
      try {
        const recentCancelled = await FirestoreAdapter.getAppointmentRequests({ status: 'cancelled' }).catch(() => []);
        cancelledLog = recentCancelled
          .sort((a, b) => new Date(b.cancelledAt || b.updatedAt || b.createdAt) - new Date(a.cancelledAt || a.updatedAt || a.createdAt))
          .slice(0, 10);
        console.log(`📋 Cancelled log: ${cancelledLog.length} recent cancellations`);
      } catch (e) {
        console.error('Error fetching cancelled log:', e.message);
      }

      // ── ML: Train / retrain model on historical data ─────────────────────
      try {
        if (isModelStale()) {
          // Fetch ALL historical appointments (including done/cancelled) for training
          const historicalDone      = await FirestoreAdapter.getAppointmentRequests({ status: 'done'      }) || [];
          const historicalCancelled = await FirestoreAdapter.getAppointmentRequests({ status: 'cancelled' }) || [];
          const trainingData        = [...historicalDone, ...historicalCancelled, ...appointments];
          trainModel(trainingData);
          console.log(`🤖 ML model (re)trained on ${trainingData.length} records`);
        }

        // Build per-student history for predictions
        const histDone      = await FirestoreAdapter.getAppointmentRequests({ status: 'done'      }).catch(() => []);
        const histCancelled = await FirestoreAdapter.getAppointmentRequests({ status: 'cancelled' }).catch(() => []);
        const allHistory    = [...histDone, ...histCancelled, ...appointments];

        // Per-student cancel rate
        const studentHistoryMap = {};
        for (const a of allHistory) {
          if (!a.userId) continue;
          if (!studentHistoryMap[a.userId]) studentHistoryMap[a.userId] = { total: 0, cancelled: 0 };
          if (a.status === 'cancelled') studentHistoryMap[a.userId].cancelled++;
          if (a.status === 'done' || a.status === 'approved' || a.status === 'cancelled') {
            studentHistoryMap[a.userId].total++;
          }
        }
        for (const uid of Object.keys(studentHistoryMap)) {
          const h = studentHistoryMap[uid];
          h.cancelRate = h.total > 0 ? h.cancelled / h.total : 0;
        }

        // Attach ML prediction + priority score to each active appointment
        appointments = appointments.map(appt => {
          const history    = studentHistoryMap[appt.userId] || { cancelRate: 0, total: 0 };
          const prediction = predictNoShow(appt, history);
          return { ...appt, mlPrediction: prediction };
        });

        // ── Sort by ML Priority Queue ──────────────────────────────
        // Assigns priorityScore, priorityLabel, priorityRank, queuePosition
        appointments = sortByPriority(appointments, studentHistoryMap);

        mlStats = getModelStats();
        console.log(`✅ ML predictions attached to ${appointments.length} appointments`);
      } catch (mlErr) {
        console.error('⚠️ ML prediction error (non-fatal):', mlErr.message);
      }

    } catch (e) {
      console.error('Error fetching appointments/timeSlots from Firestore:', e.message);
    }

    const { notifications, unreadNotifCount } = await getSidebarNotifs(req.session.user.id);
    res.render('guidance/appointments', {
      title: 'Appointments & Time Slots — Uniguide',
      user: req.session.user,
      appointments,
      timeSlots,
      mlStats,
      cancelledLog,
      notifications, unreadNotifCount
    });
  } catch (error) {
    console.error('Manage appointments error:', error.message);
    const { notifications, unreadNotifCount } = await getSidebarNotifs(req.session.user.id);
    res.render('guidance/appointments', {
      title: 'Appointments & Time Slots — Uniguide',
      user: req.session.user,
      appointments: [],
      timeSlots: [],
      mlStats: { trained: false, totalSamples: 0 },
      cancelledLog: [],
      notifications, unreadNotifCount,
      error: 'Error loading appointments'
    });
  }
};

export const updateAppointment = async (req, res) => {
  try {
    const { status, cancelReason } = req.body;
    const appt = await FirestoreAdapter.getCollectionData('appointmentRequests')
      .then(list => list.find(a => a.id === req.params.id));
    if (!appt) return res.redirect('/guidance/appointments');

    await FirestoreAdapter.updateAppointmentRequest(req.params.id, {
      status,
      cancelReason: cancelReason || null
    });

    // Build notification message — include ML-assigned schedule if available
    const scheduleInfo = (status === 'approved' && appt.assignedDate && appt.assignedTime)
      ? `\n📅 Date: ${appt.assignedDate}\n⏰ Time: ${appt.assignedTime}`
      : (status === 'approved' && appt.date && appt.timeSlot)
      ? `\n📅 Date: ${appt.date}\n⏰ Time: ${appt.timeSlot}`
      : '';

    const riskNote = (status === 'approved' && appt.mlRiskLevel === 'HIGH')
      ? `\n⚠️ Note: Our smart system flagged this appointment as high-risk. Please follow up if no-show.`
      : '';

    const messages = {
      approved:  `✅ Your appointment for "${appt.purpose}" has been confirmed by the guidance counselor.${scheduleInfo}${riskNote}`,
      cancelled: `❌ Your appointment was cancelled. Reason: ${cancelReason || 'N/A'}`,
      done:      '✓ Your appointment has been marked as completed. Thank you for attending!',
    };
    if (messages[status]) {
      await FirestoreAdapter.createNotification({
        userId: appt.userId,
        role:   'student',
        type:   status === 'cancelled' ? 'danger' : 'success',
        title:  'Appointment Update',
        message: messages[status],
        isRead: false
      });
    }

    // ── 🔄 Smart Waitlist & Gap Filling ─────────────────────────
    // When an appointment is cancelled, auto-fill the freed slot
    // with the best-matched pending (waitlisted) student.
    if (status === 'cancelled' && appt.date && appt.timeSlot) {
      try {
        const freedSlot = {
          date:          appt.date,
          timeSlot:      appt.timeSlot,
          assignedSlotId: appt.assignedSlotId || null
        };

        // Get all pending appointments (the waitlist)
        const allAppointments = await FirestoreAdapter.getCollectionData('appointmentRequests');
        const pending = allAppointments.filter(a => a.status === 'pending');

        if (pending.length > 0) {
          const match = findBestWaitlistMatch(freedSlot, pending);

          if (match) {
            const { appointment: waitlisted, reason, confidence } = match;

            // Auto-assign the freed slot to the best-matched student
            await FirestoreAdapter.updateAppointmentRequest(waitlisted.id, {
              status:         'approved',
              date:           freedSlot.date,
              timeSlot:       freedSlot.timeSlot,
              assignedSlotId: freedSlot.assignedSlotId,
              mlAssigned:     true,
              mlReason:       `🔄 Auto-filled from cancelled slot. ${reason}`,
              mlConfidence:   confidence
            });

            // Notify the waitlisted student
            await FirestoreAdapter.createNotification({
              userId: waitlisted.userId,
              type:   'success',
              title:  '🎉 Appointment Slot Available!',
              message: `A slot opened up and you've been automatically assigned!\n📅 Date: ${freedSlot.date}\n⏰ Time: ${freedSlot.timeSlot}\n📌 Purpose: ${waitlisted.purpose}\n\n${reason}`,
              appointmentId: waitlisted.id,
              isRead: false
            });

            console.log(`✅ Waitlist filled: "${waitlisted.purpose}" assigned to ${waitlisted.firstName} ${waitlisted.lastName} → ${freedSlot.date} ${freedSlot.timeSlot}`);
          }
        }
      } catch (waitlistErr) {
        console.error('⚠️ Waitlist fill failed (non-critical):', waitlistErr.message);
      }
    }
    // ────────────────────────────────────────────────────────────

    req.flash('success', `Appointment ${status}.`);
    res.redirect('/guidance/appointments');
  } catch (error) {
    console.error('Update appointment error:', error.message);
    req.flash('error', 'An error occurred. Please try again.');
    res.redirect('/guidance/appointments');
  }
};

// Reschedule appointment
export const rescheduleAppointment = async (req, res) => {
  try {
    const { newDate, newTimeSlot } = req.body;
    const appt = await FirestoreAdapter.getCollectionData('appointmentRequests')
      .then(list => list.find(a => a.id === req.params.id));
    if (!appt) return res.redirect('/guidance/appointments');

    const oldDate = appt.date;
    const oldTimeSlot = appt.timeSlot;

    await FirestoreAdapter.updateAppointmentRequest(req.params.id, {
      date: newDate,
      timeSlot: newTimeSlot,
      status: 'approved'
    });

    await FirestoreAdapter.createNotification({
      userId: appt.userId,
      type: 'warning',
      title: 'Appointment Rescheduled',
      message: `📅 Your appointment has been rescheduled.\nOld: ${oldDate} at ${oldTimeSlot}\nNew: ${newDate} at ${newTimeSlot}`,
      isRead: false
    });

    req.flash('success', `Appointment rescheduled to ${newDate} at ${newTimeSlot}. Student has been notified.`);
    res.redirect('/guidance/appointments');
  } catch (error) {
    console.error('Reschedule appointment error:', error.message);
    req.flash('error', 'An error occurred. Please try again.');
    res.redirect('/guidance/appointments');
  }
};

// Delete appointment record (guidance only)
export const deleteAppointment = async (req, res) => {
  try {
    const apptId = req.params.id;

    // Get the appointment first to notify student
    const all  = await FirestoreAdapter.getCollectionData('appointmentRequests');
    const appt = all.find(a => a.id === apptId);

    if (!appt) {
      req.flash('error', 'Appointment not found.');
      return res.redirect('/guidance/appointments');
    }

    // Delete from Firestore
    await FirestoreAdapter.deleteDocument('appointmentRequests', apptId);

    // Notify the student
    if (appt.userId) {
      await FirestoreAdapter.createNotification({
        userId:  appt.userId,
        role:    'student',
        type:    'danger',
        title:   '🗑️ Appointment Record Deleted',
        message: `Your appointment record for "${appt.purpose}" has been removed by the guidance office.`,
        isRead:  false,
      }).catch(() => {});
    }

    console.log(`🗑️ Appointment deleted: ${appt.firstName} ${appt.lastName} — ${appt.purpose}`);
    req.flash('success', `Appointment record for ${appt.firstName} ${appt.lastName} deleted.`);
    res.redirect('/guidance/appointments');
  } catch (err) {
    console.error('Delete appointment error:', err.message);
    req.flash('error', 'Failed to delete appointment.');
    res.redirect('/guidance/appointments');
  }
};

// Notifications page
// View Notifications
export const viewNotifications = async (req, res) => {
  try {
    let allNotifications = [];
    let unreadCount = 0;

    try {
      // Get notifications from Firestore
      allNotifications = await FirestoreAdapter.getUserNotifications(req.session.user.id);

      // Count unread BEFORE marking as read
      unreadCount = allNotifications.filter(n => !n.isRead).length;

      // Mark all as read
      for (const notif of allNotifications) {
        if (!notif.isRead) {
          await FirestoreAdapter.markNotificationAsRead(notif.id);
        }
      }

      console.log(`📬 Loaded ${allNotifications.length} notifications (${unreadCount} unread) for guidance`);
    } catch (e) {
      console.error('Error fetching notifications:', e.message);
    }

    const { notifications, unreadNotifCount } = await getSidebarNotifs(req.session.user.id);
    res.render('guidance/notifications', {
      title: 'Notifications — UniGuide',
      user: req.session.user,
      allNotifications,
      unreadCount,
      notifications,
      unreadNotifCount
    });
  } catch (error) {
    console.error('View notifications error:', error.message);
    const { notifications, unreadNotifCount } = await getSidebarNotifs(req.session.user.id);
    res.render('guidance/notifications', {
      title: 'Notifications — UniGuide',
      user: req.session.user,
      allNotifications: [],
      unreadCount: 0,
      notifications,
      unreadNotifCount,
    });
  }
};

export const markNotificationsRead = async (req, res) => {
  try {
    const notifications = await FirestoreAdapter.getUserNotifications(req.session.user.id);
    for (const notif of notifications) {
      if (!notif.isRead) {
        await FirestoreAdapter.markNotificationAsRead(notif.id);
      }
    }
    // If called via AJAX return JSON, otherwise redirect
    if (req.headers.accept && req.headers.accept.includes('application/json')) {
      return res.json({ ok: true });
    }
    res.redirect('/guidance/notifications');
  } catch (error) {
    console.error('Mark notifications read error:', error.message);
    if (req.headers.accept && req.headers.accept.includes('application/json')) {
      return res.json({ ok: false });
    }
    res.redirect('/guidance/notifications');
  }
};

// Reports
export const reports = async (req, res) => {
  try {
    const { type = 'monthly', month, year } = req.query;
    const now = new Date();
    const selectedYear  = parseInt(year)  || now.getFullYear();
    const selectedMonth = parseInt(month) || (now.getMonth() + 1);

    // Fetch all applications from Firestore
    let allApplications = await FirestoreAdapter.getAllApplications();

    let applications = [];

    if (type === 'daily') {
      // Today in PH time
      const todayPH = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Manila' }); // YYYY-MM-DD
      applications = allApplications.filter(a => {
        if (!a.createdAt) return false;
        // Handle both plain date string and ISO
        const appDate = typeof a.createdAt === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(a.createdAt)
          ? a.createdAt
          : new Date(a.createdAt).toLocaleDateString('en-CA', { timeZone: 'Asia/Manila' });
        return appDate === todayPH;
      });
    } else if (type === 'monthly') {
      applications = allApplications.filter(a => {
        if (!a.createdAt) return false;
        let d;
        if (typeof a.createdAt === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(a.createdAt)) {
          const [y, m] = a.createdAt.split('-');
          return parseInt(y) === selectedYear && parseInt(m) === selectedMonth;
        }
        d = new Date(a.createdAt);
        const phDate = new Date(d.toLocaleString('en-US', { timeZone: 'Asia/Manila' }));
        return phDate.getFullYear() === selectedYear && (phDate.getMonth() + 1) === selectedMonth;
      });
    } else {
      // All time
      applications = allApplications;
    }

    // Sort by createdAt descending
    applications.sort((a, b) => new Date(b.createdAt || 0) - new Date(a.createdAt || 0));

    const releasedCount  = applications.filter(a => ['released','claimed'].includes(a.status)).length;
    const rejectedCount  = applications.filter(a => a.status === 'rejected').length;

    const { notifications, unreadNotifCount } = await getSidebarNotifs(req.session.user.id);
    res.render('guidance/reports', {
      title: 'Reports — UniGuide',
      user: req.session.user,
      applications,
      totalRequests: applications.length,
      releasedCount,
      rejectedCount,
      reportType: type, selectedYear, selectedMonth,
      notifications, unreadNotifCount
    });
  } catch (error) {
    console.error('Reports error:', error.message);
    const { notifications, unreadNotifCount } = await getSidebarNotifs(req.session.user.id);
    res.render('guidance/reports', {
      title: 'Reports — UniGuide',
      user: req.session.user,
      applications: [], totalRequests: 0, releasedCount: 0, rejectedCount: 0,
      reportType: 'monthly', selectedYear: new Date().getFullYear(), selectedMonth: new Date().getMonth() + 1,
      notifications, unreadNotifCount
    });
  }
};


// Student Profiling - List all students
export const studentProfiling = async (req, res) => {
  try {
    const { search, status } = req.query;
    const { notifications, unreadNotifCount } = await getSidebarNotifs(req.session.user.id);
    
    // Get all applications from Firestore to build student list
    const applications = await FirestoreAdapter.getAllApplications();
    console.log(`📚 Student Profiling: Found ${applications.length} total applications`);
    
    let students = [];
    const seenStudents = new Set();
    
    // Group applications by userId
    for (const app of applications) {
      if (seenStudents.has(app.userId)) continue;
      seenStudents.add(app.userId);
      
      const student = {
        id: app.userId,
        firstName: app.givenName || '',
        lastName: app.surname || '',
        email: app.email || '',
        studentId: app.studentId || '',
        course: app.course || '',
        yearLevel: app.yearLevel || '',
        section: app.section || '',
        contactNo: app.contactNumber || '',
        enrollmentStatus: app.enrollmentStatus || '',
        status: app.status || 'pending',
        profile: null
      };
      // Apply status filter
      if (status && student.status !== status) {
        console.log(`  ⏭️ Skipped ${student.firstName} ${student.lastName} - status ${student.status} != ${status}`);
        continue;
      }
      
      // Apply search filter
      let matchesSearch = true;
      if (search) {
        const searchLower = search.toLowerCase();
        matchesSearch = 
          student.firstName.toLowerCase().includes(searchLower) ||
          student.lastName.toLowerCase().includes(searchLower) ||
          student.studentId.toLowerCase().includes(searchLower) ||
          student.course.toLowerCase().includes(searchLower);
      }
      
      if (matchesSearch) {
        console.log(`  ✓ Added ${student.firstName} ${student.lastName} - status: ${student.status}`);
        students.push(student);
      }
    }
    
    // Sort by lastName, firstName
    students.sort((a, b) => {
      if (a.lastName !== b.lastName) return a.lastName.localeCompare(b.lastName);
      return a.firstName.localeCompare(b.firstName);
    });

    // ── Enrich with latest user profile data ──────────────────
    // Student may have updated their profile — override app fields with user doc values
    try {
      const userIds = students.map(s => s.id).filter(Boolean);
      const userDocs = await Promise.all(
        userIds.map(id => FirestoreAdapter.findUserById(id).catch(() => null))
      );
      userDocs.forEach((userDoc, i) => {
        if (!userDoc) return;
        const s = students[i];
        // Use user doc values if present, fallback to application values
        s.firstName  = userDoc.firstName  || s.firstName;
        s.lastName   = userDoc.lastName   || s.lastName;
        s.email      = userDoc.email      || s.email;
        s.course     = userDoc.course     || s.course;
        s.yearLevel  = userDoc.yearLevel  || s.yearLevel;
        s.section    = userDoc.section    || s.section;
        s.contactNo  = userDoc.contactNo  || userDoc.contactNumber || s.contactNo;
        s.studentId  = userDoc.studentId  || s.studentId;
        s.avatar     = userDoc.avatar     || userDoc.profileImage  || null;
      });
    } catch (enrichErr) {
      console.error('⚠️ Profile enrich failed (non-critical):', enrichErr.message);
    }
    // ──────────────────────────────────────────────────────────
    
    console.log(`📊 Student Profiling: Showing ${students.length} students after filters`);
    
    res.render('guidance/profiling', {
      title: 'Student Profiling — Uniguide',
      user: req.session.user,
      students,
      searchQuery: search || '',
      filterStatus: status || '',
      notifications, unreadNotifCount
    });
  } catch (error) {
    console.error('Student profiling error:', error.message);
    const { notifications, unreadNotifCount } = await getSidebarNotifs(req.session.user.id);
    res.render('guidance/profiling', {
      title: 'Student Profiling — Uniguide',
      user: req.session.user,
      students: [],
      searchQuery: '',
      filterStatus: '',
      notifications, unreadNotifCount,
      error: 'Error loading students'
    });
  }
};

// View single student profile
export const viewStudentProfile = async (req, res) => {
  try {
    const { notifications, unreadNotifCount } = await getSidebarNotifs(req.session.user.id);
    
    // Get student user record from Firestore (has avatar, contact info, etc.)
    const userRecord = await FirestoreAdapter.findUserById(req.params.id).catch(() => null);

    // Get student's applications
    const applications = await FirestoreAdapter.getAllApplications();
    const studentApps = applications.filter(app => app.userId === req.params.id);
    
    // Get counseling sessions from Firestore
    let sessions = [];
    try {
      sessions = await FirestoreAdapter.getCounselingSessionsByUser(req.params.id);
    } catch (e) {
      console.error('Error fetching sessions:', e.message);
    }

    // Build student object — prefer user record data, fall back to application data
    const appData = studentApps[0] || {};
    const student = {
      id:               req.params.id,
      firstName:        userRecord?.firstName  || appData.givenName  || '',
      lastName:         userRecord?.lastName   || appData.surname    || '',
      email:            userRecord?.email      || appData.email      || '',
      studentId:        userRecord?.studentId  || appData.studentId  || '',
      course:           userRecord?.course     || appData.course     || '',
      yearLevel:        userRecord?.yearLevel  || appData.yearLevel  || '',
      section:          userRecord?.section    || appData.section    || '',
      contactNo:        userRecord?.contactNo  || userRecord?.contactNumber || appData.contactNumber || '',
      enrollmentStatus: userRecord?.enrollmentStatus || appData.enrollmentStatus || '',
      // Profile picture — stored as base64 data URI in users collection
      avatar:           userRecord?.avatar     || userRecord?.profileImage || null,
      // Extra profile fields
      birthdate:        userRecord?.birthdate  || '',
      address:          userRecord?.address    || '',
      guardianName:     userRecord?.guardianName    || '',
      guardianContact:  userRecord?.guardianContact || '',
      emergencyContact: userRecord?.emergencyContact || '',
      previousSchool:   userRecord?.previousSchool  || '',
      scholarshipInfo:  userRecord?.scholarshipInfo || '',
      applications: studentApps
    };

    if (!userRecord && studentApps.length === 0) {
      req.flash('error', 'Student not found.');
      return res.redirect('/guidance/profiling');
    }

    res.render('guidance/student-profile', {
      title: `${student.firstName} ${student.lastName} — Student Profile`,
      user: req.session.user,
      student,
      sessions,
      applications: studentApps,
      notifications, unreadNotifCount
    });
  } catch (error) {
    console.error('View student profile error:', error.message);
    const { notifications, unreadNotifCount } = await getSidebarNotifs(req.session.user.id);
    res.render('guidance/student-profile', {
      title: 'Student Profile — UniGuide',
      user: req.session.user,
      student: null,
      applications: [],
      notifications, unreadNotifCount,
      error: 'Error loading student profile'
    });
  }
};

// Update student profile
export const updateStudentProfile = async (req, res) => {
  try {    const { 
      birthdate, address, guardianName, guardianContact, emergencyContact,
      previousSchool, scholarshipInfo, behavioralNotes, caseType, riskLevel, remarks
    } = req.body;
    
    // Use Firestore to update student profile data
    const updates = {};
    if (birthdate)        updates.birthdate        = birthdate;
    if (address)          updates.address          = address;
    if (guardianName)     updates.guardianName     = guardianName;
    if (guardianContact)  updates.guardianContact  = guardianContact;
    if (emergencyContact) updates.emergencyContact = emergencyContact;
    if (previousSchool)   updates.previousSchool   = previousSchool;
    if (scholarshipInfo)  updates.scholarshipInfo  = scholarshipInfo;
    if (behavioralNotes)  updates.behavioralNotes  = behavioralNotes;
    if (caseType)         updates.caseType         = caseType;
    if (riskLevel)        updates.riskLevel        = riskLevel;
    if (remarks)          updates.remarks          = remarks;

    // Save to Firestore users collection
    await FirestoreAdapter.updateUser(req.params.id, updates);
    
    req.flash('success', 'Student profile updated successfully.');
    res.redirect(`/guidance/profiling/student/${req.params.id}`);
  } catch (error) {
    console.error('Update student profile error:', error.message);
    req.flash('error', 'An error occurred. Please try again.');
    res.redirect(`/guidance/profiling/student/${req.params.id}`);
  }
};

// Add counseling session
export const addCounselingSession = async (req, res) => {
  try {    const { sessionDate, duration, sessionType, topic, notes, actionPlan, followUpDate, status } = req.body;
    
    // Save counseling session to Firestore
    await FirestoreAdapter.createCounselingSession({
      studentId: req.params.id,
      counselorId: req.session.user.id,
      counselor: {
        firstName: req.session.user.firstName,
        lastName: req.session.user.lastName
      },
      sessionDate: sessionDate || new Date().toISOString(),
      duration: duration || null,
      sessionType: sessionType || 'individual',
      topic: topic || '',
      notes: notes || '',
      actionPlan: actionPlan || '',
      followUpDate: followUpDate || null,
      status: status || 'completed'
    });

    req.flash('success', 'Counseling session recorded.');
    res.redirect(`/guidance/profiling/student/${req.params.id}`);
  } catch (error) {
    console.error('Add counseling session error:', error.message);
    req.flash('error', 'An error occurred. Please try again.');
    res.redirect(`/guidance/profiling/student/${req.params.id}`);
  }
};

// ── Time Slot Management (Auto-scheduling) ──────────────────────

// View and manage available time slots
export const manageTimeSlots = async (req, res) => {
  try {
    let timeSlots = [];
    if (TimeSlot) {
      timeSlots = await TimeSlot.findAll({
        include: [{ model: User, as: 'counselor' }],
        order: [['date', 'ASC'], ['timeSlot', 'ASC']]
      });
    }
    const { notifications, unreadNotifCount } = await getSidebarNotifs(req.session.user.id);
    res.render('guidance/time-slots', {
      title: 'Manage Time Slots — UniGuide',
      user: req.session.user,
      timeSlots,
      notifications, unreadNotifCount,
      testMode: !TimeSlot
    });
  } catch (error) {
    console.error('Manage time slots error:', error.message);
    const { notifications, unreadNotifCount } = await getSidebarNotifs(req.session.user.id);
    res.render('guidance/time-slots', {
      title: 'Manage Time Slots — UniGuide',
      user: req.session.user,
      timeSlots: [],
      notifications, unreadNotifCount,
      testMode: false
    });
  }
};

// Create new time slots
export const createTimeSlots = async (req, res) => {
  try {
    const { weekdays, weeksAhead, timeSlots, maxSlots, notes, purpose } = req.body;

    // Normalize inputs
    const slotArray      = Array.isArray(timeSlots) ? timeSlots : (timeSlots ? [timeSlots] : []);
    const weekdayArray   = Array.isArray(weekdays)  ? weekdays  : (weekdays  ? [weekdays]  : []);
    const maxSlotsPerTime = parseInt(maxSlots) || 1;
    const slotPurpose    = purpose || 'All';
    const numWeeks       = Math.min(parseInt(weeksAhead) || 2, 4); // cap at 4 weeks

    if (slotArray.length === 0 || weekdayArray.length === 0) {
      req.flash('error', 'Please select at least one day and one time slot.');
      return res.redirect('/guidance/appointments');
    }

    // ── Generate all dates for the selected weekdays over numWeeks ──
    const dateArray = [];
    const today = new Date();
    today.setHours(0, 0, 0, 0);

    for (let w = 0; w < numWeeks; w++) {
      for (let d = 0; d < 7; d++) {
        const candidate = new Date(today);
        candidate.setDate(today.getDate() + w * 7 + d);
        // getDay(): 0=Sun,1=Mon,...,5=Fri,6=Sat
        const dow = candidate.getDay().toString();
        if (weekdayArray.includes(dow) && candidate >= today) {
          // Format as YYYY-MM-DD
          const yyyy = candidate.getFullYear();
          const mm   = String(candidate.getMonth() + 1).padStart(2, '0');
          const dd   = String(candidate.getDate()).padStart(2, '0');
          dateArray.push(`${yyyy}-${mm}-${dd}`);
        }
      }
    }

    console.log(`📅 Weekly schedule: ${weekdayArray.length} days/week × ${numWeeks} weeks = ${dateArray.length} dates × ${slotArray.length} times`);
    console.log(`   Dates: ${dateArray.join(', ')}`);
    console.log(`   Purpose: ${slotPurpose}`)
    
    // Create time slots in Firestore
    const createdSlots = [];
    for (const date of dateArray) {
      for (const time of slotArray) {
        try {
          const timeSlotData = {
            counselorId: req.session.user.id,
            counselorName: 'Dr. Dionisio E. Briñosa, Ed.D',
            date,
            time,
            purpose: slotPurpose,
            maxSlots: maxSlotsPerTime,
            bookedCount: 0,
            isAvailable: true,
            notes: notes || '',
            createdAt: new Date().toISOString()
          };
          
          const slot = await FirestoreAdapter.createTimeSlot(timeSlotData);
          createdSlots.push(slot);
          console.log(`  ✓ Created slot: ${date} @ ${time}`);
        } catch (slotErr) {
          console.error(`  ✗ Failed to create slot ${date} @ ${time}:`, slotErr.message);
        }
      }
    }

    // AUTO-MATCH: Find pending appointments and assign using ML-aware matching
    let assignedCount = 0;
    if (createdSlots.length > 0) {
      try {
        const pendingRequests = await FirestoreAdapter.getAppointmentRequests({ status: 'pending' });
        console.log(`🔍 Found ${pendingRequests.length} pending appointment requests`);

        // Purpose matching groups — same as ML categories
        const HIGH_RISK  = ['counseling session','personal concern','mental health','family concern','crisis intervention'];
        const MID_RISK   = ['academic concern','career counseling','scholarship concern','behavioral concern'];
        const LOW_RISK   = ['consultation','general inquiry'];

        function purposeMatches(slotPurpose, apptPurpose) {
          if (!apptPurpose) return false;
          const sp = slotPurpose.toLowerCase();
          const ap = apptPurpose.toLowerCase();

          // All/General slot → accepts any purpose
          if (sp === 'all' || sp === 'general') return true;

          // Exact match
          if (ap.includes(sp) || sp.includes(ap)) return true;

          // Category-level match — if slot is in same risk category, accept
          const slotInHigh = HIGH_RISK.some(p => sp.includes(p));
          const slotInMid  = MID_RISK.some(p => sp.includes(p));
          const slotInLow  = LOW_RISK.some(p => sp.includes(p));

          const apptInHigh = HIGH_RISK.some(p => ap.includes(p));
          const apptInMid  = MID_RISK.some(p => ap.includes(p));
          const apptInLow  = LOW_RISK.some(p => ap.includes(p));

          if (slotInHigh && apptInHigh) return true;
          if (slotInMid  && apptInMid)  return true;
          if (slotInLow  && apptInLow)  return true;

          return false;
        }

        for (const slot of createdSlots) {
          if (slot.bookedCount >= slot.maxSlots) continue;

          const matchingRequests = pendingRequests.filter(r =>
            purposeMatches(slotPurpose, r.purpose)
          );

          console.log(`  🎯 Slot ${slot.date} ${slot.time}: ${matchingRequests.length} matching requests`);

          const slotsAvailable = slot.maxSlots - (slot.bookedCount || 0);
          const toAssign = matchingRequests.slice(0, slotsAvailable);

          for (const apptRequest of toAssign) {
            try {
              await FirestoreAdapter.updateAppointmentRequest(apptRequest.id, {
                status:         'approved',
                assignedDate:   slot.date,
                date:           slot.date,
                assignedTime:   slot.time,
                timeSlot:       slot.time,
                assignedSlotId: slot.id,
                counselorId:    slot.counselorId,
                counselorName:  slot.counselorName,
                mlAssigned:     true,
                mlReason:       `Auto-assigned to ${slot.purpose} slot on ${slot.date} at ${slot.time}`
              });

              await FirestoreAdapter.createNotification({
                userId:        apptRequest.userId,
                role:          'student',
                type:          'success',
                title:         '✅ Appointment Scheduled!',
                message:       `Your appointment (${apptRequest.purpose}) is confirmed!\n📅 Date: ${slot.date}\n⏰ Time: ${slot.time}\n👤 Counselor: ${slot.counselorName || 'Guidance Counselor'}`,
                appointmentId: apptRequest.id,
                isRead:        false
              });

              console.log(`    ✓ Assigned "${apptRequest.purpose}" → ${slot.date} ${slot.time}`);
              assignedCount++;

              // Remove so same request isn't assigned twice
              const idx = matchingRequests.indexOf(apptRequest);
              if (idx > -1) matchingRequests.splice(idx, 1);
            } catch (assignErr) {
              console.error(`    ✗ Failed to assign:`, assignErr.message);
            }
          }
        }
      } catch (matchErr) {
        console.error('Error during auto-matching:', matchErr.message);
      }
    }

    const message = `✅ Created ${createdSlots.length} time slot(s) across ${dateArray.length} day(s) for "${slotPurpose}". ${assignedCount} student(s) auto-assigned and notified.`;
    req.flash('success', message);
    console.log(`\n${message}\n`);
    res.redirect('/guidance/appointments');
    
  } catch (err) {
    console.error('Create time slots error:', err.message);
    req.flash('error', `Failed: ${err.message}`);
    res.redirect('/guidance/appointments');
  }
};

// Delete time slot
export const deleteTimeSlot = async (req, res) => {
  try {
    const slotId = req.params.id;

    // Fetch the slot from Firestore
    const slots = await FirestoreAdapter.getCollectionData('timeSlots');
    const slot = slots.find(s => s.id === slotId);

    if (!slot) {
      req.flash('error', 'Time slot not found.');
      return res.redirect('/guidance/appointments');
    }

    // Check if any approved appointments are using this slot
    const allAppointments = await FirestoreAdapter.getCollectionData('appointmentRequests');
    const linked = allAppointments.filter(a => a.assignedSlotId === slotId && a.status === 'approved');
    if (linked.length > 0) {
      req.flash('error', 'Cannot delete a time slot that has approved appointments.');
      return res.redirect('/guidance/appointments');
    }

    await FirestoreAdapter.deleteDocument('timeSlots', slotId);
    req.flash('success', 'Time slot deleted.');
    res.redirect('/guidance/appointments');
  } catch (err) {
    console.error('Delete time slot error:', err.message);
    req.flash('error', 'Failed to delete time slot.');
    res.redirect('/guidance/appointments');
  }
};

// Toggle time slot availability
export const toggleTimeSlot = async (req, res) => {
  try {
    const slotId = req.params.id;

    // Fetch the slot from Firestore
    const slots = await FirestoreAdapter.getCollectionData('timeSlots');
    const slot = slots.find(s => s.id === slotId);

    if (!slot) {
      req.flash('error', 'Time slot not found.');
      return res.redirect('/guidance/appointments');
    }

    const newAvailability = !slot.isAvailable;
    await FirestoreAdapter.updateTimeSlot(slotId, { isAvailable: newAvailability });
    req.flash('success', `Time slot ${newAvailability ? 'enabled' : 'disabled'}.`);
    res.redirect('/guidance/appointments');
  } catch (err) {
    console.error('Toggle time slot error:', err.message);
    req.flash('error', 'Failed to update time slot.');
    res.redirect('/guidance/appointments');
  }
};




// ── Analytics ────────────────────────────────────────────────────────────────
export const analytics = async (req, res) => {
  try {
    const now = new Date();
    const phNow = new Date(now.toLocaleString('en-US', { timeZone: 'Asia/Manila' }));
    const thisYear  = phNow.getFullYear();
    const thisMonth = phNow.getMonth() + 1;

    // ── Raw data ──────────────────────────────────────────────
    const [allApplications, allAppointments, allUsers, allTimeSlots] = await Promise.all([
      FirestoreAdapter.getAllApplications().catch(() => []),
      FirestoreAdapter.getCollectionData('appointmentRequests').catch(() => []),
      FirestoreAdapter.getAllUsers({ role: 'student' }).catch(() => []),
      FirestoreAdapter.getCollectionData('timeSlots').catch(() => [])
    ]);

    // ── Application stats ─────────────────────────────────────
    const totalApplications = allApplications.length;
    const released  = allApplications.filter(a => ['released','claimed'].includes(a.status)).length;
    const pending   = allApplications.filter(a => a.status === 'pending').length;
    const rejected  = allApplications.filter(a => a.status === 'rejected').length;
    const processing = allApplications.filter(a => !['released','claimed','rejected','pending'].includes(a.status)).length;

    // Applications per month (current year)
    const appsByMonth = Array(12).fill(0);
    allApplications.forEach(a => {
      if (!a.createdAt) return;
      let d;
      try {
        d = new Date(a.createdAt);
        const ph = new Date(d.toLocaleString('en-US', { timeZone: 'Asia/Manila' }));
        if (ph.getFullYear() === thisYear) appsByMonth[ph.getMonth()]++;
      } catch {}
    });

    // ── Appointment stats ─────────────────────────────────────
    // Total = only active records (exclude cancelled)
    const apptApproved   = allAppointments.filter(a => a.status === 'approved').length;
    const apptPending    = allAppointments.filter(a => a.status === 'pending').length;
    const apptDone       = allAppointments.filter(a => a.status === 'done').length;
    const apptCancelled  = allAppointments.filter(a => a.status === 'cancelled').length;
    const totalAppointments = apptApproved + apptPending + apptDone; // excludes cancelled

    // Appointments by purpose (exclude cancelled)
    const purposeMap = {};
    allAppointments.forEach(a => {
      if (a.status === 'cancelled') return;
      const p = a.purpose || 'Other';
      purposeMap[p] = (purposeMap[p] || 0) + 1;
    });
    const purposeLabels = Object.keys(purposeMap);
    const purposeData   = Object.values(purposeMap);

    // Appointments per month (current year, exclude cancelled)
    const apptsByMonth = Array(12).fill(0);
    allAppointments.forEach(a => {
      if (!a.createdAt || a.status === 'cancelled') return;
      try {
        const d = new Date(a.createdAt);
        const ph = new Date(d.toLocaleString('en-US', { timeZone: 'Asia/Manila' }));
        if (ph.getFullYear() === thisYear) apptsByMonth[ph.getMonth()]++;
      } catch {}
    });

    // ── Student stats ─────────────────────────────────────────
    const totalStudents = allUsers.length;

    // Students registered per month (current year)
    const studentsByMonth = Array(12).fill(0);
    allUsers.forEach(u => {
      const raw = u.createdAt || u.registeredAt;
      if (!raw) return;
      try {
        const d = new Date(raw);
        const ph = new Date(d.toLocaleString('en-US', { timeZone: 'Asia/Manila' }));
        if (ph.getFullYear() === thisYear) studentsByMonth[ph.getMonth()]++;
      } catch {}
    });

    // ── Time slot stats ───────────────────────────────────────
    const totalSlots    = allTimeSlots.length;
    const availableSlots = allTimeSlots.filter(s => s.isAvailable).length;
    const totalCapacity = allTimeSlots.reduce((s, slot) => s + (parseInt(slot.maxSlots) || 0), 0);
    const totalBooked   = allTimeSlots.reduce((s, slot) => s + (parseInt(slot.bookedCount) || 0), 0);

    const { notifications, unreadNotifCount } = await getSidebarNotifs(req.session.user.id);

    res.render('guidance/analytics', {
      title: 'Analytics — UniGuide',
      user: req.session.user,
      notifications, unreadNotifCount,
      // Application
      totalApplications, released, pending, rejected, processing,
      appsByMonth: JSON.stringify(appsByMonth),
      // Appointments
      totalAppointments, apptApproved, apptPending, apptDone, apptCancelled,
      apptsByMonth: JSON.stringify(apptsByMonth),
      purposeLabels: JSON.stringify(purposeLabels),
      purposeData:   JSON.stringify(purposeData),
      // Students
      totalStudents,
      studentsByMonth: JSON.stringify(studentsByMonth),
      // Slots
      totalSlots, availableSlots, totalCapacity, totalBooked,
      thisYear
    });
  } catch (error) {
    console.error('Analytics error:', error.message);
    const { notifications, unreadNotifCount } = await getSidebarNotifs(req.session.user.id);
    res.render('guidance/analytics', {
      title: 'Analytics — UniGuide',
      user: req.session.user,
      notifications, unreadNotifCount,
      totalApplications: 0, released: 0, pending: 0, rejected: 0, processing: 0,
      appsByMonth: '[]',
      totalAppointments: 0, apptApproved: 0, apptPending: 0, apptDone: 0, apptCancelled: 0,
      apptsByMonth: '[]', purposeLabels: '[]', purposeData: '[]',
      totalStudents: 0, studentsByMonth: '[]',
      totalSlots: 0, availableSlots: 0, totalCapacity: 0, totalBooked: 0,
      thisYear: new Date().getFullYear()
    });
  }
};
