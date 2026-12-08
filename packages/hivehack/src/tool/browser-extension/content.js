// HiveHack browser control indicator
;(function () {
  // Only run in top frame
  if (window !== window.top) return

  // Create banner
  const banner = document.createElement("div")
  banner.id = "hivehack-banner"
  banner.innerHTML = `
    <span class="hivehack-text">"HiveHack" started debugging this browser</span>
    <button class="hivehack-btn" id="hivehack-cancel">Cancel</button>
  `

  // Insert banner at document start
  function insertBanner() {
    if (document.body && !document.getElementById("hivehack-banner")) {
      document.body.insertBefore(banner, document.body.firstChild)

      // Handle cancel button
      document.getElementById("hivehack-cancel").addEventListener("click", function () {
        window.close()
      })
    }
  }

  // Try immediately and on DOM ready
  if (document.body) {
    insertBanner()
  } else {
    document.addEventListener("DOMContentLoaded", insertBanner)
  }

  // Also observe for body creation
  const observer = new MutationObserver(function () {
    if (document.body && !document.getElementById("hivehack-banner")) {
      insertBanner()
      observer.disconnect()
    }
  })
  observer.observe(document.documentElement, { childList: true, subtree: true })
})()
