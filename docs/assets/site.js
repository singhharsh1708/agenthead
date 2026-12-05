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
})();
