const express = require('express');
const router = express.Router();
const { protect, adminOnly } = require('../middleware/auth');
const {
  registerAdminToken,
  unregisterAdminToken,
  resetAdminBadgeCount,
} = require('../services/pushNotificationService');

// Register / refresh an admin FCM push token
router.post('/register', protect, adminOnly, async (req, res) => {
  try {
    const { token, deviceInfo } = req.body || {};
    if (!token) {
      return res.status(400).json({ success: false, message: 'FCM token is required.' });
    }
    await registerAdminToken({
      token,
      userId: req.user?._id || req.user?.id || null,
      deviceInfo: deviceInfo || req.headers['user-agent'] || 'Admin PWA',
    });
    res.json({ success: true, message: 'Push notification enabled for this device.' });
  } catch (err) {
    console.error('[Push Register Error]', err);
    res.status(500).json({ success: false, message: err.message });
  }
});

// Unregister an admin FCM push token
router.post('/unregister', protect, adminOnly, async (req, res) => {
  try {
    const { token } = req.body || {};
    await unregisterAdminToken(token);
    res.json({ success: true, message: 'Push notification disabled for this device.' });
  } catch (err) {
    console.error('[Push Unregister Error]', err);
    res.status(500).json({ success: false, message: err.message });
  }
});

// Reset unread badge count when admin views orders
router.post('/reset-badge', protect, adminOnly, async (req, res) => {
  try {
    const { token } = req.body || {};
    await resetAdminBadgeCount(token || null);
    res.json({ success: true });
  } catch (err) {
    console.error('[Push Reset Badge Error]', err);
    res.status(500).json({ success: false, message: err.message });
  }
});

module.exports = router;
