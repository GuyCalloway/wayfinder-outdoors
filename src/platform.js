// Runs the same code as a website (PWA) and inside the Capacitor iOS/Android app.
// On native, location goes through Capacitor plugins so it keeps working with the screen
// locked (iOS blue location pill, Android "Recording your walk" notification).
// On the web it falls back to navigator.geolocation.

/** True inside the Capacitor iOS or Android app. The native bridge injects window.Capacitor. */
export function isNativeApp() {
  return !!globalThis.Capacitor?.isNativePlatform?.();
}

export function nativePlatform() {
  return isNativeApp() ? globalThis.Capacitor.getPlatform() : 'web';
}

let corePromise;
/** Lazily load @capacitor/core (vendored into www/vendor by scripts/build-web.mjs). */
async function plugin(name) {
  corePromise ??= import('../vendor/capacitor-core.js');
  const { registerPlugin } = await corePromise;
  return registerPlugin(name);
}

/** One position: resolves {lat, lon, acc, t}. */
export async function getCurrentPosition({ timeout = 15000 } = {}) {
  if (isNativeApp()) {
    const Geolocation = await plugin('Geolocation');
    const p = await Geolocation.getCurrentPosition({ enableHighAccuracy: true, timeout });
    return { lat: p.coords.latitude, lon: p.coords.longitude, acc: p.coords.accuracy, t: p.timestamp };
  }
  if (!globalThis.navigator?.geolocation) throw new Error('Location is not available on this device.');
  return new Promise((resolve, reject) =>
    navigator.geolocation.getCurrentPosition(
      (p) => resolve({ lat: p.coords.latitude, lon: p.coords.longitude, acc: p.coords.accuracy, t: p.timestamp }),
      reject,
      { enableHighAccuracy: true, timeout },
    ),
  );
}

export const BACKGROUND_NOTICE = {
  title: 'Wayfinder is recording your walk',
  message: 'Your location stays on this phone. End the walk to stop.',
};

/**
 * Continuous positions. onPosition({lat, lon, acc, t}), onError(err).
 * Returns { stop(), background } where background says whether updates continue with the screen locked.
 */
export function watchPosition({ onPosition, onError, eco = false }) {
  if (isNativeApp()) {
    let id = null;
    let stopped = false;
    plugin('BackgroundGeolocation')
      .then((bg) =>
        bg.addWatcher(
          {
            backgroundTitle: BACKGROUND_NOTICE.title,
            backgroundMessage: BACKGROUND_NOTICE.message,
            requestPermissions: true,
            stale: false,
            distanceFilter: eco ? 10 : 3,
          },
          (loc, err) => {
            if (err) return onError(new Error(err.code === 'NOT_AUTHORIZED' ? 'Location permission is off. Turn it on in Settings > Wayfinder.' : err.message));
            onPosition({ lat: loc.latitude, lon: loc.longitude, acc: loc.accuracy, t: loc.time ?? Date.now() });
          },
        ).then((watcherId) => {
          id = watcherId;
          if (stopped) bg.removeWatcher({ id });
        }),
      )
      .catch(onError);
    return {
      background: true,
      stop() {
        stopped = true;
        if (id !== null) plugin('BackgroundGeolocation').then((bg) => bg.removeWatcher({ id }));
      },
    };
  }
  if (!globalThis.navigator?.geolocation) {
    onError(new Error('Location is not available on this device.'));
    return { background: false, stop() {} };
  }
  const id = navigator.geolocation.watchPosition(
    (p) => onPosition({ lat: p.coords.latitude, lon: p.coords.longitude, acc: p.coords.accuracy, t: p.timestamp }),
    onError,
    { enableHighAccuracy: true, maximumAge: eco ? 15000 : 5000, timeout: 30000 },
  );
  return { background: false, stop: () => navigator.geolocation.clearWatch(id) };
}

/** Open a link outside the app's web view (system browser on native). */
export function openExternal(url) {
  window.open(url, '_blank', 'noopener');
}

/** Short buzz. Uses the Haptics plugin in the apps (iOS has no navigator.vibrate), the Vibration API on the web. */
export function vibrate(ms = 200) {
  if (isNativeApp()) {
    plugin('Haptics').then((h) => h.vibrate({ duration: ms })).catch(() => {});
    return;
  }
  globalThis.navigator?.vibrate?.(ms);
}
