(function () {
  try {
    var theme = localStorage.getItem("wifidrop_theme") || "emerald";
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
