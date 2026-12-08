// Figure Feed: reads data/feed.json, shows one card per paper, remembers what the
// reader kept or passed in this browser only.
(function () {
  "use strict";

  const $ = (s, el) => (el || document).querySelector(s);
  const main = $("#main");

  // ── Per-browser memory ──────────────────────────────────────────────────
  const store = {
    get(key, fallback) {
      try { const v = localStorage.getItem("ff:" + key); return v ? JSON.parse(v) : fallback; }
      catch (e) { return fallback; }
    },
    set(key, value) {
      try { localStorage.setItem("ff:" + key, JSON.stringify(value)); } catch (e) { /* private mode */ }
    },
  };
  // Links and images go into href and src, so only https URLs are used; anything else
  // (javascript:, data:) is dropped. A paper from storage or a backup file is rebuilt
  // from the fields the page reads, each of the type it expects.
  const safeUrl = (u) => {
    try { const url = new URL(String(u)); return url.protocol === "https:" && url.hostname ? url.href : null; }
    catch (e) { return null; }
  };
  const doiUrl = (doi) => "https://doi.org/" + encodeURI(doi);
  const str = (v) => (typeof v === "string" ? v : null);
  const isoDate = (v) => (typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : null);
  function cleanPaper(p) {
    if (!p || typeof p !== "object" || !str(p.doi) || !str(p.title)) return null;
    const figures = (Array.isArray(p.figures) ? p.figures : [])
      .filter((f) => f && safeUrl(f.url))
      .map((f) => ({ url: safeUrl(f.url), label: str(f.label) || "Figure", caption: str(f.caption) }));
    return {
      doi: p.doi, journal: str(p.journal) || "", title: p.title,
      link: safeUrl(p.link) || doiUrl(p.doi), published: isoDate(p.published), week: isoDate(p.week),
      summary: str(p.summary), figures,
      figure_kind: !figures.length ? "none" : p.figure_kind === "preview" ? "preview" : "full",
      licence: str(p.licence), figures_added: isoDate(p.figures_added),
    };
  }
  function cleanKept(obj) {
    const out = {};
    if (!obj || typeof obj !== "object") return out;
    for (const [doi, p] of Object.entries(obj)) {
      const c = cleanPaper(p);
      if (c && c.doi === doi) out[doi] = c;
    }
    return out;
  }

  const kept = cleanKept(store.get("kept", {}));   // doi -> paper (so Saved works for archived weeks)
  const passed = {};                               // doi -> date passed
  for (const [doi, d] of Object.entries(store.get("passed", {}) || {})) if (isoDate(d)) passed[doi] = d;
  let tab = store.get("tab", "week");
  let journals = new Set(store.get("journals", []));
  let figsOnly = store.get("figsOnly", false);
  // The search lasts for this visit only, so a forgotten one never hides new papers.
  let terms = [];

  let feed = null;
  let colours = {};
  let shorts = {};
  let openWeek = null;
  // Where the reader was: the paper at the top of the screen, so the place survives a
  // feed update adding or dropping cards above it. The pixel offset is the fallback.
  let place = store.get("place", null);
  if (place && place.tab === tab && tab === "earlier") openWeek = place.week || null;
  const weekCache = {};

  // ── Helpers ─────────────────────────────────────────────────────────────
  const esc = (s) => String(s == null ? "" : s).replace(/[&<>"']/g, (c) =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const fmtDate = (iso) => iso ? new Date(iso + "T00:00:00Z").toLocaleDateString(undefined,
    { day: "numeric", month: "short", timeZone: "UTC" }) : "";
  const weekLabel = (iso) => "Week of " + new Date(iso + "T00:00:00Z").toLocaleDateString(undefined,
    { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });

  // A search is words or "quoted phrases"; a paper matches when its title, summary or
  // journal holds every one of them, in any case.
  function parseQuery(q) {
    return (q.match(/"[^"]+"|\S+/g) || []).map((t) => t.replace(/"/g, "").toLowerCase()).filter(Boolean);
  }
  const matches = (p) => {
    const text = [p.title, p.summary, p.journal].join(" ").toLowerCase();
    return terms.every((t) => text.includes(t));
  };
  // Escapes text and marks the searched words in it.
  function hl(s) {
    if (!terms.length || !s) return esc(s);
    const re = new RegExp("(" + terms.map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|") + ")", "gi");
    return String(s).split(re).map((part, i) => (i % 2 ? `<mark>${esc(part)}</mark>` : esc(part))).join("");
  }

  function visible(p) {
    if (journals.size && !journals.has(p.journal)) return false;
    if (figsOnly && p.figure_kind === "none") return false;
    if (terms.length && !matches(p)) return false;
    return true;
  }

  // ── Cards ───────────────────────────────────────────────────────────────
  function figuresHtml(p) {
    const figures = (p.figures || []).filter((f) => safeUrl(f.url));
    if (!figures.length) {
      return `<div class="band" style="background:${esc(colours[p.journal] || "#334155")}"></div>`;
    }
    const n = figures.length;
    const slides = figures.map((f, i) => {
      const tag = p.figure_kind === "preview" ? "Preview"
        : `${esc(f.label)}<span class="fig-n">${figNumber(i, n)}</span>${f.caption ? " — " + esc(f.caption) : ""}`;
      return `<figure class="fig">
        <button class="fig-frame" data-view aria-label="View ${esc(f.label)} full screen">
          <img src="${esc(cardSrc(safeUrl(f.url)))}" data-full="${esc(safeUrl(f.url))}" alt="${esc(f.label + (f.caption ? ": " + f.caption : ""))}"
               loading="lazy" decoding="async" referrerpolicy="no-referrer"></button>
        <figcaption class="fig-tag">${tag}</figcaption></figure>`;
    }).join("");
    const arrows = n > 1 ? `<button class="fig-nav prev" data-nav="-1" aria-label="Previous figure">‹</button>`
      + `<button class="fig-nav next" data-nav="1" aria-label="Next figure">›</button>` : "";
    return `<div class="figs-wrap"><div class="figs">${slides}</div>${arrows}</div>`;
  }
  const figNumber = (i, n) => (n > 1 ? ` · ${i + 1}/${n}` : "");
  // Springer's full figures run to 2 MB; the same path serves a 685-pixel one at a sixth of
  // that, plenty for a card. The viewer shows it at once and fetches the full one behind it.
  const cardSrc = (url) => url.replace("//media.springernature.com/full/", "//media.springernature.com/lw685/");

  function cardHtml(p) {
    const isKept = !!kept[p.doi];
    const link = esc(safeUrl(p.link) || doiUrl(p.doi));
    const cls = p.figure_kind === "none" ? "text-only" : p.figure_kind === "preview" ? "preview" : "";
    const credit = p.figure_kind === "full" && p.licence
      ? `<div class="credit">Figures: <a href="${link}" target="_blank" rel="noopener">${esc(p.journal)}</a>, ${esc(p.licence)}</div>`
      : "";
    const fresh = p.figures_added && tab === "figs" ? `<span class="new">figures added ${fmtDate(p.figures_added)}</span> ·` : "";
    return `<article class="card ${cls}" data-doi="${esc(p.doi)}">
      ${figuresHtml(p)}
      <div class="body">
        <div class="meta"><span class="dot" style="background:${esc(colours[p.journal] || "#334155")}"></span>
          ${fresh}<span>${esc(p.journal)}</span>${p.published ? `<span>· ${fmtDate(p.published)}</span>` : ""}</div>
        <h2 class="title"><a href="${link}" target="_blank" rel="noopener">${hl(p.title)}</a></h2>
        ${p.summary ? `<p class="summary">${hl(p.summary)}</p>` : ""}
        ${credit}
      </div>
      <div class="acts">
        <button class="pass" data-act="pass">Ignore</button>
        <a class="open" href="${link}" target="_blank" rel="noopener">Open</a>
        <button class="keep" data-act="keep" aria-pressed="${isKept}">${isKept ? "Stored" : "Store"}</button>
      </div>
    </article>`;
  }

  function list(papers, { group = true, hidePassed = true, emptyText = "Nothing here yet." } = {}) {
    const shown = papers.filter((p) => visible(p) && !(hidePassed && passed[p.doi]));
    if (!shown.length && terms.length) return `<p class="empty">No papers here match “${esc($("#q").value.trim())}”.</p>`;
    if (!shown.length) return `<p class="empty">${esc(emptyText)}</p>`;
    let html = "", week = null;
    for (const p of shown) {
      if (group && p.week !== week) { week = p.week; html += `<h3 class="week-head">${weekLabel(week)}</h3>`; }
      html += cardHtml(p);
    }
    return html;
  }

  // ── Views ───────────────────────────────────────────────────────────────
  function render() {
    document.querySelectorAll(".tabs button").forEach((b) =>
      b.setAttribute("aria-selected", String(b.dataset.tab === tab)));
    const savedTab = $('[data-tab="saved"]');
    const nKept = Object.keys(kept).length;
    savedTab.innerHTML = "Saved" + (nKept ? `<span class="n">${nKept}</span>` : "");
    document.body.classList.toggle("no-filters", tab === "journals");
    if (!feed) return;

    if (tab === "week") {
      const latest = feed.weeks[0];
      const papers = feed.papers.filter((p) => p.week === latest);
      main.innerHTML = list(papers, { emptyText: "You've been through this week. New papers arrive daily." });
    } else if (tab === "figs") {
      const papers = feed.papers.filter((p) => p.figures_added)
        .sort((a, b) => (b.figures_added || "").localeCompare(a.figures_added || ""));
      main.innerHTML = `<p class="empty" style="padding:4px 0 10px;text-align:left">Earlier papers whose open-access figures have just come through PubMed Central.</p>`
        + list(papers, { group: false, hidePassed: false, emptyText: "No new figures yet. They arrive two to five weeks after a paper does." });
    } else if (tab === "saved") {
      const papers = Object.values(kept).sort((a, b) => (b.week || "").localeCompare(a.week || ""));
      main.innerHTML = `<div class="backup"><span>Saved papers live in this app only.</span>`
        + `<button data-backup>Back up</button><button data-restore>Restore</button></div>`
        + list(papers, { hidePassed: false, emptyText: "Store a paper (or swipe it right) and it stays here." });
    } else if (tab === "earlier") {
      renderEarlier();
    } else if (tab === "journals") {
      main.innerHTML = journalsHtml();
    }
  }

  // When each journal last had a paper added, longest gap first, so one that has gone
  // quiet stands out. Days count to today, not the build, so a stopped build shows too.
  function journalsHtml() {
    if (feed.journals.some((j) => j.last_added === undefined)) {
      return `<p class="empty">This list appears after the next feed update.</p>`;
    }
    const today = new Date().toISOString().slice(0, 10);
    const days = (j) => (Date.parse(today) - Date.parse(j.last_added)) / 864e5;
    const rows = [...feed.journals]
      .sort((a, b) => (a.last_added || "").localeCompare(b.last_added || "") || a.name.localeCompare(b.name))
      .map((j) => {
        const gap = !j.last_added ? "—" : days(j) < 1 ? "today" : days(j) < 2 ? "1 day" : `${days(j)} days`;
        return `<tr><td><span class="dot" style="background:${esc(j.colour)}"></span>${esc(j.name)}</td>`
          + `<td>${j.last_added ? fmtDate(j.last_added) : "None yet"}</td><td>${gap}</td></tr>`;
      }).join("");
    return `<table class="gaps"><thead><tr><th>Journal</th><th>Last added</th><th>Gap</th></tr></thead>`
      + `<tbody>${rows}</tbody></table>`;
  }

  async function renderEarlier() {
    if (openWeek) {
      let papers = feed.papers.filter((p) => p.week === openWeek);
      if (feed.archived.includes(openWeek)) {
        if (!weekCache[openWeek]) {
          main.innerHTML = `<p class="empty">Loading…</p>`;
          try { weekCache[openWeek] = await (await fetch(`data/weeks/${openWeek}.json`)).json(); }
          catch (e) { weekCache[openWeek] = []; }
        }
        papers = weekCache[openWeek];
        setTimeout(restorePlace);
      }
      main.innerHTML = `<button class="back" data-back>← All weeks</button>`
        + `<h3 class="week-head">${weekLabel(openWeek)}</h3>` + list(papers, { group: false, hidePassed: false });
      return;
    }
    const counts = {};
    feed.papers.forEach((p) => { if (!terms.length || visible(p)) counts[p.week] = (counts[p.week] || 0) + 1; });
    const noun = terms.length ? " matches" : " papers";
    const items = feed.weeks.slice(1).map((w) =>
      `<li><button data-week="${esc(w)}">${weekLabel(w)}<span class="n">${counts[w] ? counts[w] + noun
        : terms.length && !feed.archived.includes(w) ? "no matches" : "archive"}</span></button></li>`).join("");
    main.innerHTML = items ? `<ul class="weeks">${items}</ul>` : `<p class="empty">Earlier weeks appear here as the feed grows.</p>`;
  }

  function renderChips() {
    const chips = $("#chips");
    chips.innerHTML = `<button class="chip" data-j="" aria-pressed="${journals.size === 0}">All</button>` +
      feed.journals.map((j) => `<button class="chip" data-j="${esc(j.name)}" aria-pressed="${journals.has(j.name)}">
        <span class="dot" style="background:${esc(j.colour)}"></span>${esc(j.short)}</button>`).join("");
    $("#figsOnly").checked = figsOnly;
  }

  // ── Store / Ignore / Undo ────────────────────────────────────────────────
  let undo = null, toastTimer = null;
  function toast(msg, undoFn) {
    undo = undoFn;
    $("#toastMsg").textContent = msg;
    $("#undo").hidden = !undoFn;
    $("#toast").hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { $("#toast").hidden = true; undo = null; }, 5000);
  }

  function findPaper(doi) {
    return feed.papers.find((p) => p.doi === doi) || kept[doi]
      || Object.values(weekCache).flat().find((p) => p.doi === doi);
  }

  function act(card, what) {
    const doi = card.dataset.doi;
    const p = findPaper(doi);
    if (!p) return;
    if (what === "keep" && kept[doi] && tab !== "week") {     // un-keep in place
      delete kept[doi]; store.set("kept", kept);
      render(); toast("Removed from Saved", () => { kept[doi] = p; store.set("kept", kept); render(); });
      return;
    }
    const before = { k: kept[doi], s: passed[doi] };
    if (what === "keep") { kept[doi] = cleanPaper(p) || p; delete passed[doi]; }
    else { passed[doi] = new Date().toISOString().slice(0, 10); delete kept[doi]; }
    store.set("kept", kept); store.set("passed", passed);
    const leaves = tab === "week";
    const finish = () => render();
    if (leaves) { card.classList.add("gone", what); setTimeout(finish, 240); } else finish();
    toast(what === "keep" ? "Stored" : "Ignored", () => {
      if (before.k) kept[doi] = before.k; else delete kept[doi];
      if (before.s) passed[doi] = before.s; else delete passed[doi];
      store.set("kept", kept); store.set("passed", passed); render();
    });
  }

  // ── Reading place ───────────────────────────────────────────────────────
  const headerH = () => $(".top").getBoundingClientRect().height;
  function savePlace() {
    if (!feed || place) return;                       // not until the last place is applied
    const top = headerH();
    const card = [...main.querySelectorAll(".card")].find((c) => c.getBoundingClientRect().bottom > top + 1);
    store.set("place", { tab, week: openWeek, y: Math.round(window.scrollY),
      doi: card ? card.dataset.doi : null, off: card ? Math.round(card.getBoundingClientRect().top - top) : 0 });
  }
  // Figure frames hold their size before the image loads, so this one scroll stays right.
  function restorePlace() {
    if (!place) return;
    if (place.tab !== tab || (place.week || null) !== openWeek) { place = null; return; }
    if (tab === "earlier" && feed.archived.includes(openWeek) && !weekCache[openWeek]) return;   // still loading
    const { doi, off, y } = place;
    place = null;
    const card = doi && main.querySelector(`.card[data-doi="${CSS.escape(doi)}"]`);
    if (card) window.scrollTo(0, window.scrollY + card.getBoundingClientRect().top - headerH() - off);
    else window.scrollTo(0, y);
  }
  let placeTimer = null;
  window.addEventListener("scroll", () => { clearTimeout(placeTimer); placeTimer = setTimeout(savePlace, 400); }, { passive: true });
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "hidden") savePlace(); });
  window.addEventListener("pagehide", savePlace);

  // ── Back up / restore ────────────────────────────────────────────────────
  // Saved papers live in this browser's storage, which goes when the app is removed.
  // A backup is a JSON file the reader keeps (Files, Drive, email); Restore merges it back.
  async function backup() {
    const data = { app: "figure-feed", version: 1, exported: new Date().toISOString(), kept, passed };
    const name = `figure-feed-saved-${new Date().toISOString().slice(0, 10)}.json`;
    const file = new File([JSON.stringify(data)], name, { type: "application/json" });
    if (navigator.canShare && navigator.canShare({ files: [file] })) {
      try { await navigator.share({ files: [file], title: "Figure Feed: saved papers" }); return; }
      catch (e) { if (e.name === "AbortError") return; }
    }
    const a = document.createElement("a");
    a.href = URL.createObjectURL(file); a.download = name;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 10000);
  }

  function restore(file) {
    const reader = new FileReader();
    reader.onload = () => {
      let data;
      try { data = JSON.parse(reader.result); } catch (e) { data = null; }
      if (!data || data.app !== "figure-feed" || typeof data.kept !== "object" || !data.kept) {
        toast("Not a Figure Feed backup"); return;
      }
      const before = { k: { ...kept }, s: { ...passed } };
      let n = 0;
      for (const [doi, p] of Object.entries(cleanKept(data.kept))) {
        if (!kept[doi]) { kept[doi] = p; delete passed[doi]; n++; }
      }
      const restored = data.passed && typeof data.passed === "object" ? data.passed : {};
      for (const [doi, d] of Object.entries(restored)) {
        if (!kept[doi] && !passed[doi] && isoDate(d)) passed[doi] = d;
      }
      store.set("kept", kept); store.set("passed", passed); render();
      toast(n ? `Restored ${n} paper${n === 1 ? "" : "s"}` : "Nothing new in that backup", () => {
        for (const k of Object.keys(kept)) delete kept[k];
        for (const k of Object.keys(passed)) delete passed[k];
        Object.assign(kept, before.k); Object.assign(passed, before.s);
        store.set("kept", kept); store.set("passed", passed); render();
      });
    };
    reader.readAsText(file);
  }
  const picker = document.createElement("input");
  picker.type = "file"; picker.accept = ".json,application/json"; picker.hidden = true;
  picker.addEventListener("change", () => { if (picker.files[0]) restore(picker.files[0]); picker.value = ""; });
  document.body.appendChild(picker);

  // ── Events ──────────────────────────────────────────────────────────────
  document.addEventListener("click", (e) => {
    const t = e.target;
    const tabBtn = t.closest(".tabs button");
    if (tabBtn) { tab = tabBtn.dataset.tab; openWeek = null; store.set("tab", tab); render(); window.scrollTo(0, 0); return; }
    const chip = t.closest(".chip");
    if (chip) {
      const j = chip.dataset.j;
      if (!j) journals.clear(); else if (journals.has(j)) journals.delete(j); else journals.add(j);
      store.set("journals", [...journals]); renderChips(); render(); return;
    }
    const actBtn = t.closest("[data-act]");
    if (actBtn) { act(actBtn.closest(".card"), actBtn.dataset.act); return; }
    const wk = t.closest("[data-week]");
    if (wk) { openWeek = wk.dataset.week; render(); window.scrollTo(0, 0); return; }
    if (t.closest("[data-back]")) { openWeek = null; render(); return; }
    if (t.closest("[data-backup]")) { backup(); return; }
    if (t.closest("[data-restore]")) { picker.click(); return; }
    const nav = t.closest("[data-nav]");
    if (nav) {
      const strip = nav.parentElement.querySelector(".figs");
      strip.scrollBy({ left: Number(nav.dataset.nav) * strip.clientWidth, behavior: "smooth" });
      return;
    }
    const frame = t.closest("[data-view]");
    if (frame) { openViewer(frame); return; }
    const tag = t.closest(".fig-tag");
    if (tag) { tag.classList.toggle("open"); return; }
  });

  // Opens the viewer on the slides still in the strip; broken links have dropped out.
  // Coming back, the strip shows the figure the reader ended on.
  function openViewer(frame) {
    const strip = frame.closest(".figs");
    const p = findPaper(frame.closest(".card").dataset.doi);
    if (!p) return;
    const shown = [...strip.querySelectorAll("img")].map((im) => im.dataset.full);
    const figures = p.figures.filter((f) => shown.includes(safeUrl(f.url)))
      .map((f) => ({ url: safeUrl(f.url), small: cardSrc(safeUrl(f.url)), label: f.label, caption: f.caption }));
    const start = shown.indexOf(frame.querySelector("img").dataset.full);
    FigureViewer.open(figures, start, { title: p.title, link: safeUrl(p.link) || doiUrl(p.doi) },
      (i) => strip.scrollTo({ left: i * strip.clientWidth, behavior: "instant" }));
  }
  // Looks: technical (default), dark, light — the Plexus palette.
  const LOOKS = ["technical", "dark", "light"];
  const BARS = { technical: "#2b130b", dark: "#1a1210", light: "#993C1D" };
  let look = store.get("look", "technical");
  function applyLook() {
    if (!LOOKS.includes(look)) look = "technical";
    document.documentElement.dataset.look = look;
    document.querySelectorAll(".looks button").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.look === look)));
    document.querySelector('meta[name="theme-color"]').content = BARS[look];
  }
  applyLook();

  // ── Menu: search and colour ──────────────────────────────────────────────
  const menu = $("#menu"), menuBtn = $("#menuBtn");
  function showMenu(open) {
    // Sits just under the brand bar, which clips anything inside it to its own height.
    if (open) menu.style.top = ($(".bar").getBoundingClientRect().bottom - $(".top").getBoundingClientRect().top - 4) + "px";
    menu.hidden = !open; menuBtn.setAttribute("aria-expanded", String(open)); }
  menuBtn.addEventListener("click", () => showMenu(menu.hidden));
  document.addEventListener("click", (e) => { if (!menu.hidden && !e.target.closest(".menu, .menu-btn")) showMenu(false); });
  document.addEventListener("keydown", (e) => { if (e.key === "Escape") showMenu(false); });
  $(".looks").addEventListener("click", (e) => {
    const b = e.target.closest("[data-look]");
    if (b) { look = b.dataset.look; store.set("look", look); applyLook(); }
  });
  // Hiding the search box also clears the search, so nothing is filtered out of sight.
  $("#searchToggle").addEventListener("click", () => {
    const search = $("#search"), q = $("#q");
    search.hidden = !search.hidden;
    $("#searchToggle").textContent = search.hidden ? "Search" : "Hide search";
    showMenu(false);
    if (search.hidden) {
      if (q.value) { q.value = ""; terms = []; render(); }
    } else q.focus();
  });

  $("#journalsBtn").addEventListener("click", () => {
    tab = "journals"; openWeek = null; store.set("tab", tab);
    showMenu(false); render(); window.scrollTo(0, 0);
  });

  // Report an issue. Send posts the text to a Google Form, so no one needs an account;
  // a scheduled run of the feed workflow files new responses as GitHub issues
  // (feed/inbox.py). "Open on GitHub" is the instant route for anyone signed in there.
  // The draft stays on the phone until it is sent, so closing the form loses nothing.
  // The page's Content-Security-Policy (index.html) allows this one address: change both.
  const FORM = "https://docs.google.com/forms/d/e/1FAIpQLSe13ck4V5mSSzRA2rXX3-O_gnjr1pEKowbAg__3c_sxQFwgDQ/formResponse";
  const FORM_TITLE = "entry.1016367196", FORM_BODY = "entry.1563965534";
  const ISSUES = "https://github.com/sbwilson91/figure-feed/issues/new";
  const report = $("#report"), rTitle = $("#rTitle"), rBody = $("#rBody");
  const rSend = $("#rSend"), rGitHub = $("#rGitHub");
  const draft = store.get("issueDraft", {});
  rTitle.value = str(draft.title) || ""; rBody.value = str(draft.body) || "";
  let sending = false;
  // The description, then what the app was doing, which helps when the issue is a bug.
  // Long reports are cut short: GitHub refuses very long addresses.
  const issueBody = () => rBody.value.trim().slice(0, 5000) + "\n\n```\n" + [
    "Tab: " + tab, "Look: " + look,
    "Feed built: " + (feed ? feed.generated : "not loaded"),
    "Installed app: " + (matchMedia("(display-mode: standalone)").matches ? "yes" : "no"),
    "Browser: " + navigator.userAgent,
  ].join("\n") + "\n```";
  const syncReport = () => {
    const ready = !!rTitle.value.trim();
    rSend.disabled = !ready || sending;
    rGitHub.setAttribute("aria-disabled", String(!ready));
    // A real link, kept up to date as the reader types: installed apps on some phones
    // ignore window.open, but always follow a tapped link.
    if (ready) rGitHub.href = ISSUES + "?title=" + encodeURIComponent(rTitle.value.trim()) +
      "&body=" + encodeURIComponent(issueBody() + "\n<sub>Sent from Figure Feed</sub>");
    else rGitHub.removeAttribute("href");
    store.set("issueDraft", { title: rTitle.value, body: rBody.value });
  };
  const doneReport = (msg) => { rTitle.value = ""; rBody.value = ""; syncReport(); report.close(); toast(msg); };
  rTitle.addEventListener("input", syncReport); rBody.addEventListener("input", syncReport);
  rTitle.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); rBody.focus(); } });
  $("#reportBtn").addEventListener("click", () => {
    showMenu(false); syncReport(); report.showModal(); (rTitle.value ? rBody : rTitle).focus();
  });
  $("#rCancel").addEventListener("click", () => report.close());
  report.addEventListener("click", (e) => { if (e.target === report) report.close(); });   // tap outside
  rGitHub.addEventListener("click", (e) => {
    if (!rTitle.value.trim()) { e.preventDefault(); rTitle.focus(); return; }
    setTimeout(() => doneReport("Opened on GitHub"), 0);   // clear once the link is followed
  });
  rSend.addEventListener("click", () => {
    if (!rTitle.value.trim() || sending) return;
    sending = true; rSend.textContent = "Sending…"; syncReport();
    const data = new URLSearchParams({ [FORM_TITLE]: rTitle.value.trim(), [FORM_BODY]: issueBody() });
    // Google sends no CORS headers, so the reply can't be read: a request that reaches
    // Google counts as sent, and only a failed connection is reported.
    fetch(FORM, { method: "POST", mode: "no-cors", body: data })
      .then(() => doneReport("Sent, thank you"))
      .catch(() => toast("Couldn't send: check your connection. Your text is kept."))
      .finally(() => { sending = false; rSend.textContent = "Send"; syncReport(); });
  });

  let qTimer = null;
  $("#q").addEventListener("input", (e) => {
    clearTimeout(qTimer);
    qTimer = setTimeout(() => { terms = parseQuery(e.target.value); render(); window.scrollTo(0, 0); }, 150);
  });
  $("#q").addEventListener("keydown", (e) => { if (e.key === "Enter") e.target.blur(); });   // closes the phone keyboard

  $("#figsOnly").addEventListener("change", (e) => { figsOnly = e.target.checked; store.set("figsOnly", figsOnly); render(); });
  $("#undo").addEventListener("click", () => { if (undo) undo(); undo = null; $("#toast").hidden = true; });

  // Swipe the text of a card: right keeps, left passes. The figure strip scrolls instead.
  let sx = 0, sy = 0, swCard = null;
  main.addEventListener("touchstart", (e) => {
    const body = e.target.closest(".body");
    swCard = body ? body.closest(".card") : null;
    if (swCard) { sx = e.touches[0].clientX; sy = e.touches[0].clientY; }
  }, { passive: true });
  main.addEventListener("touchmove", (e) => {
    if (!swCard) return;
    const dx = e.touches[0].clientX - sx, dy = e.touches[0].clientY - sy;
    if (Math.abs(dx) > Math.abs(dy)) swCard.style.transform = `translateX(${dx * 0.6}px)`;
  }, { passive: true });
  main.addEventListener("touchend", (e) => {
    if (!swCard) return;
    const card = swCard; swCard = null;
    const dx = e.changedTouches[0].clientX - sx, dy = e.changedTouches[0].clientY - sy;
    card.style.transform = "";
    if (Math.abs(dx) > 80 && Math.abs(dx) > 2 * Math.abs(dy)) act(card, dx > 0 ? "keep" : "pass");
  });

  // Broken figure links: drop the slide; a card with none left becomes a text card.
  main.addEventListener("error", (e) => {
    if (e.target.tagName !== "IMG") return;
    const strip = e.target.closest(".figs");
    if (!strip) return;
    if (e.target.getAttribute("src") !== e.target.dataset.full) { e.target.src = e.target.dataset.full; return; }
    e.target.closest(".fig").remove();
    const n = strip.children.length;
    const wrap = strip.parentElement;
    if (!n) {
      const card = strip.closest(".card");
      const p = findPaper(card.dataset.doi);
      wrap.outerHTML = `<div class="band" style="background:${esc(colours[p && p.journal] || "#334155")}"></div>`;
      card.classList.add("text-only");
      return;
    }
    strip.querySelectorAll(".fig-n").forEach((el, i) => { el.textContent = figNumber(i, n); });
    if (n === 1) wrap.querySelectorAll(".fig-nav").forEach((b) => b.remove());
  }, true);

  // ── Load ────────────────────────────────────────────────────────────────
  // Passed papers are forgotten after six months, like the feed itself.
  const cutoff = new Date(Date.now() - 183 * 864e5).toISOString().slice(0, 10);
  for (const d in passed) if (passed[d] < cutoff) delete passed[d];
  store.set("passed", passed);

  fetch("data/feed.json", { cache: "no-cache" })
    .then((r) => r.json())
    .then((data) => {
      feed = data;
      data.journals.forEach((j) => { colours[j.name] = j.colour; shorts[j.name] = j.short; });
      const nFigs = data.papers.filter((p) => p.figures_added).length;
      const figTab = $('[data-tab="figs"]');
      if (nFigs) figTab.innerHTML = `New figures<span class="n">${nFigs}</span>`;
      $("#stamp").textContent = "Updated " + new Date(data.generated).toLocaleDateString(undefined, { day: "numeric", month: "short" });
      if (openWeek && !data.weeks.includes(openWeek)) openWeek = null;   // aged out
      renderChips(); render();
      requestAnimationFrame(restorePlace);
    })
    .catch(() => { main.innerHTML = `<p class="empty">Couldn't load the feed. Check your connection and reload.</p>`; });

  // A phone keeps an installed app open in the background for days. When it comes back
  // to the front, check (at most every 30 minutes) whether a newer feed has been built,
  // and reload if so; the reload also picks up any new version of the app itself.
  let lastCheck = Date.now();
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState !== "visible" || !feed || Date.now() - lastCheck < 30 * 60e3) return;
    lastCheck = Date.now();
    fetch("data/feed.json", { cache: "no-cache" }).then((r) => r.json())
      .then((data) => { if (data.generated !== feed.generated) location.reload(); })
      .catch(() => {});
  });

  if ("serviceWorker" in navigator) {
    window.addEventListener("load", () => navigator.serviceWorker.register("sw.js").catch(() => {}));
  }
})();
