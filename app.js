(() => {
  "use strict";

  const knowledgeBase = window.LEGION_KNOWLEDGE_BASE;
  const STOP_WORDS = new Set([
    "a", "about", "an", "and", "are", "as", "at", "be", "by", "can", "do", "does", "for", "from",
    "how", "i", "if", "in", "is", "it", "me", "my", "of", "on", "or", "our", "should", "that", "the",
    "their", "then", "there", "this", "to", "we", "what", "when", "where", "which", "who", "with", "would",
    "you", "your",
  ]);
  const TOPIC_ALIASES = {
    money: ["cash", "financial", "finance", "treasurer", "deposit", "payment", "bank"],
    finance: ["cash", "financial", "treasurer", "deposit", "payment", "bank", "quickbooks"],
    treasurer: ["financial", "finance", "cash", "deposit", "bank", "quickbooks", "audit"],
    food: ["kitchen", "dinner", "meal", "cook", "volunteer"],
    kitchen: ["food", "dinner", "meal", "cook", "volunteer"],
    dinner: ["kitchen", "food", "meal", "friday"],
    drinks: ["bar", "beverage", "steward", "alcohol", "cash"],
    bar: ["drink", "beverage", "steward", "shift", "cash"],
    veterans: ["veteran", "service", "officer", "benefits", "benevolent", "poppy"],
    veteran: ["service", "officer", "benefits", "benevolent", "poppy"],
    help: ["support", "service", "assistance", "benevolent", "officer"],
    rental: ["event", "hall", "customer", "booking", "intake"],
    hall: ["event", "rental", "property", "booking", "customer"],
    events: ["event", "hall", "rental", "booking", "customer"],
    member: ["membership", "renewal", "application"],
    membership: ["member", "renewal", "application"],
    gaming: ["bingo", "lottery", "draw", "payout", "report"],
    bingo: ["gaming", "lottery", "draw", "cash", "report"],
    building: ["property", "maintenance", "repair", "inspection"],
    maintenance: ["property", "building", "repair", "inspection"],
  };
  const QUICK_QUESTIONS = [
    "How do I prepare a Monday deposit?",
    "What is the kitchen closing checklist?",
    "How should a veteran assistance request be handled?",
    "What are the steps for a hall event booking?",
  ];

  const conversation = document.querySelector("#conversation");
  const form = document.querySelector("#ask-form");
  const input = document.querySelector("#procedure-question");
  const askButton = document.querySelector("#ask-button");
  const quickQuestions = document.querySelector("#quick-questions");
  const sourceBackdrop = document.querySelector("#source-backdrop");
  const sourceList = document.querySelector("#source-list");
  const assistantStatus = document.querySelector("#assistant-status");
  const citedSources = new Map();
  let isThinking = false;

  function randomId() {
    return globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random().toString(16).slice(2)}`;
  }

  function wordStem(value) {
    return value.toLowerCase().replace(/[^a-z0-9]+/g, "").replace(/(ing|ers|ies|ed|es|s)$/i, "").slice(0, 32);
  }

  function tokenize(value) {
    return Array.from(new Set(value.toLowerCase().split(/[^a-z0-9]+/).map(wordStem)
      .filter((word) => word.length > 2 && !STOP_WORDS.has(word))));
  }

  function expandQuery(query) {
    const base = tokenize(query);
    const expanded = new Set(base);
    for (const token of base) {
      for (const [key, aliases] of Object.entries(TOPIC_ALIASES)) {
        if (wordStem(key) === token || aliases.some((alias) => wordStem(alias) === token)) {
          expanded.add(wordStem(key));
          aliases.forEach((alias) => expanded.add(wordStem(alias)));
        }
      }
    }
    return Array.from(expanded);
  }

  function splitDocument(text) {
    const paragraphs = text.split(/\n{2,}|(?=\n\d+(?:\.\d+)*\.\s)|(?=\n[A-Z][^\n]{2,60}\n)/)
      .map((part) => part.replace(/\s+/g, " ").trim()).filter((part) => part.length > 35);
    const chunks = [];
    for (const paragraph of paragraphs) {
      if (paragraph.length <= 1200) {
        chunks.push(paragraph);
        continue;
      }
      const sentences = paragraph.split(/(?<=[.!?])\s+(?=[A-Z0-9•])/);
      let current = "";
      for (const sentence of sentences) {
        if (current.length + sentence.length > 1050 && current.length > 180) {
          chunks.push(current.trim());
          current = "";
        }
        current += `${current ? " " : ""}${sentence}`;
      }
      if (current.trim()) chunks.push(current.trim());
    }
    return chunks;
  }

  function createChunks() {
    return knowledgeBase.documents.flatMap((document) => {
      if (!document.content) return [];
      const titleWords = new Set(tokenize(document.title));
      const authoritative = /updated|procedure|sop|checklist|annual audit|monthly tasks/i.test(document.title);
      const draft = document.mimeType === "application/vnd.google-apps.document" && !authoritative;
      const priority = authoritative ? 1.22 : draft ? 0.88 : 1;
      return splitDocument(document.content).map((text, order) => ({
        id: document.id,
        title: document.title.trim(),
        url: document.url,
        path: document.path,
        modified: document.modified,
        text,
        order,
        titleWords,
        priority,
      }));
    });
  }

  function scoreChunk(chunk, query, queryWords) {
    const lowerQuery = query.toLowerCase().trim();
    const lowerTitle = chunk.title.toLowerCase();
    const lowerText = chunk.text.toLowerCase();
    let score = 0;
    if (lowerQuery.length > 5 && lowerTitle.includes(lowerQuery)) score += 80;
    if (lowerQuery.length > 8 && lowerText.includes(lowerQuery)) score += 45;
    queryWords.forEach((word, index) => {
      if (chunk.titleWords.has(word)) score += index < 4 ? 15 : 8;
      const escaped = word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const matches = lowerText.match(new RegExp(`\\b${escaped}[a-z]*\\b`, "g"));
      if (matches) score += Math.min(matches.length, 8) * (index < 4 ? 3.2 : 1.4);
    });
    for (let index = 0; index < queryWords.length - 1; index += 1) {
      if (lowerText.includes(`${queryWords[index]} ${queryWords[index + 1]}`)) score += 28;
    }
    if (chunk.text.length < 140 && queryWords.filter((word) => lowerText.includes(word)).length >= 2) score += 22;
    if (/^(\d+\.|•|step|procedure|checklist)/i.test(chunk.text)) score += 4;
    return score * chunk.priority;
  }

  function cleanPoint(value) {
    return value.replace(/^\s*[•●▪◦]\s*/, "").replace(/\s+/g, " ").trim().replace(/^[-–—]\s*/, "");
  }

  const chunks = createChunks();

  function buildLocalAnswer(query) {
    const normalized = query.trim();
    if (/^(hi|hello|hey|good morning|good afternoon|good evening)[!. ]*$/i.test(normalized)) {
      return {
        text: "Hello. I’m ready to help with branch procedures. Ask about a role, task, checklist, or situation and I’ll point you to the relevant source documents.",
        points: [], sources: [], context: [], confidence: "high",
      };
    }
    const words = expandQuery(normalized);
    const ranked = chunks.map((chunk) => ({ chunk, score: scoreChunk(chunk, normalized, words) }))
      .filter((result) => result.score > 5).sort((a, b) => b.score - a.score);
    if (!ranked.length || ranked[0].score < 12) {
      return {
        text: "I couldn’t find a strong match in the branch materials. Try naming the role or activity—such as Treasurer, kitchen, bar, membership, poppy, bingo, events, property, delivery, or Branch Service Officer.",
        points: [], sources: [], context: [], confidence: "low",
      };
    }
    const selected = [];
    const perDocument = new Map();
    const top = ranked[0];
    const looksProcedural = /procedure|checklist|steps?|how do|how should/i.test(normalized);
    if (looksProcedural && top.chunk.text.length < 180) {
      const neighbours = chunks
        .filter((chunk) => chunk.id === top.chunk.id && chunk.order >= top.chunk.order && chunk.order <= top.chunk.order + 7)
        .map((chunk, index) => ({ chunk, score: top.score - index * 0.25 }));
      selected.push(...neighbours.slice(0, 6));
      perDocument.set(top.chunk.id, selected.length);
    }
    for (const result of ranked) {
      if (selected.length >= 6) break;
      if (selected.some((entry) => entry.chunk.id === result.chunk.id && entry.chunk.order === result.chunk.order)) continue;
      const count = perDocument.get(result.chunk.id) || 0;
      if (count >= 5) continue;
      selected.push(result);
      perDocument.set(result.chunk.id, count + 1);
    }
    const candidates = selected.flatMap(({ chunk, score }) => chunk.text
      .split(/\n+|(?<=[.!?])\s+(?=[A-Z0-9•])/).map(cleanPoint)
      .filter((point) => point.length >= 28 && point.length <= 360)
      .map((point) => ({ point, score: words.reduce((sum, word) => {
        const escaped = word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        return sum + (new RegExp(`\\b${escaped}[a-z]*\\b`, "i").test(point) ? 5 : 0);
      }, 0) + score / 8 })));
    const points = [];
    const seen = new Set();
    for (const candidate of candidates.sort((a, b) => b.score - a.score)) {
      const key = candidate.point.toLowerCase().replace(/[^a-z0-9]/g, "").slice(0, 100);
      if (!key || seen.has(key)) continue;
      seen.add(key);
      points.push(candidate.point);
      if (points.length === 6) break;
    }
    if (!points.length) points.push(cleanPoint(selected[0].chunk.text).slice(0, 500));
    const sources = Array.from(new Map(selected.map(({ chunk }) => [chunk.id, {
      id: chunk.id, title: chunk.title, url: chunk.url, path: chunk.path, modified: chunk.modified,
    }])).values()).slice(0, 4);
    return {
      text: ranked[0].score > 45
        ? "Here’s the procedure guidance I found in the branch materials:"
        : "I found related guidance. Because the wording is spread across several files, confirm the details with the responsible branch officer:",
      points,
      sources,
      confidence: ranked[0].score > 45 ? "high" : "medium",
      context: selected.map(({ chunk }) => ({
        sourceId: chunk.id, title: chunk.title, url: chunk.url, excerpt: chunk.text.slice(0, 1350),
      })),
    };
  }

  function sourceIcon() {
    const span = document.createElement("span");
    span.className = "source-icon";
    span.setAttribute("aria-hidden", "true");
    span.textContent = "▤";
    return span;
  }

  function renderMessage(message) {
    const article = document.createElement("article");
    article.className = `message ${message.role}`;
    article.dataset.id = message.id || randomId();
    const avatar = document.createElement("div");
    avatar.className = "avatar";
    avatar.setAttribute("aria-hidden", "true");
    avatar.textContent = message.role === "assistant" ? "✦" : "You";
    if (message.role === "assistant") avatar.classList.add("mini-poppy");
    const body = document.createElement("div");
    body.className = "message-body";
    const paragraph = document.createElement("p");
    paragraph.textContent = message.text;
    body.append(paragraph);
    if (message.points?.length) {
      const list = document.createElement("ol");
      list.className = "answer-points";
      message.points.forEach((point) => {
        const item = document.createElement("li");
        item.textContent = point;
        list.append(item);
      });
      body.append(list);
    }
    if (message.sources?.length) {
      const sources = document.createElement("div");
      sources.className = "answer-sources";
      const label = document.createElement("span");
      label.textContent = "Sources";
      sources.append(label);
      message.sources.forEach((source) => {
        citedSources.set(source.id, source);
        const link = document.createElement("a");
        link.href = source.url;
        link.target = "_blank";
        link.rel = "noreferrer";
        link.append(sourceIcon(), document.createTextNode(` ${source.title}`));
        sources.append(link);
      });
      body.append(sources);
    }
    if (message.confidence === "medium") {
      const note = document.createElement("span");
      note.className = "confidence-note";
      note.textContent = "Related guidance · verify locally";
      body.append(note);
    }
    article.append(avatar, body);
    conversation.append(article);
    conversation.scrollTop = conversation.scrollHeight;
  }

  function showThinking() {
    const article = document.createElement("article");
    article.id = "thinking-message";
    article.className = "message assistant thinking";
    article.innerHTML = '<div class="avatar mini-poppy" aria-hidden="true">✦</div><div class="message-body"><span></span><span></span><span></span><small>Checking branch procedures…</small></div>';
    conversation.append(article);
    conversation.scrollTop = conversation.scrollHeight;
  }

  async function askGemini(question, localAnswer) {
    if (!localAnswer.context.length) return null;
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 12000);
    try {
      const response = await fetch("/api/ask", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ question, context: localAnswer.context }),
        signal: controller.signal,
      });
      if (!response.ok) return null;
      const data = await response.json();
      if (!data?.text) return null;
      assistantStatus.textContent = "AI enhanced · fallback ready";
      return {
        text: data.text,
        points: Array.isArray(data.points) ? data.points.slice(0, 7) : [],
        sources: localAnswer.sources,
        confidence: localAnswer.confidence,
      };
    } catch {
      return null;
    } finally {
      clearTimeout(timeout);
    }
  }

  async function ask(value) {
    const question = value.trim();
    if (!question || isThinking) return;
    isThinking = true;
    input.value = "";
    askButton.disabled = true;
    quickQuestions.hidden = true;
    renderMessage({ id: randomId(), role: "user", text: question });
    showThinking();
    const localAnswer = buildLocalAnswer(question);
    const enhanced = await askGemini(question, localAnswer);
    document.querySelector("#thinking-message")?.remove();
    if (!enhanced) assistantStatus.textContent = "Local guide · always available";
    renderMessage({ id: randomId(), role: "assistant", ...(enhanced || localAnswer) });
    isThinking = false;
    askButton.disabled = !input.value.trim();
  }

  function renderSources() {
    sourceList.replaceChildren();
    const sourceSet = citedSources.size
      ? Array.from(citedSources.values())
      : knowledgeBase.documents.filter((document) => document.content).slice(0, 16);
    sourceSet.forEach((source) => {
      const link = document.createElement("a");
      link.href = source.url;
      link.target = "_blank";
      link.rel = "noreferrer";
      const copy = document.createElement("span");
      const title = document.createElement("strong");
      title.textContent = source.title.trim();
      const path = document.createElement("small");
      path.textContent = (source.path || "Royal Canadian Legion").replace("Royal Canadian Legion", "Source folder");
      copy.append(title, path);
      const arrow = document.createElement("i");
      arrow.textContent = "↗";
      link.append(sourceIcon(), copy, arrow);
      sourceList.append(link);
    });
  }

  QUICK_QUESTIONS.forEach((prompt) => {
    const button = document.createElement("button");
    button.type = "button";
    button.append(document.createTextNode(prompt));
    const arrow = document.createElement("span");
    arrow.textContent = "→";
    button.append(arrow);
    button.addEventListener("click", () => ask(prompt));
    quickQuestions.append(button);
  });

  renderMessage({
    id: "welcome",
    role: "assistant",
    text: "Welcome. I’m the Legion Procedure Guide—a private, source-grounded assistant for branch work. Ask a question in plain language and I’ll answer from the Royal Canadian Legion source materials.",
    confidence: "high",
  });

  form.addEventListener("submit", (event) => {
    event.preventDefault();
    ask(input.value);
  });
  input.addEventListener("input", () => { askButton.disabled = !input.value.trim() || isThinking; });
  input.addEventListener("keydown", (event) => {
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      ask(input.value);
    }
  });
  document.querySelector("#open-sources").addEventListener("click", () => {
    renderSources();
    sourceBackdrop.hidden = false;
    document.body.classList.add("drawer-open");
    document.querySelector("#close-sources").focus();
  });
  function closeSources() {
    sourceBackdrop.hidden = true;
    document.body.classList.remove("drawer-open");
    document.querySelector("#open-sources").focus();
  }
  document.querySelector("#close-sources").addEventListener("click", closeSources);
  sourceBackdrop.addEventListener("mousedown", (event) => { if (event.target === sourceBackdrop) closeSources(); });
  document.addEventListener("keydown", (event) => { if (event.key === "Escape" && !sourceBackdrop.hidden) closeSources(); });
  const folderLink = document.querySelector("#folder-link");
  folderLink.href = knowledgeBase.folderUrl;
})();
