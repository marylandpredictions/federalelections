(function () {
  const root = document.documentElement;

  // Site theme is dark only. Ignore stored preference and OS light mode.
  function applyTheme() {
    root.dataset.theme = "dark";
    root.style.colorScheme = "dark";
    try { localStorage.removeItem("feaTheme"); } catch {}
  }
  applyTheme();

  document.addEventListener("DOMContentLoaded", () => {
    applyTheme();
    document.querySelectorAll("[data-theme-toggle], .theme-toggle").forEach((node) => node.remove());
    const header = document.querySelector(".site-header");
    const setHeaderOffset = () => {
      if (!header) return;
      root.style.setProperty("--header-offset", `${Math.ceil(header.getBoundingClientRect().height)}px`);
    };
    setHeaderOffset();
    window.addEventListener("resize", setHeaderOffset, { passive: true });
    if (window.ResizeObserver && header) {
      new ResizeObserver(setHeaderOffset).observe(header);
    }
    document.querySelectorAll(".site-footer").forEach((footer) => {
      if (!footer.querySelector(".footer-logo-link")) {
        const logo = document.createElement("a");
        logo.className = "footer-logo-link";
        logo.href = "/";
        logo.setAttribute("aria-label", "Federal Elections Analysis home");
        logo.innerHTML = '<img src="/assets/img/FEA_Icon.webp" alt=""><span>Federal Elections Analysis</span>';
        footer.prepend(logo);
      }
      const copyHost = footer.querySelector(":scope > div");
      if (copyHost && !copyHost.querySelector(".footer-copyright")) {
        const copyright = document.createElement("p");
        copyright.className = "footer-copyright";
        copyright.textContent = "Federal Elections Analysis ©";
        copyHost.append(copyright);
      }
    });
    const desktopHover = window.matchMedia("(hover: hover) and (pointer: fine)");
    document.querySelectorAll(".nav-dropdown").forEach((dropdown) => {
      let closeTimer = null;
      const open = () => {
        if (!desktopHover.matches) return;
        clearTimeout(closeTimer);
        dropdown.open = true;
      };
      const close = () => {
        if (!desktopHover.matches) return;
        closeTimer = setTimeout(() => {
          if (!dropdown.matches(":hover") && !dropdown.contains(document.activeElement)) {
            dropdown.open = false;
          }
        }, 120);
      };
      dropdown.addEventListener("mouseenter", open);
      dropdown.addEventListener("focusin", open);
      dropdown.addEventListener("mouseleave", close);
      dropdown.addEventListener("focusout", close);
      dropdown.querySelector("summary")?.addEventListener("click", (event) => {
        if (desktopHover.matches) {
          event.preventDefault();
          dropdown.open = true;
          return;
        }
        document.querySelectorAll(".nav-dropdown[open]").forEach((otherDropdown) => {
          if (otherDropdown !== dropdown) otherDropdown.open = false;
        });
      });
    });
    document.addEventListener('keydown', (event) => {
      if (event.key !== 'Escape') return;
      document.querySelectorAll('.nav-dropdown[open]').forEach(dropdown => {
        if (dropdown.contains(document.activeElement)) dropdown.querySelector('summary')?.focus();
        dropdown.open = false;
      });
    });
    document.addEventListener('click', (event) => {
      document.querySelectorAll('.nav-dropdown[open]').forEach(dropdown => {
        if (!dropdown.contains(event.target) || event.target.closest('.nav-dropdown-menu a')) dropdown.open = false;
      });
    });
  });
})();
