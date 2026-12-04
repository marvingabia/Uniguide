import { FirestoreAdapter } from '../models/firestore-adapter.js';

/**
 * Create a notification in Firestore.
 * Push notification is automatically fired by FirestoreAdapter.createNotification.
 */
export const createNotification = async (userId, message, type = 'info', link = null) => {
  try {
    await FirestoreAdapter.createNotification({
      userId,
      type,
      title: type === 'success' ? '✅ UniGuide' : type === 'warning' ? '⚠️ UniGuide' : type === 'error' ? '❌ UniGuide' : 'ℹ️ UniGuide',
      message,
      link,
      isRead: false,
      createdAt: new Date().toISOString()
    });
    console.log(`📬 Notification created for user ${userId}: ${message.substring(0, 50)}...`);
  } catch (err) {
    console.error('Failed to create notification:', err);
  }
};

/**
 * Notify all users with a specific role.
 */
export const notifyAllRole = async (role, message, type = 'info', link = null) => {
  try {
    const allUsers = await FirestoreAdapter.getAllUsers();
    const roleUsers = allUsers.filter(u => u.role === role);

    console.log(`📢 Notifying ${roleUsers.length} ${role} users: ${message.substring(0, 50)}...`);

    for (const user of roleUsers) {
      await createNotification(user.id, message, type, link);
    }
  } catch (err) {
    console.error('Failed to notify role:', err);
  }
};
