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
  try {
    var rawTheme = localStorage.getItem("wifidrop_theme") || "paper";
    var theme = LEGACY_MAP[rawTheme] || (VALID[rawTheme] ? rawTheme : "paper");
    if (theme !== rawTheme) {
      localStorage.setItem("wifidrop_theme", theme);
    }
    var modePref = localStorage.getItem("wifidrop_mode") || "light";
    if (modePref !== "light" && modePref !== "dark" && modePref !== "system") {
      modePref = "light";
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
  } catch (e) {}
})();
