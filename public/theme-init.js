(function () {
  var LEGACY_MAP = {
    emerald: "matcha",
    cyan: "blueprint",
    amber: "clay",
    crimson: "clay",
    amethyst: "plum",
    cyberpunk: "plum",
    slate: "mono",
  };
  var root = document.documentElement;
  var isWifzy =
    root.getAttribute("data-site") === "wifzy" ||
    /^wifzy\./i.test((location && location.hostname) || "");
  if (isWifzy) {
    root.setAttribute("data-site", "wifzy");
  }
  var secretUnlocked = false;
  var forestUnlocked = false;
  var oceanUnlocked = false;
  var spaceUnlocked = false;
  var emberUnlocked = false;
  try {
    secretUnlocked = isWifzy && localStorage.getItem("wifidrop_wifzy_secret") === "1";
    forestUnlocked = isWifzy && localStorage.getItem("wifidrop_wifzy_forest") === "1";
    oceanUnlocked = isWifzy && localStorage.getItem("wifidrop_wifzy_ocean") === "1";
    spaceUnlocked = isWifzy && localStorage.getItem("wifidrop_wifzy_space") === "1";
    emberUnlocked = isWifzy && localStorage.getItem("wifidrop_wifzy_ember") === "1";
    if (secretUnlocked) root.setAttribute("data-secret-unlocked", "true");
    if (forestUnlocked) root.setAttribute("data-forest-unlocked", "true");
    if (oceanUnlocked) root.setAttribute("data-ocean-unlocked", "true");
    if (spaceUnlocked) root.setAttribute("data-space-unlocked", "true");
    if (emberUnlocked) root.setAttribute("data-ember-unlocked", "true");
  } catch (e) {}
  var VALID = {
    paper: true,
    matcha: true,
    blueprint: true,
    clay: true,
    plum: true,
    sepia: true,
    mono: true,
    electric: isWifzy,
    citrus: isWifzy,
    berry: isWifzy,
    lagoon: isWifzy,
    candy: isWifzy,
    gold: isWifzy && secretUnlocked,
    forest: isWifzy && forestUnlocked,
    ocean: isWifzy && oceanUnlocked,
    space: isWifzy && spaceUnlocked,
    ember: isWifzy && emberUnlocked,
  };
  var hasOwn = Object.prototype.hasOwnProperty;
  var rawTheme = "paper";
  var modePref = "light";
  try {
    rawTheme = localStorage.getItem("wifidrop_theme") || "paper";
    modePref = localStorage.getItem("wifidrop_mode") || "light";
  } catch (e) {}
  var theme = hasOwn.call(LEGACY_MAP, rawTheme)
    ? LEGACY_MAP[rawTheme]
    : hasOwn.call(VALID, rawTheme) && VALID[rawTheme]
      ? rawTheme
      : "paper";
  if (modePref !== "light" && modePref !== "dark" && modePref !== "system") {
    modePref = "light";
    try { localStorage.setItem("wifidrop_mode", modePref); } catch (e) {}
  }
  if (theme !== rawTheme) {
    try { localStorage.setItem("wifidrop_theme", theme); } catch (e) {}
  }
  var resolvedMode =
    modePref === "system"
      ? window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches
        ? "dark"
        : "light"
      : modePref;
  root.setAttribute("data-theme", theme);
  root.setAttribute("data-mode", resolvedMode);
  root.setAttribute("data-mode-pref", modePref);
  root.style.colorScheme = resolvedMode;
  var cs = document.querySelector('meta[name="color-scheme"]');
  if (cs) cs.setAttribute("content", resolvedMode);
  var THEME_BG = {
    light: {
      paper: "#f6f3eb", matcha: "#eaede6", blueprint: "#e6ecf4", clay: "#f0e5df",
      plum: "#ece6ed", sepia: "#ece2d2", mono: "#e9e9e6",
      electric: "#eef0ff", citrus: "#fff1ec", berry: "#fff0f6", lagoon: "#e6fafb", candy: "#f2f3ff",
      gold: "#f1c438", forest: "#e2e8da", ocean: "#d8ecee", space: "#e8ebf4", ember: "#f3e3d4"
    },
    dark: {
      paper: "#1c2120", matcha: "#1e241d", blueprint: "#1b212a", clay: "#261e1b",
      plum: "#231c24", sepia: "#221e18", mono: "#20201f",
      electric: "#131124", citrus: "#201216", berry: "#1f111c", lagoon: "#0b1c22", candy: "#151226",
      gold: "#241904", forest: "#101712", ocean: "#07141a", space: "#090b13", ember: "#140d0a"
    }
  };
  var tc = document.querySelector('meta[name="theme-color"]');
  if (tc) {
    var modeMap = THEME_BG[resolvedMode] || THEME_BG.light;
    tc.setAttribute("content", hasOwn.call(modeMap, theme) ? modeMap[theme] : (resolvedMode === "dark" ? "#1c2120" : "#f6f3eb"));
  }
})();
