/**
 * UniGuide Push Notification Client
 * Handles subscription + Messenger-style in-app toast notifications
 */

(function () {
  'use strict';

  /* ================================================================
     VAPID PUBLIC KEY (injected by server via window.VAPID_PUBLIC_KEY)
  ================================================================ */

  function urlBase64ToUint8Array(base64String) {
    const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
    const base64 = (base64String + padding)
      .replace(/-/g, '+')
      .replace(/_/g, '/');
    const rawData = atob(base64);
    return Uint8Array.from([...rawData].map((c) => c.charCodeAt(0)));
  }

  /* ================================================================
     SUBSCRIBE TO PUSH
  ================================================================ */

  async function subscribeToPush() {
    if (!('serviceWorker' in navigator) || !('PushManager' in window)) {
      console.warn('[Push] Push not supported');
      return false;
    }

    const vapidKey = window.VAPID_PUBLIC_KEY;
    if (!vapidKey) {
      console.warn('[Push] VAPID_PUBLIC_KEY not set');
      return false;
    }

    try {
      const permission = await Notification.requestPermission();
      if (permission !== 'granted') {
        console.log('[Push] Permission denied');
        return false;
      }

      const registration = await navigator.serviceWorker.ready;

      // Check if already subscribed
      let subscription = await registration.pushManager.getSubscription();

      if (!subscription) {
        subscription = await registration.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: urlBase64ToUint8Array(vapidKey)
        });
      }

      // Send subscription to server
      const res = await fetch('/push/subscribe', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ subscription })
      });

      if (res.ok) {
        console.log('[Push] Subscribed successfully');
        localStorage.setItem('pushSubscribed', 'true');
        return true;
      }

      return false;
    } catch (err) {
      console.error('[Push] Subscribe error:', err);
      return false;
    }
  }

  /* ================================================================
     UNSUBSCRIBE FROM PUSH
  ================================================================ */

  async function unsubscribeFromPush() {
    try {
      const registration = await navigator.serviceWorker.ready;
      const subscription = await registration.pushManager.getSubscription();
      if (subscription) {
        await subscription.unsubscribe();
      }
      await fetch('/push/unsubscribe', { method: 'POST' });
      localStorage.removeItem('pushSubscribed');
      console.log('[Push] Unsubscribed');
    } catch (err) {
      console.error('[Push] Unsubscribe error:', err);
    }
  }

  /* ================================================================
     UPDATE APP ICON BADGE (like Messenger's red number)
  ================================================================ */

  async function updateBadge(count) {
    // Native badge API (Android Chrome, Edge)
    if ('setAppBadge' in navigator) {
      try {
        if (count > 0) {
          await navigator.setAppBadge(count);
        } else {
          await navigator.clearAppBadge();
        }
      } catch (e) {
        console.warn('[Push] Badge API failed:', e);
      }
    }

    // Also update via service worker message
    if ('serviceWorker' in navigator && navigator.serviceWorker.controller) {
      navigator.serviceWorker.controller.postMessage({
        type: 'SET_BADGE',
        count
      });
    }

    // Update sidebar badge if visible on the page
    const badges = document.querySelectorAll('.notif-badge');
    badges.forEach((badge) => {
      if (count > 0) {
        badge.textContent = count > 99 ? '99+' : count;
        badge.style.display = 'flex';
      } else {
        badge.style.display = 'none';
      }
    });

    // Update nav-top notification button if present
    const navBadge = document.getElementById('navNotifBadge');
    if (navBadge) {
      if (count > 0) {
        navBadge.textContent = count > 99 ? '99+' : count;
        navBadge.style.display = 'flex';
      } else {
        navBadge.style.display = 'none';
      }
    }
  }

  /* ================================================================
     MESSENGER-STYLE TOAST NOTIFICATION
     Shows a pop-up notification like Messenger's chat heads
  ================================================================ */

  function showToast(options = {}) {
    const {
      title = 'UniGuide',
      body = '',
      icon = '/uploads/ug-logo.png',
      url = null,
      duration = 5000
    } = options;

    // Remove any existing toast with same tag
    const existing = document.querySelector('.ug-toast');
    if (existing) existing.remove();

    const toast = document.createElement('div');
    toast.className = 'ug-toast';
    toast.setAttribute('role', 'alert');
    toast.setAttribute('aria-live', 'assertive');

    toast.innerHTML = `
      <div class="ug-toast-inner">
        <img class="ug-toast-icon" src="${icon}" alt="" onerror="this.src='/uploads/ug-logo.png'">
        <div class="ug-toast-content">
          <div class="ug-toast-title">${title}</div>
          <div class="ug-toast-body">${body}</div>
        </div>
        <button class="ug-toast-close" aria-label="Dismiss">&times;</button>
      </div>
      <div class="ug-toast-progress"></div>
    `;

    // Click to navigate
    if (url) {
      toast.querySelector('.ug-toast-inner').style.cursor = 'pointer';
      toast.querySelector('.ug-toast-inner').addEventListener('click', (e) => {
        if (!e.target.classList.contains('ug-toast-close')) {
          window.location.href = url;
        }
      });
    }

    // Close button
    toast.querySelector('.ug-toast-close').addEventListener('click', () => {
      dismissToast(toast);
    });

    document.body.appendChild(toast);

    // Trigger animation
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        toast.classList.add('ug-toast-show');
      });
    });

    // Auto dismiss
    const timer = setTimeout(() => dismissToast(toast), duration);
    toast._timer = timer;

    return toast;
  }

  function dismissToast(toast) {
    if (!toast || !toast.parentNode) return;
    clearTimeout(toast._timer);
    toast.classList.remove('ug-toast-show');
    toast.classList.add('ug-toast-hide');
    setTimeout(() => {
      if (toast.parentNode) toast.remove();
    }, 400);
  }

  /* ================================================================
     INJECT TOAST STYLES
  ================================================================ */

  function injectToastStyles() {
    if (document.getElementById('ug-toast-styles')) return;

    const style = document.createElement('style');
    style.id = 'ug-toast-styles';
    style.textContent = `
      /* ============================================================
         UG TOAST — Messenger-style push notification popup
         ============================================================ */

      .ug-toast {
        position: fixed;
        top: 16px;
        right: 16px;
        z-index: 99999;
        width: 320px;
        max-width: calc(100vw - 32px);
        background: #fff;
        border-radius: 14px;
        box-shadow: 0 8px 32px rgba(0,0,0,.18), 0 2px 8px rgba(0,0,0,.12);
        overflow: hidden;
        transform: translateX(calc(100% + 32px));
        opacity: 0;
        transition: transform .35s cubic-bezier(.34,1.56,.64,1), opacity .3s ease;
        font-family: Arial, Helvetica, sans-serif;
      }

      .ug-toast.ug-toast-show {
        transform: translateX(0);
        opacity: 1;
      }

      .ug-toast.ug-toast-hide {
        transform: translateX(calc(100% + 32px));
        opacity: 0;
      }

      .ug-toast-inner {
        display: flex;
        align-items: flex-start;
        gap: 12px;
        padding: 14px 12px 10px 14px;
      }

      .ug-toast-icon {
        width: 44px;
        height: 44px;
        border-radius: 50%;
        object-fit: cover;
        flex-shrink: 0;
        background: #1b5e38;
        border: 2px solid #d1fae5;
      }

      .ug-toast-content {
        flex: 1;
        min-width: 0;
      }

      .ug-toast-title {
        font-size: .85rem;
        font-weight: 700;
        color: #111;
        line-height: 1.3;
        margin-bottom: 2px;
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
      }

      .ug-toast-body {
        font-size: .78rem;
        color: #444;
        line-height: 1.4;
        display: -webkit-box;
        -webkit-line-clamp: 2;
        -webkit-box-orient: vertical;
        overflow: hidden;
      }

      .ug-toast-close {
        background: none;
        border: none;
        color: #aaa;
        font-size: 18px;
        line-height: 1;
        cursor: pointer;
        padding: 0 2px;
        flex-shrink: 0;
        transition: color .15s;
        margin-top: -2px;
      }

      .ug-toast-close:hover {
        color: #333;
      }

      .ug-toast-progress {
        height: 3px;
        background: #1b5e38;
        animation: ug-toast-progress 5s linear forwards;
        transform-origin: left;
      }

      @keyframes ug-toast-progress {
        from { transform: scaleX(1); }
        to   { transform: scaleX(0); }
      }

      /* Mobile adjustments */
      @media (max-width: 480px) {
        .ug-toast {
          top: auto;
          bottom: 16px;
          right: 8px;
          left: 8px;
          width: auto;
          max-width: 100%;
          transform: translateY(calc(100% + 32px));
        }

        .ug-toast.ug-toast-show {
          transform: translateY(0);
        }

        .ug-toast.ug-toast-hide {
          transform: translateY(calc(100% + 32px));
        }
      }
    `;
    document.head.appendChild(style);
  }

  /* ================================================================
     POLL FOR NEW NOTIFICATIONS (SSE-like polling)
     Checks every 30 seconds for unread notifications
  ================================================================ */

  let lastKnownCount = 0;
  let pollInterval = null;

  async function pollNotifications() {
    try {
      const res = await fetch('/api/notifications/unread-count', {
        credentials: 'include'
      });
      if (!res.ok) return;
      const data = await res.json();
      const count = data.count || 0;

      // Update badge
      updateBadge(count);

      // Show toast if count increased (new notification arrived)
      if (count > lastKnownCount && lastKnownCount >= 0 && document.visibilityState !== 'hidden') {
        const diff = count - lastKnownCount;
        showToast({
          title: 'UniGuide',
          body: diff === 1 ? 'You have a new notification.' : `You have ${diff} new notifications.`,
          icon: '/uploads/ug-logo.png',
          url: getNotifUrl()
        });
      }

      lastKnownCount = count;
    } catch (e) {
      // Silently fail — user may not be logged in
    }
  }

  function getNotifUrl() {
    const path = window.location.pathname;
    if (path.startsWith('/student')) return '/student/notifications';
    if (path.startsWith('/guidance')) return '/guidance/notifications';
    if (path.startsWith('/cashier')) return '/cashier/notifications';
    return '/';
  }

  function startPolling(intervalMs = 30000) {
    if (pollInterval) return;
    // Initial poll immediately
    pollNotifications();
    pollInterval = setInterval(pollNotifications, intervalMs);
  }

  function stopPolling() {
    if (pollInterval) {
      clearInterval(pollInterval);
      pollInterval = null;
    }
  }

  /* ================================================================
     AUTO SUBSCRIBE + START POLLING ON PAGE LOAD
  ================================================================ */

  document.addEventListener('DOMContentLoaded', async () => {
    injectToastStyles();

    // Set initial badge from server-rendered count
    const badgeEl = document.querySelector('.notif-badge');
    if (badgeEl) {
      const count = parseInt(badgeEl.textContent, 10) || 0;
      lastKnownCount = count;
      updateBadge(count);
    }

    // Auto-subscribe if permission already granted
    if (
      'Notification' in window &&
      Notification.permission === 'granted' &&
      window.VAPID_PUBLIC_KEY &&
      !localStorage.getItem('pushSubscribed')
    ) {
      await subscribeToPush();
    }

    // Start polling for notification updates — every 15 seconds
    startPolling(15000);

    // Pause polling when tab is hidden, resume when visible
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) {
        stopPolling();
      } else {
        startPolling(15000);
      }
    });
  });

  /* ================================================================
     EXPOSE PUBLIC API
  ================================================================ */

  window.UniGuidePush = {
    subscribe: subscribeToPush,
    unsubscribe: unsubscribeFromPush,
    updateBadge,
    showToast,
    startPolling,
    stopPolling
  };

})();
