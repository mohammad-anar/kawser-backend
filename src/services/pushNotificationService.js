const admin = require('firebase-admin');
const PushSubscription = require('../models/PushSubscription');
const { getDBStatus } = require('../config/db');

// In-memory fallback when MongoDB is offline
const memoryTokens = new Map();
let firebaseInitialized = false;

/**
 * Lazily initialize Firebase Admin SDK from environment variables.
 * Returns true if ready, false if credentials are missing.
 */
function initFirebaseAdmin() {
  if (firebaseInitialized || admin.apps.length > 0) {
    firebaseInitialized = true;
    return true;
  }

  const projectId = process.env.FIREBASE_PROJECT_ID;
  const clientEmail = process.env.FIREBASE_CLIENT_EMAIL;
  let privateKey = process.env.FIREBASE_PRIVATE_KEY;

  if (!projectId || !clientEmail || !privateKey) {
    return false;
  }

  // Handle escaped newlines in .env
  privateKey = privateKey.replace(/\\n/g, '\n');

  try {
    admin.initializeApp({
      credential: admin.credential.cert({
        projectId,
        clientEmail,
        privateKey,
      }),
    });
    firebaseInitialized = true;
    console.log('[Firebase Admin] Initialized successfully for PWA Push Notifications.');
    return true;
  } catch (err) {
    console.error('[Firebase Admin] Initialization failed:', err.message);
    return false;
  }
}

/**
 * Register or refresh an admin FCM device token
 */
async function registerAdminToken({ token, userId = null, deviceInfo = 'Admin PWA' }) {
  if (!token || typeof token !== 'string') {
    throw new Error('Valid FCM token is required.');
  }

  const { isConnected } = getDBStatus();
  if (isConnected) {
    const doc = await PushSubscription.findOneAndUpdate(
      { token: token.trim() },
      {
        $set: {
          userId,
          deviceInfo,
          lastUsedAt: new Date(),
        },
      },
      { upsert: true, new: true }
    );
    return doc;
  }

  memoryTokens.set(token.trim(), {
    token: token.trim(),
    userId,
    deviceInfo,
    unreadCount: 0,
    lastUsedAt: new Date(),
  });
  return memoryTokens.get(token.trim());
}

/**
 * Unregister an admin FCM device token (e.g. on disable or logout)
 */
async function unregisterAdminToken(token) {
  if (!token) return;
  const { isConnected } = getDBStatus();
  if (isConnected) {
    await PushSubscription.deleteOne({ token: token.trim() });
  } else {
    memoryTokens.delete(token.trim());
  }
}

/**
 * Reset unread badge count to 0 when admin opens / views orders
 */
async function resetAdminBadgeCount(token = null) {
  const { isConnected } = getDBStatus();
  if (isConnected) {
    if (token) {
      await PushSubscription.updateOne({ token: token.trim() }, { $set: { unreadCount: 0 } });
    } else {
      await PushSubscription.updateMany({}, { $set: { unreadCount: 0 } });
    }
  } else {
    if (token && memoryTokens.has(token.trim())) {
      memoryTokens.get(token.trim()).unreadCount = 0;
    } else {
      for (const entry of memoryTokens.values()) {
        entry.unreadCount = 0;
      }
    }
  }
}

/**
 * Send push notification to all registered admin devices when a new order arrives.
 * Also increments unreadCount so PWA app icon badge displays the exact count.
 */
async function sendNewOrderPushNotification(order) {
  if (!initFirebaseAdmin()) {
    // Firebase credentials not configured yet — skip silently
    return { sent: 0, skipped: true };
  }

  const { isConnected } = getDBStatus();
  let subscriptions = [];

  if (isConnected) {
    // Increment unread count atomically for all registered admin devices
    await PushSubscription.updateMany({}, { $inc: { unreadCount: 1 } });
    subscriptions = await PushSubscription.find({}).lean();
  } else {
    for (const entry of memoryTokens.values()) {
      entry.unreadCount += 1;
      subscriptions.push(entry);
    }
  }

  if (!subscriptions.length) {
    return { sent: 0, skipped: false };
  }

  const orderId = order.orderId || 'New Order';
  const customerName = order.customerName || 'নতুন গ্রাহক';
  const totalPrice = order.totalPrice || 0;
  const quantity = order.quantity || 1;

  const title = `🛒 নতুন অর্ডার! (${orderId})`;
  const body = `${customerName} — ${quantity} টি | ৳${totalPrice}`;

  let sentCount = 0;
  const invalidTokens = [];

  await Promise.all(
    subscriptions.map(async (sub) => {
      const badgeCount = Math.max(1, Number(sub.unreadCount) || 1);
      const message = {
        token: sub.token,
        notification: {
          title,
          body,
        },
        data: {
          orderId: String(orderId),
          customerName: String(customerName),
          totalPrice: String(totalPrice),
          quantity: String(quantity),
          badgeCount: String(badgeCount),
          url: `/admin/orders?search=${encodeURIComponent(orderId)}`,
        },
        webpush: {
          headers: {
            Urgency: 'high',
          },
          notification: {
            title,
            body,
            icon: '/icon.png',
            badge: '/icon.png',
            tag: `order-${orderId}`,
            renotify: true,
            requireInteraction: true,
          },
          fcmOptions: {
            link: `/admin/orders?search=${encodeURIComponent(orderId)}`,
          },
        },
      };

      try {
        await admin.messaging().send(message);
        sentCount++;
      } catch (err) {
        const code = err?.code || '';
        if (
          code === 'messaging/registration-token-not-registered' ||
          code === 'messaging/invalid-registration-token'
        ) {
          invalidTokens.push(sub.token);
        } else {
          console.warn(`[Firebase Push] Failed for token ${sub.token.slice(0, 12)}...:`, err.message);
        }
      }
    })
  );

  // Clean up stale/invalid tokens
  if (invalidTokens.length > 0) {
    if (isConnected) {
      await PushSubscription.deleteMany({ token: { $in: invalidTokens } });
    } else {
      invalidTokens.forEach((t) => memoryTokens.delete(t));
    }
  }

  if (sentCount > 0) {
    console.log(`[Firebase Push] Sent new order notification (${orderId}) to ${sentCount} admin device(s).`);
  }

  return { sent: sentCount, cleaned: invalidTokens.length };
}

module.exports = {
  initFirebaseAdmin,
  registerAdminToken,
  unregisterAdminToken,
  resetAdminBadgeCount,
  sendNewOrderPushNotification,
};
