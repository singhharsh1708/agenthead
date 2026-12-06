// Enhance the readable static site; navigation and examples need no JavaScript.
(() => {
  const document = globalThis.document;
  const media = (query) => globalThis.matchMedia(query);

  // Theme: the <head> script has already set data-theme (saved choice, else
  // the system's). The Theme button steps through system, the other theme,
  // this theme by choice, and back to system, so the first press always
  // changes the colours; its name ends with the setting ("Theme: system").
  // Until a choice is saved, a change of the system theme is followed.
  const root = document.documentElement;
  const toggle = document.querySelector(".theme-toggle");
  const state = toggle?.querySelector(".theme-state");
  const dark = media("(prefers-color-scheme: dark)");
  const colors = { light: "#f5f7f8", dark: "#0b0d10" };
  const metas = [...document.querySelectorAll('meta[name="theme-color"]')].map(
    (meta) => [meta, meta.media, meta.content],
  );
  const saved = () => {
    try {
      const value = globalThis.localStorage.getItem("agenthead-theme");
      return value === "light" || value === "dark" ? value : null;
    } catch {
      return null;
    }
  };
  const system = () => (dark.matches ? "dark" : "light");
  let choice = saved();
  const applyTheme = () => {
    const theme = choice ?? system();
    root.dataset.theme = theme;
    if (state) state.textContent = `: ${choice ?? "system"}`;
    // A choice also sets the browser chrome colour; system restores the
    // media-matched pair from <head>.
    for (const [meta, mediaText, content] of metas) {
      if (choice) {
        meta.removeAttribute("media");
        meta.content = colors[theme];
      } else {
        meta.media = mediaText;
        meta.content = content;
      }
    }
  };
  applyTheme();
  dark.addEventListener("change", () => {
    if (!choice) applyTheme();
  });
  globalThis.addEventListener("storage", (event) => {
    if (event.key !== "agenthead-theme") return;
    choice = saved();
    applyTheme();
  });
  if (toggle) {
    const reduce = globalThis.matchMedia?.("(prefers-reduced-motion: reduce)");
    toggle.addEventListener("click", () => {
      const current = system();
      const other = current === "dark" ? "light" : "dark";
      choice = choice === null ? other : choice === current ? null : current;
      try {
        if (choice) globalThis.localStorage.setItem("agenthead-theme", choice);
        else globalThis.localStorage.removeItem("agenthead-theme");
      } catch {
        // Storage can be blocked; the choice then lasts for this page only.
      }
      // Cross-fade the whole page as one image, so every element changes
      // together; without view transitions, switch instantly.
      if (document.startViewTransition && !reduce?.matches) {
        document.startViewTransition(() => applyTheme());
      } else {
        applyTheme();
      }
    });
  }

  // Header: it gains its border once the page has scrolled.
  const header = document.querySelector(".site-header");
  const narrowHeader = media("(max-width: 899px)");
  if (header) {
    const scrolled = () =>
      header.classList.toggle("is-scrolled", globalThis.scrollY > 4);
    scrolled();
    globalThis.addEventListener("scroll", scrolled, { passive: true });
  }

  // Product and Docs menus: disclosure buttons. Click, Enter or Space
  // toggles; ArrowDown opens and moves into the panel; arrows, Home and End
  // move between links; Escape closes and returns to the button. Focus is
  // not trapped: tabbing out closes the panel. With a fine pointer on a wide
  // screen the panels also open on hover. In the phone sheet they expand in
  // place, each on its own, and stay open until toggled or the sheet closes.
  const items = [...document.querySelectorAll(".nav-item.has-menu")];
  const links = (item) => [...item.querySelectorAll(".nav-panel a")];
  const setOpen = (item, open) => {
    item.classList.toggle("is-open", open);
    item.querySelector(".nav-trigger")?.setAttribute("aria-expanded", open);
    if (!open) item.hoverOpened = false;
  };
  const closeAll = (except) => {
    for (const item of items) if (item !== except) setOpen(item, false);
  };
  const hover = media("(hover: hover) and (pointer: fine)");
  for (const item of items) {
    const trigger = item.querySelector(".nav-trigger");
    if (!trigger) continue;
    let timer;
    trigger.addEventListener("click", () => {
      // A click on a menu that hover just opened keeps it open.
      if (item.hoverOpened) {
        item.hoverOpened = false;
        return;
      }
      const open = !item.classList.contains("is-open");
      if (!narrowHeader.matches) closeAll(item);
      setOpen(item, open);
    });
    item.addEventListener("pointerenter", () => {
      if (!hover.matches || narrowHeader.matches) return;
      globalThis.clearTimeout(timer);
      timer = globalThis.setTimeout(() => {
        if (item.classList.contains("is-open")) return;
        closeAll(item);
        setOpen(item, true);
        item.hoverOpened = true;
        globalThis.setTimeout(() => (item.hoverOpened = false), 400);
      }, 80);
    });
    item.addEventListener("pointerleave", () => {
      if (!hover.matches || narrowHeader.matches) return;
      globalThis.clearTimeout(timer);
      timer = globalThis.setTimeout(() => {
        if (!item.contains(document.activeElement)) setOpen(item, false);
      }, 180);
    });
    item.addEventListener("keydown", (event) => {
      const list = links(item);
      const at = list.indexOf(document.activeElement);
      const next = {
        ArrowDown: list[(at + 1) % list.length],
        ArrowUp: list[(at - 1 + list.length) % list.length],
        Home: list[0],
        End: list.at(-1),
      }[event.key];
      if (event.key === "Escape" && item.classList.contains("is-open")) {
        // The first Escape closes the menu; the next one closes the sheet.
        setOpen(item, false);
        trigger.focus();
        event.preventDefault();
        event.stopPropagation();
      } else if (event.target === trigger && event.key === "ArrowDown") {
        closeAll(item);
        setOpen(item, true);
        list[0]?.focus();
        event.preventDefault();
      } else if (at >= 0 && next) {
        next.focus();
        event.preventDefault();
      } else if (
        event.target === trigger &&
        !narrowHeader.matches &&
        (event.key === "ArrowRight" || event.key === "ArrowLeft")
      ) {
        // Move between the top-level entries of the bar.
        const top = [
          ...document.querySelectorAll(".nav-list > li > :first-child"),
        ];
        const index = top.indexOf(trigger);
        const step = event.key === "ArrowRight" ? 1 : -1;
        top[(index + step + top.length) % top.length]?.focus();
        event.preventDefault();
      }
    });
    item.addEventListener("focusout", (event) => {
      if (!narrowHeader.matches && !item.contains(event.relatedTarget))
        setOpen(item, false);
    });
  }
  document.addEventListener("click", (event) => {
    if (!narrowHeader.matches && !event.target.closest?.(".nav-item.has-menu"))
      closeAll();
  });

  // Phones: the menu button opens a full-screen sheet. Escape, a link or a
  // wider window closes it; the page behind does not scroll.
  const menuButton = document.querySelector(".menu-button");
  const sheet = document.getElementById("site-menu");
  const setSheet = (open) => {
    if (!open) closeAll();
    header?.classList.toggle("menu-open", open);
    root.classList.toggle("menu-locked", open);
    menuButton?.setAttribute("aria-expanded", String(open));
    menuButton?.setAttribute("aria-label", open ? "Close menu" : "Menu");
  };
  menuButton?.addEventListener("click", () => {
    const open = menuButton.getAttribute("aria-expanded") !== "true";
    setSheet(open);
    if (open) sheet?.querySelector("a, button")?.focus();
  });
  sheet?.addEventListener("click", (event) => {
    if (event.target.closest?.("a")) setSheet(false);
  });
  document.addEventListener("keydown", (event) => {
    if (event.key !== "Escape" || !header?.classList.contains("menu-open"))
      return;
    setSheet(false);
    menuButton?.focus();
  });
  narrowHeader.addEventListener("change", () => {
    setSheet(false);
    closeAll();
  });

  // Tabs ([data-tabs]): roving tabindex, arrows, Home and End; activation
  // follows focus. Panels keep their place in the grid, so nothing moves.
  for (const group of document.querySelectorAll("[data-tabs]")) {
    const tabs = [...group.querySelectorAll('[role="tab"]')];
    const select = (tab) => {
      for (const other of tabs) {
        const selected = other === tab;
        other.setAttribute("aria-selected", String(selected));
        other.tabIndex = selected ? 0 : -1;
        document
          .getElementById(other.getAttribute("aria-controls"))
          ?.classList.toggle("is-active", selected);
      }
    };
    for (const tab of tabs) {
      tab.addEventListener("click", () => select(tab));
      tab.addEventListener("keydown", (event) => {
        const at = tabs.indexOf(tab);
        const next = {
          ArrowRight: tabs[(at + 1) % tabs.length],
          ArrowLeft: tabs[(at - 1 + tabs.length) % tabs.length],
          Home: tabs[0],
          End: tabs.at(-1),
        }[event.key];
        if (!next) return;
        select(next);
        next.focus();
        event.preventDefault();
      });
    }
  }

  // Kramdown leaves ordinary Markdown tables unwrapped. Keep wide CLI and
  // reference tables inside the text column, with native table semantics.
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
  const alignNumbers = (scope) => {
    for (const table of scope.querySelectorAll("table")) {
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
      { childList: true },
    );

  // Copy: install and setup commands name their source with
  // data-copy-target; every documentation code block gets its own button.
  const status = document.getElementById("copy-status");
  const copy = (button, source, label) => {
    let reset;
    button.addEventListener("click", async () => {
      try {
        await globalThis.navigator.clipboard.writeText(
          source.textContent.replace(/\n$/, ""),
        );
        if (status) status.textContent = "Copied to the clipboard.";
        button.textContent = "Copied";
      } catch {
        const selection = globalThis.getSelection();
        const range = document.createRange();
        range.selectNodeContents(source);
        selection.removeAllRanges();
        selection.addRange(range);
        if (status)
          status.textContent =
            "Clipboard unavailable. The text is selected; copy it manually.";
        button.textContent = "Selected";
      }
      // Return to the idle label (and let the next copy announce again).
      globalThis.clearTimeout(reset);
      reset = globalThis.setTimeout(() => {
        button.textContent = label;
        if (status) status.textContent = "";
      }, 2000);
    });
  };
  for (const button of document.querySelectorAll("[data-copy-target]")) {
    const source = document.getElementById(button.dataset.copyTarget);
    if (source) copy(button, source, button.textContent.trim());
  }
  for (const block of document.querySelectorAll(".prose .highlighter-rouge")) {
    const source = block.querySelector("code");
    if (!source) continue;
    const button = document.createElement("button");
    button.type = "button";
    button.className = "code-copy";
    button.textContent = "Copy";
    button.setAttribute("aria-label", "Copy code");
    block.append(button);
    copy(button, source, "Copy");
  }

  // Heading links for the mouse; the contents list is the keyboard route.
  for (const heading of document.querySelectorAll(
    ".prose h2[id], .prose h3[id]",
  )) {
    const anchor = document.createElement("a");
    anchor.className = "heading-anchor";
    anchor.href = `#${heading.id}`;
    anchor.textContent = "#";
    anchor.tabIndex = -1;
    anchor.setAttribute("aria-hidden", "true");
    heading.append(anchor);
  }

  // The docs menu and the contents are <details>: open beside the page,
  // collapsed above it on narrow screens. Follow the breakpoints on resize,
  // and close them on Escape.
  const collapsible = [
    [document.getElementById("site-nav"), media("(max-width: 899px)")],
    [document.getElementById("page-toc"), media("(max-width: 1239px)")],
  ];
  for (const [details, narrow] of collapsible) {
    if (!details) continue;
    narrow.addEventListener("change", () => (details.open = !narrow.matches));
    details.addEventListener("keydown", (event) => {
      if (event.key !== "Escape" || !narrow.matches || !details.open) return;
      details.open = false;
      details.querySelector("summary")?.focus();
    });
  }

  // Contents: mark the section being read. Each heading is "current" from
  // when it passes the top quarter of the window until the next one does.
  const toc = document.getElementById("page-toc");
  if (toc) {
    const entries = [...toc.querySelectorAll("a")]
      .map((link) => [
        link,
        document.getElementById(decodeURIComponent(link.hash.slice(1))),
      ])
      .filter(([, heading]) => heading);
    let current;
    let queued = false;
    const mark = () => {
      queued = false;
      const line = globalThis.innerHeight * 0.25;
      let active = entries[0];
      for (const entry of entries)
        if (entry[1].getBoundingClientRect().top <= line) active = entry;
      if (active === current) return;
      current?.[0].removeAttribute("aria-current");
      active?.[0].setAttribute("aria-current", "true");
      current = active;
    };
    globalThis.addEventListener(
      "scroll",
      () => {
        if (queued) return;
        queued = true;
        globalThis.requestAnimationFrame(mark);
      },
      { passive: true },
    );
    mark();
  }

  // One-time replay: the run loop plays one run (BLOCK, fix, SHIP) the first
  // time it scrolls into view. Without JS, or with reduced motion, it stays
  // as drawn.
  if (media("(prefers-reduced-motion: reduce)").matches) return;
  for (const figure of document.querySelectorAll("[data-loop]")) {
    figure.classList.add("is-armed");
    const observer = new globalThis.IntersectionObserver(
      (seen) => {
        if (!seen.some((entry) => entry.isIntersecting)) return;
        observer.disconnect();
        figure.classList.add("is-playing");
      },
      { threshold: 0.35 },
    );
    observer.observe(figure);
  }
})();
