import {
    cleanWord,
    formatPercent,
    gradeFor,
    msUntilNextUtcMidnight,
    pickDaily,
    resolveStatus,
    utcDateKey,
    validateGuess,
} from "./game-logic.js";
import { MAX_GUESSES, MODEL, PUZZLES } from "./puzzles.js";
import { combine, cosine, normalize } from "./vector-math.js";

const API_URL = "https://gen.pollinations.ai/v1/embeddings";
const STORAGE_PREFIX = "vector-vials:v1:daily:";
const APP_URL = "https://vector-vials.pollinations.app";
const REQUEST_TIMEOUT_MS = 30_000;

class AppError extends Error {
    constructor(code, message) {
        super(message);
        this.name = "AppError";
        this.code = code;
    }
}

const dom = {};
let activeMode = "daily";
let apiKey = null;
let busy = false;
let uiError = "";
let toastTimer = null;
let todayKey = utcDateKey();
let dailyPuzzle = pickDaily(todayKey);
let dailyState = loadDailyState(todayKey, dailyPuzzle);
let practiceState = null;
let guessListSignature = "";
let rolloverTimer = null;
let rolloverPending = false;
const ingredientCache = new Map();

const dateFormatter = new Intl.DateTimeFormat("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
    timeZone: "UTC",
});

function formatDate(dateKey) {
    return dateFormatter.format(new Date(`${dateKey}T12:00:00Z`));
}

function freshState(puzzle) {
    return { puzzle, guesses: [], status: "playing" };
}

function loadDailyState(dateKey, puzzle) {
    try {
        const raw = localStorage.getItem(STORAGE_PREFIX + dateKey);
        if (!raw) return freshState(puzzle);
        const saved = JSON.parse(raw);
        if (!saved || saved.puzzleId !== puzzle.id || !Array.isArray(saved.guesses)) {
            return freshState(puzzle);
        }
        const guesses = saved.guesses
            .filter(
                (entry) =>
                    entry &&
                    typeof entry.word === "string" &&
                    typeof entry.score === "number" &&
                    Number.isFinite(entry.score),
            )
            .slice(0, MAX_GUESSES)
            .map((entry) => ({
                word: cleanWord(entry.word).slice(0, 40),
                score: entry.score,
            }));
        return { puzzle, guesses, status: resolveStatus(guesses, puzzle) };
    } catch {
        return freshState(puzzle);
    }
}

function saveDaily() {
    try {
        localStorage.setItem(
            STORAGE_PREFIX + todayKey,
            JSON.stringify({
                puzzleId: dailyState.puzzle.id,
                guesses: dailyState.guesses,
                status: dailyState.status,
            }),
        );
    } catch {
        // The game still works when storage is unavailable (private mode, etc.).
    }
}

function applyDailyRollover() {
    if (busy) {
        rolloverPending = true;
        return false;
    }
    rolloverPending = false;
    const nextKey = utcDateKey();
    if (nextKey === todayKey) return false;
    todayKey = nextKey;
    dailyPuzzle = pickDaily(todayKey);
    dailyState = loadDailyState(todayKey, dailyPuzzle);
    guessListSignature = "";
    if (activeMode === "daily") {
        uiError = "";
        if (dom.guessInput) dom.guessInput.value = "";
    }
    if (dom.modeBadge) {
        render();
        if (activeMode === "daily") {
            showToast("A new daily formula has arrived");
        }
    }
    return true;
}

function scheduleDailyRollover() {
    window.clearTimeout(rolloverTimer);
    const delay = msUntilNextUtcMidnight(new Date()) + 1000;
    rolloverTimer = window.setTimeout(() => {
        applyDailyRollover();
        scheduleDailyRollover();
    }, delay);
}

function getActiveState() {
    if (activeMode === "daily") return dailyState;
    if (!practiceState) {
        practiceState = newPracticeState(dailyState.puzzle.id);
    }
    return practiceState;
}

function newPracticeState(avoidId) {
    const pool = PUZZLES.filter((puzzle) => puzzle.id !== avoidId);
    const choices = pool.length > 0 ? pool : PUZZLES;
    const index = Math.floor(Math.random() * choices.length);
    return freshState(choices[index]);
}

function setError(message) {
    uiError = message;
    renderError();
}

function renderError() {
    dom.guessError.hidden = !uiError;
    dom.guessError.textContent = uiError;
    if (uiError) dom.guessInput.setAttribute("aria-invalid", "true");
    else dom.guessInput.removeAttribute("aria-invalid");
}

async function embed(texts) {
    if (!apiKey) {
        throw new AppError(
            "connect",
            "Connect your Pollinations account first — use the Connect Pollinations button in the header.",
        );
    }
    let response;
    try {
        const options = {
            method: "POST",
            headers: {
                Authorization: `Bearer ${apiKey}`,
                "Content-Type": "application/json",
            },
            body: JSON.stringify({ model: MODEL, input: texts }),
        };
        if (typeof AbortSignal.timeout === "function") {
            options.signal = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
        }
        response = await fetch(API_URL, options);
    } catch (error) {
        throw new AppError(
            "network",
            error?.name === "TimeoutError" || error?.name === "AbortError"
                ? "The embedding request timed out. Check your connection and try again."
                : "Could not reach Pollinations. Check your connection and try again.",
        );
    }
    const payload = await response.json().catch(() => null);
    if (!response.ok) {
        const detail =
            payload?.error?.message || payload?.message || payload?.error_description || "";
        if (response.status === 401 || response.status === 403) {
            throw new AppError(
                "auth",
                "Pollinations rejected this key. Disconnect and connect again.",
            );
        }
        if (response.status === 402) {
            throw new AppError(
                "balance",
                detail || "Not enough Pollinations balance for this request.",
            );
        }
        if (response.status === 429) {
            throw new AppError(
                "rate",
                detail || "Rate limited by Pollinations. Wait a moment and try again.",
            );
        }
        throw new AppError(
            "api",
            detail || `Pollinations returned HTTP ${response.status}.`,
        );
    }
    const data = Array.isArray(payload?.data)
        ? [...payload.data].sort((a, b) => a.index - b.index)
        : null;
    if (
        !data ||
        data.length !== texts.length ||
        data.some((item) => !Array.isArray(item.embedding))
    ) {
        throw new AppError(
            "invalid",
            "Pollinations returned an unexpected embedding response.",
        );
    }
    return data.map((item) => item.embedding);
}

async function scoreGuess(state, word) {
    const { puzzle } = state;
    let ingredients = ingredientCache.get(puzzle.id);
    let guessVector;
    if (!ingredients) {
        const embedded = await embed([puzzle.a, puzzle.b, puzzle.c, word]);
        ingredients = embedded.slice(0, 3).map(normalize);
        if (ingredients.some((vector) => !vector)) {
            throw new AppError(
                "invalid",
                "Pollinations returned an empty embedding.",
            );
        }
        ingredientCache.set(puzzle.id, ingredients);
        guessVector = embedded[3];
    } else {
        [guessVector] = await embed([word]);
    }
    const target = combine(ingredients[0], ingredients[1], ingredients[2]);
    const score = cosine(target, guessVector);
    if (!Number.isFinite(score)) {
        throw new AppError(
            "invalid",
            "Could not compute a similarity score for that word.",
        );
    }
    return score;
}

async function handleSubmit(event) {
    event.preventDefault();
    if (busy) return;
    applyDailyRollover();
    const state = getActiveState();
    if (state.status !== "playing") return;
    const word = cleanWord(dom.guessInput.value);
    const validation = validateGuess(word, state);
    if (validation) {
        setError(validation);
        dom.guessInput.focus();
        return;
    }
    if (!apiKey) {
        setError(
            "Connect your Pollinations account first — use the Connect Pollinations button in the header.",
        );
        highlightConnect();
        return;
    }
    setError("");
    busy = true;
    render();
    try {
        const score = await scoreGuess(state, word);
        state.guesses.push({ word, score });
        if (score >= state.puzzle.threshold) state.status = "won";
        else if (state.guesses.length >= MAX_GUESSES) state.status = "lost";
        if (state === dailyState) saveDaily();
        dom.guessInput.value = "";
    } catch (error) {
        setError(
            error instanceof AppError
                ? error.message
                : "Something went wrong while brewing. Try again.",
        );
    } finally {
        busy = false;
        if (rolloverPending) applyDailyRollover();
        render();
        if (getActiveState() === state && state.status === "playing") {
            dom.guessInput.focus();
        }
    }
}

function highlightConnect() {
    window.scrollTo({ top: 0, behavior: "smooth" });
    dom.connectWrap.classList.remove("pulse-attention");
    // Force a reflow so the animation can replay on consecutive clicks.
    void dom.connectWrap.offsetWidth;
    dom.connectWrap.classList.add("pulse-attention");
    window.setTimeout(
        () => dom.connectWrap.classList.remove("pulse-attention"),
        1000,
    );
}

function renderFormula(puzzle) {
    const vial = (text, isResult = false) => {
        const element = document.createElement("span");
        element.className = isResult ? "vial vial-result" : "vial";
        element.textContent = text;
        return element;
    };
    const operator = (text, isEquals = false) => {
        const element = document.createElement("span");
        element.className = isEquals
            ? "formula-op is-equals"
            : "formula-op";
        element.textContent = text;
        element.setAttribute("aria-hidden", "true");
        return element;
    };
    dom.formula.replaceChildren(
        vial(puzzle.a),
        operator("−"),
        vial(puzzle.b),
        operator("+"),
        vial(puzzle.c),
        operator("=", true),
        vial("?", true),
    );
    dom.formula.setAttribute(
        "aria-label",
        `${puzzle.a} minus ${puzzle.b} plus ${puzzle.c} equals a mystery word`,
    );
}

function renderGuesses(state) {
    const signature = [
        state.puzzle.id,
        state.status,
        ...state.guesses.map((guess) => `${guess.word}:${guess.score}`),
    ].join("|");
    if (signature === guessListSignature) return;
    guessListSignature = signature;

    const fragment = document.createDocumentFragment();
    state.guesses.forEach((guess, index) => {
        const grade = gradeFor(guess.score, state.puzzle.threshold);
        const row = document.createElement("li");
        row.className = "guess-row";
        if (grade.tone === "win") row.classList.add("is-win");
        else if (grade.tone === "hot") row.classList.add("is-hot");
        else if (grade.tone === "warm") row.classList.add("is-warm");
        row.style.animationDelay = `${Math.min(index, 4) * 35}ms`;

        const rank = document.createElement("span");
        rank.className = "guess-rank";
        rank.textContent = String(index + 1);

        const main = document.createElement("div");
        main.className = "guess-main";

        const wordLine = document.createElement("div");
        wordLine.className = "guess-word-line";
        const word = document.createElement("strong");
        word.className = "guess-word";
        word.textContent = guess.word;
        const gradeLabel = document.createElement("span");
        gradeLabel.className = "guess-grade";
        gradeLabel.textContent = grade.label;
        wordLine.append(word, gradeLabel);

        const meter = document.createElement("div");
        meter.className = "meter";
        meter.setAttribute("role", "presentation");
        const fill = document.createElement("span");
        fill.className = "meter-fill";
        const percent = Math.min(100, Math.max(0, guess.score * 100));
        fill.style.setProperty("--score-width", `${percent.toFixed(1)}%`);
        meter.append(fill);

        main.append(wordLine, meter);

        const score = document.createElement("span");
        score.className = "guess-score";
        score.textContent = formatPercent(guess.score);

        row.append(rank, main, score);
        fragment.append(row);
    });
    dom.guessList.replaceChildren(fragment);
}

function strong(text) {
    const element = document.createElement("strong");
    element.textContent = text;
    return element;
}

function renderResult(state) {
    const finished = state.status !== "playing";
    dom.resultPanel.hidden = !finished;
    if (!finished) return;

    const won = state.status === "won";
    const { puzzle, guesses } = state;
    const threshold = `${Math.round(puzzle.threshold * 100)}%`;
    dom.resultPanel.classList.toggle("is-loss", !won);
    dom.resultHalo.textContent = won ? "✦" : "◇";
    dom.shareButton.hidden = activeMode !== "daily";
    dom.nextButton.hidden = activeMode !== "practice";

    if (won) {
        const winning = guesses[guesses.length - 1];
        dom.resultKicker.textContent = "Formula stabilized";
        dom.resultTitle.textContent =
            guesses.length === 1
                ? "First-try alchemy!"
                : `Stabilized in ${guesses.length} brew${guesses.length === 1 ? "" : "s"}!`;
        const parts = [
            "Your brew ",
            strong(`“${winning.word}”`),
            " hit ",
            strong(formatPercent(winning.score)),
            ", reaching the ",
            strong(threshold),
            " target.",
        ];
        if (winning.word.toLowerCase() !== puzzle.answer.toLowerCase()) {
            parts.push(" Reference brew: ", strong(puzzle.answer), ".");
        }
        if (activeMode === "daily") {
            parts.push(" A new formula arrives at 00:00 UTC.");
        }
        dom.resultBody.replaceChildren(...parts);
    } else {
        const best = guesses.reduce(
            (current, guess) =>
                !current || guess.score > current.score ? guess : current,
            null,
        );
        dom.resultKicker.textContent = "Cauldron settled";
        dom.resultTitle.textContent = "The vial settles.";
        const parts = [
            "No brew reached ",
            strong(threshold),
            ` in ${MAX_GUESSES} tries. A reference brew was `,
            strong(puzzle.answer),
            ".",
        ];
        if (best) {
            parts.push(
                " Closest: ",
                strong(`“${best.word}”`),
                " at ",
                strong(formatPercent(best.score)),
                ".",
            );
        }
        if (activeMode === "daily") {
            parts.push(" A new formula arrives at 00:00 UTC.");
        } else {
            parts.push(" Deal another practice formula below.");
        }
        dom.resultBody.replaceChildren(...parts);
    }
}

function renderConnection() {
    const online = Boolean(apiKey);
    dom.statusDot.classList.toggle("is-online", online);
    dom.statusLabel.textContent = online ? "Connected" : "Not connected";
    dom.connectionStatus.textContent = online
        ? "Connected. Your brews are billed to your Pollinations balance or quest credit; the key stays in this tab."
        : "Use Connect Pollinations in the header to start. Your key is held in sessionStorage by the official <polli-connect> widget.";
}

function render() {
    const state = getActiveState();
    const { puzzle } = state;

    dom.dateLabel.textContent = formatDate(todayKey);
    dom.dailyTab.classList.toggle("is-active", activeMode === "daily");
    dom.practiceTab.classList.toggle("is-active", activeMode === "practice");
    dom.dailyTab.setAttribute(
        "aria-selected",
        String(activeMode === "daily"),
    );
    dom.practiceTab.setAttribute(
        "aria-selected",
        String(activeMode === "practice"),
    );
    dom.dailyTab.disabled = busy;
    dom.practiceTab.disabled = busy;
    dom.puzzlePanel.setAttribute(
        "aria-labelledby",
        activeMode === "daily" ? "daily-tab" : "practice-tab",
    );

    dom.modeBadge.textContent =
        activeMode === "daily"
            ? `Daily · ${formatDate(todayKey)}`
            : "Practice · random";
    dom.formulaCaption.textContent =
        activeMode === "daily" ? "Today's equation" : "Practice equation";
    dom.targetStrength.textContent = `${Math.round(puzzle.threshold * 100)}%`;
    dom.maxGuesses.textContent = String(MAX_GUESSES);
    renderFormula(puzzle);
    renderGuesses(state);

    const playing = state.status === "playing";
    dom.emptyState.hidden = state.guesses.length > 0 || !playing;
    dom.guessForm.hidden = !playing;
    dom.connectBanner.hidden = Boolean(apiKey) || !playing;
    dom.guessInput.disabled = busy;
    dom.brewButton.disabled = busy;
    dom.brewButton.classList.toggle("is-busy", busy);
    dom.brewLabel.textContent = busy ? "Brewing…" : "Brew";
    renderError();
    renderResult(state);
    renderConnection();
}

function switchMode(mode) {
    if (busy) return;
    applyDailyRollover();
    if (activeMode === mode) return;
    activeMode = mode;
    uiError = "";
    dom.guessInput.value = "";
    if (mode === "practice" && !practiceState) {
        practiceState = newPracticeState(dailyState.puzzle.id);
    }
    render();
    if (getActiveState().status === "playing") dom.guessInput.focus();
}

function dealPractice() {
    if (busy) return;
    applyDailyRollover();
    activeMode = "practice";
    const previousId = practiceState?.puzzle.id ?? dailyState.puzzle.id;
    practiceState = newPracticeState(previousId);
    uiError = "";
    dom.guessInput.value = "";
    render();
    dom.guessInput.focus();
}

async function copyText(text) {
    if (navigator.clipboard?.writeText) {
        try {
            await navigator.clipboard.writeText(text);
            return true;
        } catch {
            // Fall through to the textarea fallback.
        }
    }
    try {
        const area = document.createElement("textarea");
        area.value = text;
        area.setAttribute("readonly", "");
        area.style.position = "fixed";
        area.style.opacity = "0";
        document.body.append(area);
        area.select();
        const copied = document.execCommand("copy");
        area.remove();
        return copied;
    } catch {
        return false;
    }
}

async function shareDailyResult() {
    applyDailyRollover();
    if (activeMode !== "daily" || dailyState.status === "playing") return;
    const state = dailyState;
    const marks = state.guesses
        .map((guess) => {
            if (guess.score >= state.puzzle.threshold) return "🟩";
            const ratio = guess.score / state.puzzle.threshold;
            if (ratio >= 0.75) return "🟨";
            if (ratio >= 0.5) return "🟧";
            return "⬜";
        })
        .join("");
    const outcome =
        state.status === "won"
            ? `${state.guesses.length}/${MAX_GUESSES} brews`
            : `X/${MAX_GUESSES} brews · ${state.puzzle.answer}`;
    const text = [
        `Vector Vials · ${formatDate(todayKey)}`,
        `${state.puzzle.a} − ${state.puzzle.b} + ${state.puzzle.c} = ?`,
        `${outcome} ${marks}`,
        APP_URL,
    ].join("\n");
    const copied = await copyText(text);
    showToast(copied ? "Result copied to clipboard" : "Could not copy the result");
}

function showToast(message) {
    dom.toast.textContent = message;
    dom.toast.classList.add("is-visible");
    window.clearTimeout(toastTimer);
    toastTimer = window.setTimeout(
        () => dom.toast.classList.remove("is-visible"),
        2600,
    );
}

function setApiKey(key) {
    const next = typeof key === "string" && key.length > 0 ? key : null;
    if (next === apiKey) return;
    apiKey = next;
    renderConnection();
    if (apiKey) {
        dom.connectBanner.hidden = true;
    } else if (getActiveState().status === "playing") {
        dom.connectBanner.hidden = false;
    }
}

async function setupConnect() {
    try {
        await customElements.whenDefined("polli-connect");
        const widget = document.querySelector("polli-connect");
        if (!widget) return;
        const sync = () =>
            setApiKey(typeof widget.apiKey === "string" ? widget.apiKey : null);
        widget.addEventListener("change", sync);
        sync();
        // The web component hydrates its provider shortly after definition; if a
        // session key arrives without a change event, pick it up here.
        let attempts = 0;
        const timer = window.setInterval(() => {
            attempts += 1;
            if (widget.apiKey) {
                sync();
                window.clearInterval(timer);
            } else if (attempts >= 20) {
                window.clearInterval(timer);
            }
        }, 250);
    } catch {
        // The connect script is optional until the visitor tries to brew.
    }
}

function cacheDom() {
    const byId = (id) => document.getElementById(id);
    Object.assign(dom, {
        connectWrap: document.querySelector(".connect-wrap"),
        dailyTab: byId("daily-tab"),
        practiceTab: byId("practice-tab"),
        modeBadge: byId("mode-badge"),
        puzzlePanel: byId("puzzle-panel"),
        formulaCaption: byId("formula-caption"),
        formula: byId("formula-heading"),
        targetStrength: byId("target-strength"),
        maxGuesses: byId("max-guesses"),
        connectBanner: byId("connect-banner"),
        emptyState: byId("empty-state"),
        guessList: byId("guess-list"),
        guessForm: byId("guess-form"),
        guessInput: byId("guess-input"),
        brewButton: byId("brew-button"),
        brewLabel: byId("brew-label"),
        guessError: byId("guess-error"),
        resultPanel: byId("result-panel"),
        resultKicker: byId("result-kicker"),
        resultTitle: byId("result-title"),
        resultBody: byId("result-body"),
        resultHalo: byId("result-halo"),
        shareButton: byId("share-button"),
        nextButton: byId("next-button"),
        statusDot: byId("status-dot"),
        statusLabel: byId("status-label"),
        connectionStatus: byId("connection-status"),
        toast: byId("toast"),
        dateLabel: byId("date-label"),
    });
}

function bindEvents() {
    dom.guessForm.addEventListener("submit", handleSubmit);
    dom.guessInput.addEventListener("input", () => {
        if (uiError) {
            uiError = "";
            renderError();
        }
    });
    dom.dailyTab.addEventListener("click", () => switchMode("daily"));
    dom.practiceTab.addEventListener("click", () => switchMode("practice"));
    dom.shareButton.addEventListener("click", shareDailyResult);
    dom.nextButton.addEventListener("click", dealPractice);
    document.addEventListener("visibilitychange", () => {
        if (!document.hidden) applyDailyRollover();
    });
    window.addEventListener("focus", () => applyDailyRollover());
}

function init() {
    cacheDom();
    bindEvents();
    render();
    scheduleDailyRollover();
    setupConnect();
}

init();
