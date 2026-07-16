// Pre-paint theme sync for the ARENA login page.
//
// Mirrors the web app's pre-paint script (platform/web/index.html): read the
// app's saved theme choice and apply it as an `html.dark` / `html.light` class
// before first paint, so the login page matches whatever the user picked in the
// app. No stored choice means "system" — no class is added and arena.css's
// `prefers-color-scheme` media query takes over.
//
// Loaded into <head> via `scripts=js/theme.js` in theme.properties, so it runs
// before the page renders (no flash).
//
// The `arena-theme` localStorage key is shared with the app only when they're
// same-origin — true in prod (app at `/`, Keycloak at `/auth` on one domain).
// In local dev they're on different ports (different origins), so this finds no
// key and the login page follows the OS preference instead.
(function () {
  try {
    var t = localStorage.getItem('arena-theme');
    if (t === 'dark' || t === 'light') document.documentElement.classList.add(t);
  } catch (e) {}
})();
