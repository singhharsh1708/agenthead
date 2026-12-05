// Enhance the readable static site; navigation and examples need no JavaScript.
(() => {
  const document = globalThis.document;
  const matches = (query) => globalThis.matchMedia(query).matches;

  // Theme: the <head> script has already set data-theme (saved choice, else
  // the system's). The toggle flips it and saves the choice; until a choice
  // is saved, a change of the system theme is followed.
  const root = document.documentElement;
  const toggle = document.querySelector(".theme-toggle");
  const dark = globalThis.matchMedia("(prefers-color-scheme: dark)");
  const colors = { light: "#f5f6f3", dark: "#0f1510" };
  const saved = () => {
    try {
      const value = globalThis.localStorage.getItem("agenthead-theme");
      return value === "light" || value === "dark" ? value : null;
    } catch {
      return null;
    }
  };
  const applyTheme = (theme) => {
    root.dataset.theme = theme;
    toggle?.setAttribute("aria-pressed", String(theme === "dark"));
    // An explicit choice also sets the browser chrome colour.
    for (const meta of document.querySelectorAll('meta[name="theme-color"]')) {
      meta.removeAttribute("media");
      meta.content = colors[theme];
    }
  };
  applyTheme(saved() ?? (dark.matches ? "dark" : "light"));
  dark.addEventListener("change", () => {
    if (!saved()) applyTheme(dark.matches ? "dark" : "light");
  });
  globalThis.addEventListener("storage", (event) => {
    if (event.key === "agenthead-theme")
      applyTheme(saved() ?? (dark.matches ? "dark" : "light"));
  });
  if (toggle) {
    let fade;
    toggle.addEventListener("click", () => {
      const theme = root.dataset.theme === "dark" ? "light" : "dark";
      root.classList.add("theme-fade");
      globalThis.clearTimeout(fade);
      fade = globalThis.setTimeout(
        () => root.classList.remove("theme-fade"),
        300,
      );
      try {
        globalThis.localStorage.setItem("agenthead-theme", theme);
      } catch {
        // Storage can be blocked; the choice then lasts for this page only.
      }
      applyTheme(theme);
    });
  }

  // Header: pinned at the top, it gains its background and border once the
  // page has scrolled. On phones the menu button opens the sheet of links,
  // search and tools; Escape, a link or a wider window closes it.
  const header = document.querySelector(".site-header");
  if (header) {
    const scrolled = () =>
      header.classList.toggle("is-scrolled", globalThis.scrollY > 4);
    scrolled();
    globalThis.addEventListener("scroll", scrolled, { passive: true });

    const button = header.querySelector(".menu-button");
    const sheet = header.querySelector(".site-menu");
    const narrowHeader = globalThis.matchMedia("(max-width: 800px)");
    const setMenu = (open) => {
      header.classList.toggle("menu-open", open);
      button?.setAttribute("aria-expanded", String(open));
    };
    button?.addEventListener("click", () =>
      setMenu(button.getAttribute("aria-expanded") !== "true"),
    );
    sheet?.addEventListener("click", (event) => {
      if (event.target.closest?.(".header-nav a")) setMenu(false);
    });
    header.addEventListener("keydown", (event) => {
      if (event.key !== "Escape" || !header.classList.contains("menu-open"))
        return;
      setMenu(false);
      button?.focus();
    });
    narrowHeader.addEventListener("change", () => setMenu(false));
  }

  // Kramdown leaves ordinary Markdown tables unwrapped. Keep wide CLI/reference
  // tables inside the text column, while retaining native table semantics.
  for (const table of document.querySelectorAll(".prose table")) {
    if (table.closest(".table-wrapper")) continue;
    const wrapper = document.createElement("div");
    wrapper.className = "table-wrapper";
    wrapper.tabIndex = 0;
    wrapper.setAttribute("role", "region");
    wrapper.setAttribute(
      "aria-label",
      table.caption?.textContent ||
        `${table.querySelector("th")?.textContent || "Documentation"} table`,
    );
    table.before(wrapper);
    wrapper.append(table);
  }

  // Right-align columns whose cells are all numbers, money, percentages,
  // ranges or counts such as "30/30 vs 30/30", so figures line up.
  const number = String.raw`[−+-]?\$?\d[\d,]*(?:\.\d+)?%?`;
  const count = String.raw`\d+/\d+`;
  const numeric = new RegExp(
    `^(?:${count}(?: (?:vs|/) ${count})?|${number}(?: to ${number})?|n/a)$`,
  );
  const alignNumbers = (root) => {
    for (const table of root.querySelectorAll("table")) {
      const rows = [...table.tBodies].flatMap((body) => [...body.rows]);
      const columns = table.rows[0]?.cells.length ?? 0;
      for (let column = 1; column < columns; column++) {
        const cells = rows.map((row) => row.cells[column]).filter(Boolean);
        if (
          cells.length &&
          cells.every((cell) => numeric.test(cell.textContent.trim()))
        )
          for (const row of table.rows) row.cells[column]?.classList.add("num");
      }
    }
  };
  alignNumbers(document);
  // The benchmark loader replaces its snapshot tables after fetching reports.
  const results = document.getElementById("benchmark-results");
  if (results)
    new globalThis.MutationObserver(() => alignNumbers(results)).observe(
      results,
      {
        childList: true,
      },
    );

  for (const button of document.querySelectorAll("[data-copy-target]")) {
    const command = document.getElementById(button.dataset.copyTarget);
    const status = document.getElementById("copy-status");
    if (!command || !status) continue;
    button.hidden = false;
    const label = button.textContent.trim();
    let reset;
    button.addEventListener("click", async () => {
      try {
        await globalThis.navigator.clipboard.writeText(command.textContent);
        status.textContent = "Install command copied.";
        button.textContent = "Copied";
      } catch {
        const selection = globalThis.getSelection();
        const range = document.createRange();
        range.selectNodeContents(command);
        selection.removeAllRanges();
        selection.addRange(range);
        status.textContent =
          "Clipboard unavailable. Commands selected; copy them manually.";
        button.textContent = "Selected";
      }
      // Return to the idle label (and let the next copy announce again).
      globalThis.clearTimeout(reset);
      reset = globalThis.setTimeout(() => {
        button.textContent = label;
        status.textContent = "";
      }, 2000);
    });
  }

  // The docs menu is a <details>: open beside the page, collapsed on phones.
  // Follow the breakpoint when the window is resized, and close it on Escape.
  const menu = document.getElementById("site-nav");
  if (menu) {
    const narrow = globalThis.matchMedia("(max-width: 800px)");
    narrow.addEventListener("change", () => (menu.open = !narrow.matches));
    menu.addEventListener("keydown", (event) => {
      if (event.key !== "Escape" || !narrow.matches || !menu.open) return;
      menu.open = false;
      menu.querySelector("summary")?.focus();
    });
  }

  // One-time reveals: the hero transcript types itself and the run loop plays
  // one run, each the first time it scrolls into view. Without JS, or with
  // reduced motion, both stay as they are drawn.
  if (matches("(prefers-reduced-motion: reduce)")) return;
  const play = (element, start) => {
    element.classList.add("is-armed");
    const observer = new globalThis.IntersectionObserver(
      (entries) => {
        if (!entries.some((entry) => entry.isIntersecting)) return;
        observer.disconnect();
        start();
        element.classList.add("is-playing");
      },
      { threshold: 0.35 },
    );
    observer.observe(element);
  };

  for (const terminal of document.querySelectorAll(".terminal[data-reveal]"))
    play(terminal, () => {
      let at = 250;
      for (const line of terminal.querySelectorAll(".ln")) {
        // The run's verdict waits a beat, as if the agents were working.
        if (line.classList.contains("verdict")) at += 650;
        line.style.setProperty("--d", `${at}ms`);
        if (line.classList.contains("cmd")) {
          const length = line.textContent.length;
          line.style.setProperty("--n", String(length));
          at += length * 26 + 300;
        } else at += 55;
        // Pause before the second command.
        if (line.nextElementSibling?.classList.contains("gap")) at += 500;
      }
    });

  for (const figure of document.querySelectorAll("[data-loop]"))
    play(figure, () => {});
})();
