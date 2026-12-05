// Enhance the readable static site; navigation and examples need no JavaScript.
(() => {
  const document = globalThis.document;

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
})();
