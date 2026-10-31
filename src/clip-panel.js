(() => {
  const PANEL_ID = "reclip-clip-panel";
  const MIN_LENGTH_MS = 5000;
  const MAX_LENGTH_MS = 60000;
  const DEFAULT_LENGTH_MS = 15000;
  const WINDOW_SIZE_MS = 120000;
  const MAX_TITLE_LENGTH = 140;
  const TILE_ASPECT = 16 / 9;
  const AUTO_PAN_EDGE_PX = 18;
  const AUTO_PAN_MS_PER_FRAME = 400;
  const DRAG_SEEK_INTERVAL_MS = 150;
  const CLICK_SLOP_PX = 4;

  let panel = null;
  let refs = null;
  let deps = null;
  let state = null;
  let storyboard = null;
  let drag = null;
  let lastDragSeekAt = 0;
  let adWatchTimer = 0;

  window.ReclipClipPanel = { open, close, isOpen };

  function isOpen() {
    return Boolean(panel && panel.isConnected);
  }

  function open(options) {
    close();
    deps = options;
    const page = deps.getPageState();
    const durationMs = Math.floor(Number(page.video.duration || 0) * 1000);
    const startMs = clamp(
      Math.floor(Number(page.video.currentTime || 0) * 1000),
      0,
      Math.max(0, durationMs - Math.min(DEFAULT_LENGTH_MS, durationMs))
    );
    const endMs = Math.min(durationMs, startMs + DEFAULT_LENGTH_MS);

    state = {
      videoId: page.video.videoId,
      durationMs,
      startMs,
      endMs,
      windowStartMs: 0,
      title: "",
      loggedIn: page.config.loggedIn,
      saving: false,
      error: "",
      clipUrl: "",
      copied: false,
      inAd: false
    };
    state = { ...state, windowStartMs: windowStartFor(state, startMs, endMs) };
    storyboard = parseStoryboardSpec(deps.getStoryboardSpec(), durationMs);

    const host = deps.findHost();
    if (!host) {
      return false;
    }

    buildPanel();
    host.prepend(panel);
    render();
    renderTiles();
    previewRange({ seek: true });
    panel.scrollIntoView({ block: "nearest", behavior: "smooth" });
    adWatchTimer = setInterval(syncAdState, 1000);
    loadAccount();
    if (state.loggedIn && canClip()) {
      refs.title.focus({ preventScroll: true });
    }
    return true;
  }

  function close() {
    clearInterval(adWatchTimer);
    adWatchTimer = 0;
    drag = null;
    if (panel) {
      panel.remove();
      deps?.onClose?.();
    }
    panel = null;
    refs = null;
    state = null;
    storyboard = null;
  }

  function setState(patch) {
    state = { ...state, ...patch };
    render();
  }

  function canClip() {
    return state.durationMs >= MIN_LENGTH_MS;
  }

  function windowSizeMs() {
    return Math.min(WINDOW_SIZE_MS, state.durationMs || WINDOW_SIZE_MS);
  }

  function windowStartFor(current, startMs, endMs) {
    const size = Math.min(WINDOW_SIZE_MS, current.durationMs || WINDOW_SIZE_MS);
    const center = (startMs + endMs) / 2;
    return clamp(center - size / 2, 0, Math.max(0, current.durationMs - size));
  }

  function buildPanel() {
    const title = el("input", "reclip-title-input", {
      type: "text",
      maxLength: MAX_TITLE_LENGTH,
      placeholder: "Add a title (required)",
      ariaLabel: "Clip title"
    });
    const counter = el("span", "reclip-counter");
    const avatar = el("img", "reclip-avatar", { alt: "" });
    const name = el("span", "reclip-account-name");
    const startInput = el("input", "reclip-time-input", { type: "text", ariaLabel: "Start time" });
    const endInput = el("input", "reclip-time-input", { type: "text", ariaLabel: "End time" });
    const ticks = el("div", "reclip-ticks");
    const tiles = el("div", "reclip-tiles");
    const startHandle = el("div", "reclip-handle reclip-handle-start", { ariaLabel: "Clip start" });
    const endHandle = el("div", "reclip-handle reclip-handle-end", { ariaLabel: "Clip end" });
    const selection = el("div", "reclip-selection", {}, [startHandle, endHandle]);
    const strip = el("div", "reclip-strip", {}, [tiles, selection]);
    const length = el("div", "reclip-length");
    const notice = el("div", "reclip-notice");
    const error = el("div", "reclip-error", { role: "alert" });
    const cancel = el("button", "reclip-button", { type: "button", textContent: "Cancel" });
    const share = el("button", "reclip-button reclip-button-primary", { type: "button", textContent: "Share clip" });
    const closeButton = el("button", "reclip-icon-button", {
      type: "button",
      textContent: "×",
      ariaLabel: "Close"
    });

    const editor = el("div", "reclip-editor", {}, [
      el("div", "reclip-account", {}, [avatar, name, el("span", "reclip-publicity", { textContent: "Public" })]),
      title,
      el("div", "reclip-counter-row", {}, [counter]),
      el("div", "reclip-times", {}, [
        startInput,
        el("span", "reclip-time-separator", { textContent: "–" }),
        endInput
      ]),
      ticks,
      strip,
      length,
      notice,
      error,
      el("div", "reclip-actions", {}, [cancel, share])
    ]);

    const linkInput = el("input", "reclip-link-input", { type: "text", readOnly: true, ariaLabel: "Clip link" });
    const copy = el("button", "reclip-button reclip-button-primary", { type: "button", textContent: "Copy" });
    const openLink = el("a", "reclip-open-link", {
      target: "_blank",
      rel: "noopener noreferrer",
      textContent: "Open clip"
    });
    const done = el("div", "reclip-done", {}, [
      el("div", "reclip-done-heading", { textContent: "Your clip is ready" }),
      el("div", "reclip-link-row", {}, [linkInput, copy]),
      openLink
    ]);

    const heading = el("div", "reclip-heading", { textContent: "Create clip" });
    panel = el("div", "reclip-panel", { id: PANEL_ID }, [
      el("div", "reclip-header", {}, [heading, closeButton]),
      editor,
      done
    ]);
    refs = {
      title, counter, avatar, name, startInput, endInput, ticks, tiles,
      selection, strip, length, notice, error, cancel, share, editor, done, linkInput, copy,
      openLink, heading
    };

    panel.addEventListener("keydown", (event) => event.stopPropagation());
    panel.addEventListener("keyup", (event) => event.stopPropagation());
    panel.addEventListener("keypress", (event) => event.stopPropagation());
    closeButton.addEventListener("click", close);
    cancel.addEventListener("click", close);
    share.addEventListener("click", () => void submit());
    copy.addEventListener("click", () => void copyLink());
    linkInput.addEventListener("focus", () => linkInput.select());
    title.addEventListener("input", () => setState({ title: title.value, error: "" }));
    bindTimeInput(startInput, "startMs");
    bindTimeInput(endInput, "endMs");
    bindStrip();
  }

  function render() {
    if (!panel || !state) {
      return;
    }

    const isDone = Boolean(state.clipUrl);
    refs.editor.hidden = isDone;
    refs.done.hidden = !isDone;
    refs.heading.textContent = isDone ? "Clip created" : "Create clip";

    if (isDone) {
      refs.linkInput.value = state.clipUrl;
      refs.openLink.href = state.clipUrl;
      refs.copy.textContent = state.copied ? "Copied" : "Copy";
      return;
    }

    if (document.activeElement !== refs.title) {
      refs.title.value = state.title;
    }
    refs.counter.textContent = `${state.title.length}/${MAX_TITLE_LENGTH}`;
    if (document.activeElement !== refs.startInput) {
      refs.startInput.value = formatTime(state.startMs);
    }
    if (document.activeElement !== refs.endInput) {
      refs.endInput.value = formatTime(state.endMs);
    }
    refs.length.textContent = `${((state.endMs - state.startMs) / 1000).toFixed(1)} seconds`;
    refs.notice.textContent = getNotice();
    refs.notice.hidden = !refs.notice.textContent;
    refs.error.textContent = state.error;
    refs.error.hidden = !state.error;
    refs.share.textContent = state.saving ? "Sharing…" : "Share clip";
    refs.share.disabled = !canSubmit();
    refs.title.disabled = state.saving;
    renderTimeline();
  }

  function renderTimeline() {
    const size = windowSizeMs();
    const leftPct = ((state.startMs - state.windowStartMs) / size) * 100;
    const widthPct = ((state.endMs - state.startMs) / size) * 100;
    refs.selection.style.left = `${leftPct}%`;
    refs.selection.style.width = `${widthPct}%`;
    renderTicks(size);
  }

  function renderTicks(size) {
    const step = size <= 60000 ? 10000 : 30000;
    const labels = [];
    const first = Math.ceil(state.windowStartMs / step) * step;
    for (let at = first; at <= state.windowStartMs + size; at += step) {
      const tick = el("span", "reclip-tick", { textContent: formatTime(at, false) });
      tick.style.left = `${((at - state.windowStartMs) / size) * 100}%`;
      labels.push(tick);
    }
    refs.ticks.replaceChildren(...labels);
  }

  function renderTiles() {
    if (!refs) {
      return;
    }
    const size = windowSizeMs();
    const bounds = refs.strip.getBoundingClientRect();
    const tileCount = Math.max(1, Math.round(bounds.width / Math.max(1, bounds.height * TILE_ASPECT)));
    const tiles = [];
    for (let index = 0; index < tileCount; index += 1) {
      const tile = el("div", "reclip-tile");
      const at = state.windowStartMs + ((index + 0.5) / tileCount) * size;
      const frame = storyboard ? getStoryboardFrame(storyboard, at) : null;
      if (frame) {
        tile.style.backgroundImage = `url("${frame.url}")`;
        tile.style.backgroundSize = `${frame.columns * 100}% ${frame.rows * 100}%`;
        tile.style.backgroundPosition = `${frame.xPct}% ${frame.yPct}%`;
      }
      tiles.push(tile);
    }
    refs.tiles.replaceChildren(...tiles);
  }

  function getNotice() {
    if (!state.loggedIn) {
      return "Sign in to YouTube to create clips.";
    }
    if (!canClip()) {
      return "This video is too short to clip.";
    }
    if (state.inAd) {
      return "Clip creation is unavailable during ads. Wait until the ad is over, then try again.";
    }
    return "";
  }

  function canSubmit() {
    return state.loggedIn &&
      canClip() &&
      !state.inAd &&
      !state.saving &&
      state.title.trim().length > 0 &&
      state.endMs - state.startMs >= MIN_LENGTH_MS &&
      state.endMs - state.startMs <= MAX_LENGTH_MS;
  }

  function syncAdState() {
    if (!state) {
      return;
    }
    const inAd = Boolean(deps.getPlayer()?.classList?.contains("ad-showing"));
    if (inAd !== state.inAd) {
      setState({ inAd });
    }
  }

  async function loadAccount() {
    const panelAtStart = panel;
    const account = await deps.getAccount();
    if (panel !== panelAtStart || !refs) {
      return;
    }
    refs.name.textContent = account.name;
    if (account.avatarUrl) {
      refs.avatar.src = account.avatarUrl;
    }
    refs.avatar.hidden = !account.avatarUrl;
  }

  async function submit() {
    if (!canSubmit()) {
      return;
    }
    setState({ saving: true, error: "" });
    const panelAtStart = panel;
    try {
      const page = deps.getPageState();
      const result = await deps.createClip({
        config: page.config,
        title: state.title,
        videoId: state.videoId,
        channelId: page.video.channelId,
        startMs: state.startMs,
        endMs: state.endMs
      });
      if (panel !== panelAtStart) {
        return;
      }
      setState({ saving: false, clipUrl: result.clipUrl });
      callPlayer("setLoopRange", null);
      void copyLink();
      deps.openShareDialog(result.raw);
    } catch (error) {
      if (panel === panelAtStart) {
        setState({
          saving: false,
          error: error instanceof Error ? error.message : String(error)
        });
      }
    }
  }

  async function copyLink() {
    try {
      await navigator.clipboard.writeText(state.clipUrl);
      if (state) {
        setState({ copied: true });
      }
    } catch {
      refs?.linkInput.focus();
    }
  }

  function bindTimeInput(input, field) {
    const commit = () => {
      const parsed = parseTime(input.value);
      if (parsed !== null) {
        applyRange(rangeWithEdge(field, parsed), { recenter: true });
        previewRange({ seek: true });
      }
      input.value = formatTime(state[field]);
    };
    input.addEventListener("change", commit);
    input.addEventListener("focus", () => input.select());
    input.addEventListener("keydown", (event) => {
      if (event.key === "Enter") {
        input.blur();
      }
    });
  }

  function rangeWithEdge(field, value) {
    if (field === "startMs") {
      const startMs = clamp(value, 0, Math.max(0, state.durationMs - MIN_LENGTH_MS));
      const endMs = clamp(state.endMs, startMs + MIN_LENGTH_MS, Math.min(state.durationMs, startMs + MAX_LENGTH_MS));
      return { startMs, endMs };
    }
    const endMs = clamp(value, Math.min(MIN_LENGTH_MS, state.durationMs), state.durationMs);
    const startMs = clamp(state.startMs, Math.max(0, endMs - MAX_LENGTH_MS), Math.max(0, endMs - MIN_LENGTH_MS));
    return { startMs, endMs };
  }

  function applyRange(range, { recenter = false } = {}) {
    const outOfView = range.startMs < state.windowStartMs ||
      range.endMs > state.windowStartMs + windowSizeMs();
    const windowStartMs = recenter && outOfView
      ? windowStartFor(state, range.startMs, range.endMs)
      : state.windowStartMs;
    const panned = windowStartMs !== state.windowStartMs;
    setState({ ...range, windowStartMs, error: "" });
    if (panned) {
      renderTiles();
    }
  }

  function bindStrip() {
    refs.strip.addEventListener("pointerdown", onStripPointerDown);
    refs.strip.addEventListener("pointermove", onStripPointerMove);
    refs.strip.addEventListener("pointerup", onStripPointerUp);
    refs.strip.addEventListener("pointercancel", onStripPointerUp);
    refs.strip.addEventListener("wheel", (event) => {
      event.preventDefault();
      const delta = Math.abs(event.deltaX) > Math.abs(event.deltaY) ? event.deltaX : event.deltaY;
      panWindow(state.windowStartMs + delta * msPerPixel());
    }, { passive: false });
  }

  function onStripPointerDown(event) {
    if (event.button !== 0 || !canClip()) {
      return;
    }
    event.preventDefault();
    refs.strip.setPointerCapture(event.pointerId);
    const target = event.target;
    let mode = "pan";
    if (target.classList.contains("reclip-handle-start")) {
      mode = "start";
    } else if (target.classList.contains("reclip-handle-end")) {
      mode = "end";
    } else if (target === refs.selection) {
      mode = "move";
    }
    drag = {
      mode,
      pointerId: event.pointerId,
      originX: event.clientX,
      lastX: event.clientX,
      originStartMs: state.startMs,
      originEndMs: state.endMs,
      originWindowStartMs: state.windowStartMs,
      moved: false
    };
    if (mode !== "pan") {
      requestAnimationFrame(autoPanTick);
    }
  }

  function onStripPointerMove(event) {
    if (!drag || event.pointerId !== drag.pointerId) {
      return;
    }
    drag = {
      ...drag,
      lastX: event.clientX,
      moved: drag.moved || Math.abs(event.clientX - drag.originX) > CLICK_SLOP_PX
    };
    applyDrag();
  }

  function onStripPointerUp(event) {
    if (!drag || event.pointerId !== drag.pointerId) {
      return;
    }
    const finished = drag;
    drag = null;
    if (finished.mode === "pan") {
      if (!finished.moved && event.type === "pointerup") {
        centerSelectionAt(timeAtClientX(event.clientX));
        previewRange({ seek: true });
      }
      return;
    }
    previewRange({ seek: true });
  }

  function applyDrag() {
    const scale = msPerPixel();
    const deltaMs = (drag.lastX - drag.originX) * scale;
    if (drag.mode === "pan") {
      panWindow(drag.originWindowStartMs - deltaMs);
      return;
    }

    const pannedMs = state.windowStartMs - drag.originWindowStartMs;
    const shiftMs = deltaMs + pannedMs;
    const lengthMs = drag.originEndMs - drag.originStartMs;
    if (drag.mode === "start") {
      const maxStart = drag.originEndMs - MIN_LENGTH_MS;
      const minStart = Math.max(0, drag.originEndMs - MAX_LENGTH_MS);
      applyRange({ startMs: clamp(drag.originStartMs + shiftMs, minStart, maxStart), endMs: drag.originEndMs });
      dragSeek(state.startMs);
    } else if (drag.mode === "end") {
      const minEnd = drag.originStartMs + MIN_LENGTH_MS;
      const maxEnd = Math.min(state.durationMs, drag.originStartMs + MAX_LENGTH_MS);
      applyRange({ startMs: drag.originStartMs, endMs: clamp(drag.originEndMs + shiftMs, minEnd, maxEnd) });
      dragSeek(state.endMs);
    } else {
      const startMs = clamp(drag.originStartMs + shiftMs, 0, state.durationMs - lengthMs);
      applyRange({ startMs, endMs: startMs + lengthMs });
      dragSeek(startMs);
    }
  }

  function autoPanTick() {
    if (!drag || drag.mode === "pan" || !refs) {
      return;
    }
    const bounds = refs.strip.getBoundingClientRect();
    let direction = 0;
    if (drag.lastX < bounds.left + AUTO_PAN_EDGE_PX) {
      direction = -1;
    } else if (drag.lastX > bounds.right - AUTO_PAN_EDGE_PX) {
      direction = 1;
    }
    if (direction !== 0) {
      panWindow(state.windowStartMs + direction * AUTO_PAN_MS_PER_FRAME);
      applyDrag();
    }
    requestAnimationFrame(autoPanTick);
  }

  function panWindow(nextStartMs) {
    const windowStartMs = clamp(nextStartMs, 0, Math.max(0, state.durationMs - windowSizeMs()));
    if (windowStartMs !== state.windowStartMs) {
      setState({ windowStartMs });
      renderTiles();
    }
  }

  function centerSelectionAt(atMs) {
    const lengthMs = state.endMs - state.startMs;
    const startMs = clamp(atMs - lengthMs / 2, 0, state.durationMs - lengthMs);
    applyRange({ startMs, endMs: startMs + lengthMs });
  }

  function msPerPixel() {
    return windowSizeMs() / Math.max(1, refs.strip.getBoundingClientRect().width);
  }

  function timeAtClientX(clientX) {
    const bounds = refs.strip.getBoundingClientRect();
    return state.windowStartMs + ((clientX - bounds.left) / Math.max(1, bounds.width)) * windowSizeMs();
  }

  function dragSeek(atMs) {
    const now = Date.now();
    if (now - lastDragSeekAt < DRAG_SEEK_INTERVAL_MS) {
      return;
    }
    lastDragSeekAt = now;
    callPlayer("seekTo", atMs / 1000, false);
  }

  function previewRange({ seek }) {
    if (!canClip()) {
      return;
    }
    callPlayer("setLoopRange", {
      startTimeMs: Math.round(state.startMs),
      endTimeMs: Math.round(state.endMs),
      type: "clips"
    });
    if (seek) {
      callPlayer("seekTo", state.startMs / 1000, true);
    }
  }

  function callPlayer(method, ...args) {
    const player = deps.getPlayer();
    if (player && typeof player[method] === "function") {
      player[method](...args);
    }
  }

  function parseStoryboardSpec(spec, durationMs) {
    if (!spec || typeof spec !== "string") {
      return null;
    }
    const [baseUrl, ...levels] = spec.split("|");
    const levelIndex = levels.length - 1;
    const fields = levels[levelIndex]?.split("#");
    if (!baseUrl || !fields || fields.length < 8) {
      return null;
    }
    const [, , countText, columnsText, rowsText, intervalText, name, sigh] = fields;
    const count = Number(countText);
    const columns = Number(columnsText);
    const rows = Number(rowsText);
    const interval = Number(intervalText);
    if (!(count > 0) || !(columns > 0) || !(rows > 0)) {
      return null;
    }
    return {
      url: baseUrl.replace("$L", String(levelIndex)),
      name,
      sigh,
      count,
      columns,
      rows,
      intervalMs: interval > 0 ? interval : durationMs / count
    };
  }

  function getStoryboardFrame(board, atMs) {
    const frame = clamp(Math.floor(atMs / board.intervalMs), 0, board.count - 1);
    const perSheet = board.columns * board.rows;
    const sheet = Math.floor(frame / perSheet);
    const position = frame % perSheet;
    const column = position % board.columns;
    const row = Math.floor(position / board.columns);
    const sheetName = board.name.replace("$M", String(sheet));
    const url = `${board.url.replace("$N", sheetName)}${board.url.includes("?") ? "&" : "?"}sigh=${encodeURIComponent(board.sigh)}`;
    return {
      url,
      columns: board.columns,
      rows: board.rows,
      xPct: board.columns > 1 ? (column / (board.columns - 1)) * 100 : 0,
      yPct: board.rows > 1 ? (row / (board.rows - 1)) * 100 : 0
    };
  }

  function formatTime(ms, withTenths = true) {
    const totalTenths = Math.max(0, Math.round(ms / 100));
    const totalSeconds = Math.floor(totalTenths / 10);
    const hours = Math.floor(totalSeconds / 3600);
    const minutes = Math.floor((totalSeconds % 3600) / 60);
    const seconds = totalSeconds % 60;
    const tail = withTenths ? `.${totalTenths % 10}` : "";
    const paddedSeconds = String(seconds).padStart(2, "0");
    return hours > 0
      ? `${hours}:${String(minutes).padStart(2, "0")}:${paddedSeconds}${tail}`
      : `${minutes}:${paddedSeconds}${tail}`;
  }

  function parseTime(text) {
    const match = String(text).trim().match(/^(?:(?:(\d+):)?(\d+):)?(\d+(?:\.\d*)?)$/);
    if (!match) {
      return null;
    }
    const [, hours = "0", minutes = "0", seconds] = match;
    return Math.round((Number(hours) * 3600 + Number(minutes) * 60 + Number(seconds)) * 1000);
  }

  function clamp(value, min, max) {
    return Math.min(Math.max(value, min), Math.max(min, max));
  }

  function el(tag, className, props = {}, children = []) {
    const element = document.createElement(tag);
    element.className = className;
    for (const [key, value] of Object.entries(props)) {
      if (key === "ariaLabel") {
        element.setAttribute("aria-label", value);
      } else {
        element[key] = value;
      }
    }
    element.append(...children);
    return element;
  }
})();
