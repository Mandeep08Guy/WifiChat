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
  var VALID = {
    paper: true,
    matcha: true,
    blueprint: true,
    clay: true,
    plum: true,
    sepia: true,
    mono: true,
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
    var root = document.documentElement;
    root.setAttribute("data-theme", theme);
    root.setAttribute("data-mode", resolvedMode);
    root.setAttribute("data-mode-pref", modePref);
  } catch (e) {}
})();
