// Client-side search over the Jekyll-generated /search.json. No external
// service: the index is fetched from this site on first use.
(() => {
  const document = globalThis.document;
  const input = document?.getElementById("site-search-input");
  const box = input?.closest(".site-search");
  const list = document?.getElementById("site-search-results");
  const status = document?.getElementById("site-search-status");
  if (!input || !box || !list || !status) return;

  const maxResults = 8;
  let index;

  // Source Markdown and Liquid are indexed as written; drop the syntax noise.
  const plain = (text) =>
    text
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

  const hide = () => {
    list.hidden = true;
    input.removeAttribute("aria-expanded");
  };

  const show = (hits, query) => {
    list.replaceChildren();
    for (const { page, terms } of hits) {
      const item = document.createElement("li");
      const link = document.createElement("a");
      link.href = page.url;
      link.textContent = page.title;
      const text = document.createElement("span");
      text.textContent = snippet(page, terms);
      item.append(link, text);
      list.append(item);
    }
    if (!hits.length) {
      const item = document.createElement("li");
      item.className = "search-empty";
      item.textContent = `No pages match "${query}".`;
      list.append(item);
    }
    list.hidden = false;
    input.setAttribute("aria-expanded", "true");
    status.textContent = hits.length
      ? `${hits.length} ${hits.length === 1 ? "result" : "results"}`
      : "No results";
  };

  let latest = 0;
  const run = async () => {
    const query = input.value.trim();
    const ticket = ++latest;
    if (!query) {
      hide();
      status.textContent = "";
      return;
    }
    try {
      const pages = await load();
      if (ticket === latest) show(search(pages, query), query);
    } catch {
      index = undefined;
      if (ticket !== latest) return;
      list.replaceChildren();
      const item = document.createElement("li");
      item.className = "search-empty";
      item.textContent = "Search is unavailable right now.";
      list.append(item);
      list.hidden = false;
      status.textContent = "Search is unavailable";
    }
  };

  box.hidden = false;
  input.addEventListener(
    "focus",
    () =>
      load().catch(() => {
        index = undefined;
      }),
    { once: true },
  );
  input.addEventListener("input", run);
  input.addEventListener("keydown", (event) => {
    if (event.key === "Escape") {
      input.value = "";
      run();
    } else if (event.key === "ArrowDown" && !list.hidden) {
      list.querySelector("a")?.focus();
      event.preventDefault();
    }
  });
  list.addEventListener("keydown", (event) => {
    if (event.key === "Escape") {
      hide();
      input.focus();
    }
  });
  box.addEventListener("focusout", (event) => {
    if (!box.contains(event.relatedTarget)) hide();
  });
})();
