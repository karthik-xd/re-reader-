(() => {
  const synth = window.speechSynthesis;

  const state = {
    chunks: [],
    currentIndex: 0,
    isPlaying: false,
    isPaused: false,
    voices: [],
    utteranceToken: 0,
  };

  // DOM references
  const themeToggle = document.getElementById("themeToggle");
  const tabUpload = document.getElementById("tabUpload");
  const tabPaste = document.getElementById("tabPaste");
  const panelUpload = document.getElementById("panelUpload");
  const panelPaste = document.getElementById("panelPaste");
  const dropZone = document.getElementById("dropZone");
  const fileInput = document.getElementById("fileInput");
  const pasteTitle = document.getElementById("pasteTitle");
  const pasteInput = document.getElementById("pasteInput");
  const loadPasteBtn = document.getElementById("loadPasteBtn");
  const statusBanner = document.getElementById("statusBanner");

  const voiceSelect = document.getElementById("voiceSelect");
  const rateSlider = document.getElementById("rateSlider");
  const pitchSlider = document.getElementById("pitchSlider");
  const rateValue = document.getElementById("rateValue");
  const pitchValue = document.getElementById("pitchValue");
  const autoScrollCheck = document.getElementById("autoScrollCheck");

  const statsCard = document.getElementById("statsCard");
  const statFormat = document.getElementById("statFormat");
  const statWords = document.getElementById("statWords");
  const statTime = document.getElementById("statTime");
  const statProgress = document.getElementById("statProgress");
  const previewText = document.getElementById("previewText");
  const copyPreviewBtn = document.getElementById("copyPreviewBtn");

  const docBadge = document.getElementById("docBadge");
  const docTitle = document.getElementById("docTitle");
  const prevBtn = document.getElementById("prevBtn");
  const playPauseBtn = document.getElementById("playPauseBtn");
  const stopBtn = document.getElementById("stopBtn");
  const nextBtn = document.getElementById("nextBtn");
  const progressFill = document.getElementById("progressFill");
  const readerBody = document.getElementById("readerBody");

  // Theme setup
  const savedTheme = localStorage.getItem("rereader_theme") || "dark";
  document.documentElement.setAttribute("data-theme", savedTheme);
  themeToggle.textContent = savedTheme === "dark" ? "☀️ Light" : "🌙 Dark";

  themeToggle.addEventListener("click", () => {
    const next = document.documentElement.getAttribute("data-theme") === "dark" ? "light" : "dark";
    document.documentElement.setAttribute("data-theme", next);
    localStorage.setItem("rereader_theme", next);
    themeToggle.textContent = next === "dark" ? "☀️ Light" : "🌙 Dark";
  });

  // Tabs
  function setTab(mode) {
    const isUpload = mode === "upload";
    tabUpload.classList.toggle("active", isUpload);
    tabPaste.classList.toggle("active", !isUpload);
    tabUpload.setAttribute("aria-selected", String(isUpload));
    tabPaste.setAttribute("aria-selected", String(!isUpload));
    panelUpload.classList.toggle("active", isUpload);
    panelPaste.classList.toggle("active", !isUpload);
  }
  tabUpload.addEventListener("click", () => setTab("upload"));
  tabPaste.addEventListener("click", () => setTab("paste"));

  function showStatus(message, isError = false) {
    statusBanner.textContent = message;
    statusBanner.classList.toggle("error", isError);
    statusBanner.classList.remove("hidden");
  }

  function clearStatus() {
    statusBanner.classList.add("hidden");
  }

  function formatDuration(totalSeconds) {
    const mins = Math.floor(totalSeconds / 60);
    const secs = totalSeconds % 60;
    return `${mins}:${String(secs).padStart(2, "0")}`;
  }

  // Score voices so human-like Natural / Neural voices appear first
  function scoreVoice(voice) {
    const name = `${voice.name} ${voice.voiceURI}`.toLowerCase();
    let score = 0;
    if (name.includes("natural")) score += 50;
    if (name.includes("neural") || name.includes("online")) score += 35;
    if (name.includes("google")) score += 25;
    if (name.includes("aria") || name.includes("jenny") || name.includes("guy") || name.includes("ava")) score += 20;
    if (name.includes("enhanced") || name.includes("premium")) score += 18;
    if (voice.lang && voice.lang.toLowerCase().startsWith("en")) score += 10;
    if (voice.default) score += 4;
    return score;
  }

  function populateVoices() {
    if (!synth) {
      voiceSelect.innerHTML = '<option value="">Speech synthesis unavailable</option>';
      return;
    }
    const rawVoices = synth.getVoices();
    if (!rawVoices.length) return;

    const sorted = [...rawVoices].sort((a, b) => scoreVoice(b) - scoreVoice(a));
    state.voices = sorted;
    const prevSelected = voiceSelect.value || localStorage.getItem("rereader_voice") || "";

    voiceSelect.innerHTML = "";
    sorted.forEach((voice, idx) => {
      const option = document.createElement("option");
      option.value = voice.voiceURI;
      option.textContent = `${voice.name} (${voice.lang})`;
      if (prevSelected && voice.voiceURI === prevSelected) {
        option.selected = true;
      } else if (!prevSelected && idx === 0) {
        option.selected = true;
      }
      voiceSelect.appendChild(option);
    });
  }

  if (synth) {
    populateVoices();
    synth.onvoiceschanged = populateVoices;
  }

  voiceSelect.addEventListener("change", () => {
    localStorage.setItem("rereader_voice", voiceSelect.value);
    if (state.isPlaying) {
      speakFrom(state.currentIndex);
    }
  });

  rateSlider.addEventListener("input", () => {
    rateValue.textContent = `${Number(rateSlider.value).toFixed(2)}x`;
  });
  rateSlider.addEventListener("change", () => {
    if (state.isPlaying) speakFrom(state.currentIndex);
  });

  pitchSlider.addEventListener("input", () => {
    pitchValue.textContent = Number(pitchSlider.value).toFixed(2);
  });
  pitchSlider.addEventListener("change", () => {
    if (state.isPlaying) speakFrom(state.currentIndex);
  });

  function updateControls() {
    const hasChunks = state.chunks.length > 0;
    prevBtn.disabled = !hasChunks || state.currentIndex <= 0;
    nextBtn.disabled = !hasChunks || state.currentIndex >= state.chunks.length - 1;
    playPauseBtn.disabled = !hasChunks;
    stopBtn.disabled = !hasChunks || (!state.isPlaying && !state.isPaused && state.currentIndex === 0);

    if (state.isPlaying) {
      playPauseBtn.textContent = "⏸ Pause";
    } else if (state.isPaused) {
      playPauseBtn.textContent = "▶ Resume";
    } else {
      playPauseBtn.textContent = "▶ Play";
    }

    const total = state.chunks.length;
    const shownIndex = total ? Math.min(state.currentIndex + 1, total) : 0;
    statProgress.textContent = `${shownIndex} / ${total}`;
    const pct = total ? (shownIndex / total) * 100 : 0;
    progressFill.style.width = `${pct}%`;
  }

  function highlightChunk(index) {
    const nodes = readerBody.querySelectorAll(".chunk");
    nodes.forEach((node) => node.classList.remove("active"));
    const target = readerBody.querySelector(`.chunk[data-index="${index}"]`);
    if (target) {
      target.classList.add("active");
      if (autoScrollCheck.checked) {
        target.scrollIntoView({ behavior: "smooth", block: "center" });
      }
    }
  }

  function renderDocument(payload) {
    stopSpeech(false);
    state.chunks = payload.chunks || [];
    state.currentIndex = 0;

    docBadge.textContent = payload.format ? payload.format.replace(".", "").toUpperCase() : "TEXT";
    docTitle.textContent = payload.filename || "Document";

    const stats = payload.stats || {};
    statFormat.textContent = payload.format_label || payload.format || "Text";
    statWords.textContent = (stats.words || 0).toLocaleString();
    statTime.textContent = formatDuration(stats.estimated_seconds || 0);
    previewText.textContent = stats.preview_300 || "";
    statsCard.classList.remove("hidden");

    readerBody.innerHTML = "";
    const fragment = document.createDocumentFragment();
    state.chunks.forEach((chunkText, idx) => {
      const span = document.createElement("span");
      span.className = "chunk";
      span.dataset.index = String(idx);
      span.textContent = chunkText;
      span.addEventListener("click", () => {
        state.currentIndex = idx;
        speakFrom(idx);
      });
      fragment.appendChild(span);
      fragment.appendChild(document.createTextNode(" "));
    });
    readerBody.appendChild(fragment);
    highlightChunk(0);
    updateControls();
  }

  function getSelectedVoice() {
    const uri = voiceSelect.value;
    return state.voices.find((v) => v.voiceURI === uri) || state.voices[0] || null;
  }

  function speakFrom(index) {
    if (!synth || !state.chunks.length) return;
    if (index < 0 || index >= state.chunks.length) {
      stopSpeech(true);
      return;
    }

    state.utteranceToken += 1;
    const token = state.utteranceToken;
    synth.cancel();

    state.currentIndex = index;
    state.isPlaying = true;
    state.isPaused = false;
    highlightChunk(index);
    updateControls();

    const utterance = new SpeechSynthesisUtterance(state.chunks[index]);
    const voice = getSelectedVoice();
    if (voice) utterance.voice = voice;
    utterance.rate = Number(rateSlider.value);
    utterance.pitch = Number(pitchSlider.value);

    utterance.onend = () => {
      if (token !== state.utteranceToken || !state.isPlaying) return;
      if (state.currentIndex + 1 < state.chunks.length) {
        speakFrom(state.currentIndex + 1);
      } else {
        stopSpeech(true);
      }
    };

    utterance.onerror = (event) => {
      if (token !== state.utteranceToken) return;
      if (event.error === "canceled" || event.error === "interrupted") return;
      showStatus(`Speech error: ${event.error}`, true);
      stopSpeech(false);
    };

    synth.speak(utterance);
  }

  function togglePlayPause() {
    if (!synth || !state.chunks.length) return;
    if (state.isPlaying) {
      synth.pause();
      state.isPlaying = false;
      state.isPaused = true;
      updateControls();
    } else if (state.isPaused) {
      synth.resume();
      state.isPlaying = true;
      state.isPaused = false;
      updateControls();
    } else {
      speakFrom(state.currentIndex);
    }
  }

  function stopSpeech(resetToStart = true) {
    state.utteranceToken += 1;
    if (synth) synth.cancel();
    state.isPlaying = false;
    state.isPaused = false;
    if (resetToStart) {
      state.currentIndex = 0;
      if (state.chunks.length) highlightChunk(0);
    }
    updateControls();
  }

  playPauseBtn.addEventListener("click", togglePlayPause);
  stopBtn.addEventListener("click", () => stopSpeech(true));
  prevBtn.addEventListener("click", () => {
    const target = Math.max(0, state.currentIndex - 1);
    if (state.isPlaying || state.isPaused) {
      speakFrom(target);
    } else {
      state.currentIndex = target;
      highlightChunk(target);
      updateControls();
    }
  });
  nextBtn.addEventListener("click", () => {
    const target = Math.min(state.chunks.length - 1, state.currentIndex + 1);
    if (state.isPlaying || state.isPaused) {
      speakFrom(target);
    } else {
      state.currentIndex = target;
      highlightChunk(target);
      updateControls();
    }
  });

  // Keyboard shortcuts
  document.addEventListener("keydown", (event) => {
    const tag = document.activeElement?.tagName;
    if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
    if (!state.chunks.length) return;

    if (event.code === "Space") {
      event.preventDefault();
      togglePlayPause();
    } else if (event.code === "ArrowLeft") {
      event.preventDefault();
      prevBtn.click();
    } else if (event.code === "ArrowRight") {
      event.preventDefault();
      nextBtn.click();
    }
  });

  // Upload handling
  async function handleFileUpload(file) {
    if (!file) return;
    clearStatus();
    showStatus(`Reading "${file.name}"...`);

    const formData = new FormData();
    formData.append("file", file);

    try {
      const response = await fetch("/api/extract", {
        method: "POST",
        body: formData,
      });
      const data = await response.json();
      if (!response.ok) {
        showStatus(data.detail || "Could not extract document.", true);
        return;
      }
      renderDocument(data);
      showStatus(`Loaded ${data.filename} (${data.stats.words.toLocaleString()} words). Click Play to listen!`);
    } catch (err) {
      showStatus(`Network error: ${err.message}`, true);
    }
  }

  dropZone.addEventListener("click", () => fileInput.click());
  dropZone.addEventListener("keydown", (e) => {
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      fileInput.click();
    }
  });

  fileInput.addEventListener("change", () => {
    if (fileInput.files?.[0]) {
      handleFileUpload(fileInput.files[0]);
      fileInput.value = "";
    }
  });

  dropZone.addEventListener("dragover", (e) => {
    e.preventDefault();
    dropZone.classList.add("drag-over");
  });
  dropZone.addEventListener("dragleave", () => dropZone.classList.remove("drag-over"));
  dropZone.addEventListener("drop", (e) => {
    e.preventDefault();
    dropZone.classList.remove("drag-over");
    if (e.dataTransfer?.files?.[0]) {
      handleFileUpload(e.dataTransfer.files[0]);
    }
  });

  // Paste text handling
  loadPasteBtn.addEventListener("click", async () => {
    const raw = pasteInput.value.trim();
    if (!raw) {
      showStatus("Please paste some text first.", true);
      return;
    }
    clearStatus();
    showStatus("Preparing speech chunks...");

    try {
      const response = await fetch("/api/chunk", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: pasteTitle.value.trim() || "Pasted Text",
          text: raw,
        }),
      });
      const data = await response.json();
      if (!response.ok) {
        showStatus(data.detail || "Could not prepare text.", true);
        return;
      }
      renderDocument(data);
      showStatus(`Prepared ${data.stats.words.toLocaleString()} words. Click Play to listen!`);
    } catch (err) {
      showStatus(`Network error: ${err.message}`, true);
    }
  });

  copyPreviewBtn.addEventListener("click", async () => {
    if (!previewText.textContent) return;
    try {
      await navigator.clipboard.writeText(previewText.textContent);
      copyPreviewBtn.textContent = "Copied!";
      setTimeout(() => {
        copyPreviewBtn.textContent = "Copy";
      }, 1400);
    } catch {
      copyPreviewBtn.textContent = "Failed";
    }
  });
})();
