// Account page: notifications for loan due dates, on this device.
(() => {
  'use strict';
  const { $, api, toast } = window.App;
  const supported = 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window && window.isSecureContext;
  const subscription = async () => {
    const reg = supported && await navigator.serviceWorker.getRegistration();
    return reg ? reg.pushManager.getSubscription() : null;
  };
  const say = (text, on) => {
    $('#push-status').textContent = text;
    $('#push-toggle').textContent = on ? 'Turn off on this device' : 'Turn on';
    $('#push-test').classList.toggle('hidden', !on);
  };

  async function load() {
    $('#push-toggle').classList.toggle('hidden', !supported);
    if (!supported) { say('This browser cannot show notifications here. They need a secure (https) address, and on iPhone the app must be added to the Home Screen first.', false); return; }
    if (Notification.permission === 'denied') { say('Notifications are blocked. Allow them for this site in your browser settings, then come back.', false); return; }
    say((await subscription()) ? 'On. You are reminded 3 days before a payment, on the day, and weekly while it is late.' : 'Off. Turn on to be reminded when a loan payment is due.', !!(await subscription()));
  }

  $('#push-toggle').addEventListener('click', async () => {
    try {
      if (await subscription()) { await turnOff(); toast('Reminders turned off'); } else {
        if (await Notification.requestPermission() !== 'granted') { load(); return; }
        const { key } = await api('/api/push/key');
        const bytes = Uint8Array.from(atob(key.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0));
        const reg = await navigator.serviceWorker.ready;
        const sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: bytes });
        try { await api('/api/push/subscribe', { method: 'POST', body: { subscription: sub.toJSON() } }); } catch (err) { await sub.unsubscribe(); throw err; }
        toast('Reminders turned on');
      }
    } catch (err) { toast(err.message || 'Reminders could not be changed'); }
    load();
  });
  $('#push-test').addEventListener('click', async () => {
    try { await api('/api/push/test', { method: 'POST' }); toast('Test sent'); } catch (err) { toast(err.message); }
  });

  // Also used on log out, so the next person on this device does not get your reminders
  async function turnOff() {
    const sub = await subscription();
    if (!sub) return;
    await api('/api/push/unsubscribe', { method: 'POST', body: { endpoint: sub.endpoint } });
    await sub.unsubscribe();
  }
  window.App.stopReminders = turnOff;
  window.App.loadReminders = load;
})();
