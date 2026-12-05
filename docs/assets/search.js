// Client-side search over the Jekyll-generated /search.json, in a dialog.
// No external service: the index is fetched from this site on first use.
(() => {
  const document = globalThis.document;
  const dialog = document?.getElementById("search-dialog");
  const input = document?.getElementById("site-search-input");
  const list = document?.getElementById("site-search-results");
  const status = document?.getElementById("site-search-status");
  if (!dialog || !input || !list || !status || !dialog.showModal) return;

  const maxResults = 8;
  let index;

  // The index holds text with HTML entities left in (strip_html keeps them),
  // plus any Liquid and Markdown syntax; decode and drop the noise.
  const entities = { amp: "&", lt: "<", gt: ">", quot: '"', "#39": "'" };
  const plain = (text) =>
    text
      .replace(/&(amp|lt|gt|quot|#39);/g, (_, name) => entities[name])
      .replace(/\{%.*?%\}|\{\{.*?\}\}/g, " ")
      .replace(/\]\([^)]*\)/g, " ")
      .replace(/[`*#>|[\]]/g, " ")
      .replace(/\s+/g, " ")
      .trim();

  const load = () => {
    index ??= globalThis
      .fetch(input.dataset.searchIndex)
      .then((response) => {
        if (!response.ok) throw new Error(String(response.status));
        return response.json();
      })
      .then((pages) =>
        pages.map((page) => {
          const content = plain(page.content);
          return {
            title: page.title,
            url: page.url,
            content,
            lowerTitle: page.title.toLowerCase(),
            lowerContent: content.toLowerCase(),
          };
        }),
      );
    return index;
  };

  const count = (text, term) => {
    let found = 0;
    for (
      let at = text.indexOf(term);
      at !== -1;
      at = text.indexOf(term, at + 1)
    )
      found++;
    return found;
  };

  const search = (pages, query) => {
    const terms = query.toLowerCase().split(/\s+/).filter(Boolean);
    return pages
      .map((page) => {
        let score = 0;
        for (const term of terms) {
          const inTitle = count(page.lowerTitle, term);
          const inContent = count(page.lowerContent, term);
          if (!inTitle && !inContent) return { page, score: 0 };
          score += inTitle * 10 + Math.min(inContent, 10);
        }
        return { page, score };
      })
      .filter((hit) => hit.score > 0)
      .sort((a, b) => b.score - a.score)
      .slice(0, maxResults)
      .map(({ page }) => ({ page, terms }));
  };

  const snippet = (page, terms) => {
    const at = page.lowerContent.indexOf(terms[0]);
    if (at < 0) return page.content.slice(0, 110);
    const start = Math.max(0, at - 40);
    return (
      (start ? "…" : "") +
      page.content.slice(start, at + 90) +
      (at + 90 < page.content.length ? "…" : "")
    );
  };

  const message = (text) => {
    list.replaceChildren();
    const item = document.createElement("li");
    item.className = "search-empty";
    item.textContent = text;
    list.append(item);
    list.hidden = false;
  };

  const show = (hits, query) => {
    list.replaceChildren();
    for (const { page, terms } of hits) {
      const item = document.createElement("li");
      const link = document.createElement("a");
      link.href = page.url;
      const title = document.createElement("strong");
      title.textContent = page.title;
      const text = document.createElement("span");
      text.textContent = snippet(page, terms);
      link.append(title, text);
      item.append(link);
      list.append(item);
    }
    if (!hits.length) message(`No pages match "${query}".`);
    list.hidden = false;
    status.textContent = hits.length
      ? `${hits.length} ${hits.length === 1 ? "result" : "results"}`
      : "No results";
  };

  let latest = 0;
  const run = async () => {
    const query = input.value.trim();
    const ticket = ++latest;
    if (!query) {
      list.hidden = true;
      list.replaceChildren();
      status.textContent = "";
      return;
    }
    try {
      const pages = await load();
      if (ticket === latest) show(search(pages, query), query);
    } catch {
      index = undefined;
      if (ticket !== latest) return;
      message("Search is unavailable right now.");
      status.textContent = "Search is unavailable";
    }
  };

  // Open from the header buttons, "/" or Cmd/Ctrl+K; the dialog returns
  // focus to whatever opened it when it closes.
  let opener;
  const open = () => {
    if (dialog.open) return;
    opener = document.activeElement;
    dialog.showModal();
    input.focus();
    input.select();
    load().catch(() => {
      index = undefined;
    });
  };
  const close = () => {
    if (dialog.open) dialog.close();
  };
  // The dialog restores focus itself in most browsers; this covers the rest
  // without pulling focus from anything chosen since.
  dialog.addEventListener("close", () => {
    const active = document.activeElement;
    if (!active || active === document.body) opener?.focus?.();
  });
  for (const button of document.querySelectorAll(".search-button"))
    button.addEventListener("click", open);
  dialog.querySelector(".search-close")?.addEventListener("click", close);
  // A click on the backdrop (outside the panel) closes the dialog.
  dialog.addEventListener("click", (event) => {
    if (event.target === dialog) close();
  });
  document.addEventListener("keydown", (event) => {
    const palette =
      (event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k";
    if (palette) {
      if (dialog.open) close();
      else open();
      event.preventDefault();
      return;
    }
    if (event.key !== "/" || event.metaKey || event.ctrlKey || event.altKey)
      return;
    const active = document.activeElement;
    if (
      dialog.open ||
      active?.isContentEditable ||
      /^(?:INPUT|TEXTAREA|SELECT)$/.test(active?.tagName)
    )
      return;
    open();
    event.preventDefault();
  });

  input.addEventListener("input", run);
  input.addEventListener("keydown", (event) => {
    const first = list.hidden ? null : list.querySelector("a");
    if (event.key === "Escape") {
      // A search field would clear itself first; Escape closes at once.
      close();
      event.preventDefault();
    } else if (event.key === "ArrowDown" && first) {
      first.focus();
      event.preventDefault();
    } else if (event.key === "Enter" && first) {
      // Enter opens the best match, as in most documentation search boxes.
      first.click();
      event.preventDefault();
    }
  });
  // Arrow keys, Home and End move between results; ArrowUp from the first
  // result returns to the box. Escape closes the dialog (native here).
  list.addEventListener("keydown", (event) => {
    const links = [...list.querySelectorAll("a")];
    const at = links.indexOf(document.activeElement);
    const target = {
      ArrowDown: links[at + 1],
      ArrowUp: at > 0 ? links[at - 1] : input,
      Home: links[0],
      End: links.at(-1),
    }[event.key];
    if (target) {
      target.focus();
      event.preventDefault();
    }
  });
  // Following a result to an anchor on this page leaves the dialog open
  // otherwise; close it on any result click.
  list.addEventListener("click", (event) => {
    if (event.target.closest?.("a")) close();
  });
})();
