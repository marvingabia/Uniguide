/**
 * Web Push Notification Utility
 * Sends push notifications to subscribed browsers (like Messenger badge alerts)
 */

import * as webpush from 'web-push';
import { db } from '../firebase-config.js';

// Configure VAPID details — only if keys are present
if (process.env.VAPID_PUBLIC_KEY && process.env.VAPID_PRIVATE_KEY) {
  webpush.setVapidDetails(
    process.env.VAPID_EMAIL || 'mailto:admin@uniguide.app',
    process.env.VAPID_PUBLIC_KEY,
    process.env.VAPID_PRIVATE_KEY
  );
  console.log('[Push] VAPID configured ✅');
} else {
  console.warn('[Push] VAPID keys not set — push notifications disabled');
}

/**
 * Save a push subscription for a user (stored in Firestore)
 */
export async function savePushSubscription(userId, subscription) {
  try {
    const ref = db.collection('pushSubscriptions').doc(userId);
    await ref.set({
      userId,
      subscription,
      updatedAt: new Date().toISOString()
    });
    console.log(`[Push] Saved subscription for user ${userId}`);
  } catch (err) {
    console.error('[Push] Error saving subscription:', err.message);
  }
}

/**
 * Get push subscription for a user
 */
export async function getPushSubscription(userId) {
  try {
    const doc = await db.collection('pushSubscriptions').doc(userId).get();
    return doc.exists ? doc.data().subscription : null;
  } catch (err) {
    console.error('[Push] Error getting subscription:', err.message);
    return null;
  }
}

/**
 * Delete push subscription for a user (unsubscribe)
 */
export async function deletePushSubscription(userId) {
  try {
    await db.collection('pushSubscriptions').doc(userId).delete();
  } catch (err) {
    console.error('[Push] Error deleting subscription:', err.message);
  }
}

/**
 * Send a push notification to a specific user
 * @param {string} userId
 * @param {object} payload - { title, body, icon, badge, url, tag }
 */
export async function sendPushToUser(userId, payload) {
  // Skip if VAPID not configured
  if (!process.env.VAPID_PUBLIC_KEY || !process.env.VAPID_PRIVATE_KEY) {
    return false;
  }

  try {
    const subscription = await getPushSubscription(userId);
    if (!subscription) {
      console.log(`[Push] No subscription for user ${userId}`);
      return false;
    }

    const notification = JSON.stringify({
      title: payload.title || 'UniGuide',
      body: payload.body || 'You have a new notification.',
      icon: payload.icon || '/uploads/ug-logo.png',
      badge: payload.badge || '/uploads/ug-logo.png',
      url: payload.url || '/',
      tag: payload.tag || 'uniguide-notif',
      timestamp: Date.now()
    });

    await webpush.sendNotification(subscription, notification);
    console.log(`[Push] Sent notification to user ${userId}`);
    return true;
  } catch (err) {
    if (err.statusCode === 410 || err.statusCode === 404) {
      // Subscription expired or invalid — clean it up
      console.log(`[Push] Subscription gone for user ${userId}, removing.`);
      await deletePushSubscription(userId);
    } else {
      console.error('[Push] Error sending notification:', err.message);
    }
    return false;
  }
}

/**
 * Send push notifications to all users with a given role
 * @param {string} role - 'student' | 'guidance' | 'cashier'
 * @param {object} payload
 */
export async function sendPushToRole(role, payload) {
  try {
    const snapshot = await db.collection('pushSubscriptions').get();
    const promises = [];

    for (const doc of snapshot.docs) {
      const userId = doc.data().userId;
      // We'll fire and not wait for each one to avoid slowing down
      promises.push(sendPushToUser(userId, payload));
    }

    await Promise.allSettled(promises);
  } catch (err) {
    console.error('[Push] Error sending to role:', err.message);
  }
}

export default { savePushSubscription, getPushSubscription, deletePushSubscription, sendPushToUser, sendPushToRole };
