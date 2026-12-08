;(function () {
  var themeId = localStorage.getItem("hivehack-theme-id") || "agent31"
  var scheme = localStorage.getItem("hivehack-color-scheme") || "dark"

  // Default to agent31 dark theme on first visit
  if (!localStorage.getItem("hivehack-theme-id")) {
    localStorage.setItem("hivehack-theme-id", "agent31")
    localStorage.setItem("hivehack-color-scheme", "dark")
  }

  var isDark = scheme === "dark" || (scheme === "system" && matchMedia("(prefers-color-scheme: dark)").matches)
  var mode = isDark ? "dark" : "light"

  document.documentElement.dataset.theme = themeId
  document.documentElement.dataset.colorScheme = mode
  document.documentElement.style.colorScheme = mode

  if (themeId === "cs-1") return

  var css = localStorage.getItem("hivehack-theme-css-" + themeId + "-" + mode)
  if (!css) css = localStorage.getItem("hivehack-theme-css-" + mode)
  if (css) {
    var style = document.createElement("style")
    style.id = "cs-theme-preload"
    style.textContent =
      ":root{color-scheme:" +
      mode +
      ";--text-mix-blend-mode:" +
      (isDark ? "plus-lighter" : "multiply") +
      ";" +
      css +
      "}"
    document.head.appendChild(style)
  }
})()
