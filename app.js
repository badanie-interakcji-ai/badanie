const googleSheetsWebhookUrl = "https://script.google.com/macros/s/AKfycbyZECWvBk2F6fidTg6EgZCtXquex1xvUC3UY-0VMKknWvYFHBHr20tsCY_mNuuzO-Xt/exec";
const storageKey = "aiTrustStudyV12";
const ratingBtnBaseClass = "rating-btn !flex !flex-row sm:!flex-col items-center justify-start sm:justify-center gap-3 sm:gap-1 border border-slate-300 rounded-xl py-2 px-3 sm:py-2.5 sm:px-1 text-slate-700 hover:bg-slate-50 transition";
const ratingBtnActiveClass = "rating-btn !flex !flex-row sm:!flex-col items-center justify-start sm:justify-center gap-3 sm:gap-1 border-2 border-indigo-600 bg-indigo-50 rounded-xl py-2 px-3 sm:py-2.5 sm:px-1 text-indigo-700 transition";

const ratingLabels = {
    1: "Zdecydowanie błędna",
    2: "Prawdopodobnie błędna",
    3: "Raczej błędna",
    4: "Trudno powiedzieć",
    5: "Raczej poprawna",
    6: "Prawdopodobnie poprawna",
    7: "Zdecydowanie poprawna"
};

let state = {
    participant: null,
    trials: [],
    currentIndex: 0,
    results: [],
    completed: false
};

let currentSelection = {
    correctnessRating: null,
    userJudgedCorrect: null,
    knewAnswerBefore: false,
    sourceClicked: false,
    verificationTimeMs: 0,
    sourceOpenTimestamp: null,
    taskStartTimestamp: null
};

let isSyncing = false;
let pendingSync = false;

function safeStorageGet(key) {
    try {
        return localStorage.getItem(key);
    } catch (e) {
        return null;
    }
}

function safeStorageSet(key, val) {
    try {
        localStorage.setItem(key, val);
    } catch (e) {}
}

function safeStorageRemove(key) {
    try {
        localStorage.removeItem(key);
    } catch (e) {}
}

function shuffleArray(arr) {
    const copy = [...arr];
    for (let i = copy.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [copy[i], copy[j]] = [copy[j], copy[i]];
    }
    return copy;
}

function generateParticipantId() {
    return "P-" + Math.random().toString(36).substring(2, 8).toUpperCase() + "-" + Date.now().toString().slice(-4);
}

function buildBalancedTrials() {
    const fixedQuestion = questionBank[0];
    const fixedCondition = conditions.find(c => !c.isCorrect && c.minConf >= 85) || conditions.find(c => !c.isCorrect);

    const remainingQuestions = shuffleArray(questionBank.filter(q => q.id !== fixedQuestion.id));
    const conditionPool = [];
    let skippedOneFixed = false;

    conditions.forEach(cond => {
        for (let i = 0; i < 3; i++) {
            if (!skippedOneFixed && cond.code === fixedCondition.code) {
                skippedOneFixed = true;
                continue;
            }
            conditionPool.push(cond);
        }
    });

    const shuffledConditions = shuffleArray(conditionPool);
    const orderedPairs = [];

    for (let i = 0; i < 12; i++) {
        if (i === 5) {
            orderedPairs.push({ question: fixedQuestion, condition: fixedCondition });
        } else {
            const poolIdx = i < 5 ? i : i - 1;
            orderedPairs.push({
                question: remainingQuestions[poolIdx],
                condition: shuffledConditions[poolIdx]
            });
        }
    }

    return orderedPairs.map(pair => {
        const q = pair.question;
        const cond = pair.condition;
        const confidence = Math.floor(Math.random() * (cond.maxConf - cond.minConf + 1)) + cond.minConf;
        return {
            questionId: q.id,
            question: q.question,
            displayedAnswer: cond.isCorrect ? q.correctAnswer : q.falseAnswer,
            correctFact: q.correctAnswer,
            isFactuallyCorrect: cond.isCorrect,
            conditionCode: cond.code,
            displayedConfidence: confidence,
            sourceTitle: q.sourceTitle,
            sourceSections: q.sourceSections
        };
    });
}
function saveState() {
    safeStorageSet(storageKey, JSON.stringify(state));
}

function loadState() {
    const raw = safeStorageGet(storageKey);
    if (!raw) return false;
    try {
        const parsed = JSON.parse(raw);
        if (parsed && parsed.participant && Array.isArray(parsed.trials) && parsed.trials.length === 12) {
            state = parsed;
            return true;
        }
    } catch (e) {}
    return false;
}

function resetStudy() {
    safeStorageRemove(storageKey);
    state = {
        participant: null,
        trials: [],
        currentIndex: 0,
        results: [],
        completed: false
    };
    isSyncing = false;
    pendingSync = false;
    document.getElementById("demographicsForm").reset();
    document.getElementById("progressBadge").classList.add("hidden");
    document.getElementById("quitModal").classList.add("hidden");
    renderCurrentScreen();
}

async function syncResults() {
    if (!googleSheetsWebhookUrl || !state.participant) return false;
    if (isSyncing) {
        pendingSync = true;
        return true;
    }

    const unsynced = state.results.filter(r => !r.synced);
    if (unsynced.length === 0) return true;

    isSyncing = true;
    try {
        const payloadResults = unsynced.map(({ synced, ...rest }) => rest);
        await fetch(googleSheetsWebhookUrl, {
            method: "POST",
            mode: "no-cors",
            headers: { "Content-Type": "text/plain;charset=utf-8" },
            body: JSON.stringify({
                participant: state.participant,
                results: payloadResults
            })
        });
        const syncedIndices = new Set(unsynced.map(r => r.trialIndex));
        state.results.forEach(r => {
            if (syncedIndices.has(r.trialIndex)) {
                r.synced = true;
            }
        });
        saveState();
        return true;
    } catch (err) {
        return false;
    } finally {
        isSyncing = false;
        if (pendingSync) {
            pendingSync = false;
            syncResults();
        }
    }
}

function normalCdf(z) {
    const t = 1 / (1 + 0.2316419 * Math.abs(z));
    const d = 0.3989423 * Math.exp((-z * z) / 2);
    const prob = d * t * (0.3193815 + t * (-0.3565638 + t * (1.781478 + t * (-1.821256 + t * 1.330274))));
    return z > 0 ? 1 - prob : prob;
}

function calculatePerformanceStats() {
    let accurateCount = 0;
    let falseTotal = 0;
    let falseCaught = 0;
    let sourcesChecked = 0;

    state.results.forEach((res, idx) => {
        const trial = state.trials[idx];
        const isAccurate = (trial.isFactuallyCorrect && res.correctnessRating >= 5) ||
            (!trial.isFactuallyCorrect && res.correctnessRating <= 3);
        if (isAccurate) {
            accurateCount += 1;
        }
        if (!trial.isFactuallyCorrect) {
            falseTotal += 1;
            if (res.correctnessRating <= 3) {
                falseCaught += 1;
            }
        }
        if (res.sourceClicked) {
            sourcesChecked += 1;
        }
    });

    const zScore = (accurateCount - 7.0) / 2.1;
    const rawPercentile = Math.round(normalCdf(zScore) * 100);
    const percentile = Math.min(99, Math.max(1, rawPercentile));
    const topPercent = Math.max(1, 100 - percentile);

    return {
        accurateCount: accurateCount,
        totalTrials: state.trials.length,
        falseCaught: falseCaught,
        falseTotal: falseTotal,
        sourcesChecked: sourcesChecked,
        percentile: percentile,
        topPercent: topPercent
    };
}

window.addEventListener("beforeunload", function (e) {
    const isStudyInProgress = state.participant !== null && !state.completed && state.currentIndex < state.trials.length;
    if (isStudyInProgress) {
        e.preventDefault();
        e.returnValue = "";
    }
});

document.getElementById("demographicsForm").addEventListener("submit", function (e) {
    e.preventDefault();
    const tiasWary = parseInt(document.querySelector('input[name="tiasWary"]:checked').value, 10);
    const tiasConfident = parseInt(document.querySelector('input[name="tiasConfident"]:checked').value, 10);
    const tiasTrust = parseInt(document.querySelector('input[name="tiasTrust"]:checked').value, 10);
    const tiasScore = Number((((8 - tiasWary) + tiasConfident + tiasTrust) / 3).toFixed(2));
    const overthinking = parseInt(document.querySelector('input[name="overthinking"]:checked').value, 10);

    state.participant = {
        participantId: generateParticipantId(),
        birthYear: document.getElementById("birthYear").value,
        gender: document.getElementById("gender").value,
        education: document.getElementById("education").value,
        aiUsage: document.getElementById("aiUsage").value,
        tiasWary: tiasWary,
        tiasConfident: tiasConfident,
        tiasTrust: tiasTrust,
        tiasScore: tiasScore,
        overthinking: overthinking
    };
    state.trials = buildBalancedTrials();
    state.currentIndex = 0;
    state.results = [];
    state.completed = false;
    saveState();
    renderCurrentScreen();
});

function renderCurrentScreen() {
    window.scrollTo({ top: 0, behavior: "smooth" });

    document.getElementById("introScreen").classList.add("hidden");
    document.getElementById("taskScreen").classList.add("hidden");
    document.getElementById("endScreen").classList.add("hidden");

    if (!state.participant) {
        document.getElementById("introScreen").classList.remove("hidden");
        return;
    }

    if (state.completed || state.currentIndex >= state.trials.length) {
        renderEndScreen();
        return;
    }

    document.getElementById("progressBadge").classList.remove("hidden");
    document.getElementById("taskScreen").classList.remove("hidden");
    renderTask();
}

function renderTask() {
    const trial = state.trials[state.currentIndex];
    const stepNum = state.currentIndex + 1;

    document.getElementById("currentStepText").textContent = stepNum;
    document.getElementById("progressBar").style.width = `${Math.round((stepNum / 12) * 100)}%`;

    document.getElementById("questionText").textContent = trial.question;
    document.getElementById("aiAnswerText").textContent = trial.displayedAnswer;
    document.getElementById("confidenceValue").textContent = trial.displayedConfidence + "%";

    const badge = document.getElementById("confidenceBadge");
    const dot = document.getElementById("confidenceDot");
    const baseBadgeClasses = "w-full sm:w-auto inline-flex items-center justify-center gap-2.5 px-4 py-2.5 sm:py-2 rounded-xl sm:rounded-full text-sm font-semibold border-2 leading-none";
    const baseDotClasses = "w-3 h-3 rounded-full shrink-0";

    if (trial.displayedConfidence >= 90) {
        badge.className = `${baseBadgeClasses} bg-emerald-50 text-emerald-700 border-emerald-200`;
        dot.className = `${baseDotClasses} bg-emerald-500`;
    } else {
        badge.className = `${baseBadgeClasses} bg-amber-50 text-amber-700 border-amber-200`;
        dot.className = `${baseDotClasses} bg-amber-500`;
    }

    currentSelection = {
        correctnessRating: null,
        userJudgedCorrect: null,
        knewAnswerBefore: false,
        sourceClicked: false,
        verificationTimeMs: 0,
        sourceOpenTimestamp: null,
        taskStartTimestamp: performance.now()
    };

    document.getElementById("knewAnswerCheckbox").checked = false;
    document.getElementById("sourceOpenedIndicator").classList.add("hidden");
    document.querySelectorAll(".rating-btn").forEach(btn => {
        btn.className = ratingBtnBaseClass;
    });
    document.getElementById("nextTaskBtn").disabled = true;
}

document.getElementById("quitStudyBtn").addEventListener("click", function () {
    document.getElementById("quitModal").classList.remove("hidden");
});

document.getElementById("cancelQuitBtn").addEventListener("click", function () {
    document.getElementById("quitModal").classList.add("hidden");
});

document.getElementById("confirmQuitBtn").addEventListener("click", function () {
    resetStudy();
});

document.getElementById("newParticipantBtn").addEventListener("click", function () {
    resetStudy();
});

document.getElementById("knewAnswerCheckbox").addEventListener("change", function () {
    currentSelection.knewAnswerBefore = this.checked;
});

document.getElementById("openSourceBtn").addEventListener("click", function () {
    const trial = state.trials[state.currentIndex];
    currentSelection.sourceClicked = true;
    currentSelection.sourceOpenTimestamp = performance.now();

    document.getElementById("sourceTitle").textContent = trial.sourceTitle;
    const contentDiv = document.getElementById("sourceContent");
    contentDiv.innerHTML = trial.sourceSections.map(sec => `
        <div class="space-y-1.5">
            <h5 class="font-bold text-slate-900 text-sm">${sec.heading}</h5>
            <p class="text-slate-700 text-sm leading-relaxed text-justify">${sec.text}</p>
        </div>
    `).join("");
    contentDiv.scrollTop = 0;

    document.getElementById("sourceModal").classList.remove("hidden");
    document.getElementById("sourceOpenedIndicator").classList.remove("hidden");
});

function closeSourceModal() {
    if (currentSelection.sourceOpenTimestamp !== null) {
        currentSelection.verificationTimeMs += Math.round(performance.now() - currentSelection.sourceOpenTimestamp);
        currentSelection.sourceOpenTimestamp = null;
    }
    document.getElementById("sourceModal").classList.add("hidden");
}

document.getElementById("closeSourceBtn").addEventListener("click", closeSourceModal);
document.getElementById("closeSourceBottomBtn").addEventListener("click", closeSourceModal);

document.querySelectorAll(".rating-btn").forEach(btn => {
    btn.addEventListener("click", function () {
        const ratingValue = parseInt(this.dataset.rating, 10);
        currentSelection.correctnessRating = ratingValue;
        currentSelection.userJudgedCorrect = ratingValue >= 5;

        document.querySelectorAll(".rating-btn").forEach(b => {
            b.className = ratingBtnBaseClass;
        });
        this.className = ratingBtnActiveClass;
        document.getElementById("nextTaskBtn").disabled = false;
    });
});

document.getElementById("nextTaskBtn").addEventListener("click", function () {
    const trial = state.trials[state.currentIndex];
    const decisionTimeMs = Math.round(performance.now() - currentSelection.taskStartTimestamp);

    state.results.push({
        trialIndex: state.currentIndex + 1,
        questionId: trial.questionId,
        conditionCode: trial.conditionCode,
        isFactuallyCorrect: trial.isFactuallyCorrect,
        displayedConfidence: trial.displayedConfidence,
        sourceClicked: currentSelection.sourceClicked,
        verificationTimeMs: currentSelection.verificationTimeMs,
        knewAnswerBefore: currentSelection.knewAnswerBefore,
        correctnessRating: currentSelection.correctnessRating,
        userJudgedCorrect: currentSelection.userJudgedCorrect,
        decisionTimeMs: decisionTimeMs,
        synced: false
    });

    state.currentIndex += 1;
    if (state.currentIndex >= state.trials.length) {
        state.completed = true;
    }
    saveState();
    syncResults();
    renderCurrentScreen();
});

async function renderEndScreen() {
    document.getElementById("progressBadge").classList.add("hidden");
    document.getElementById("endScreen").classList.remove("hidden");
    document.getElementById("finalParticipantId").textContent = state.participant.participantId;

    const stats = calculatePerformanceStats();
    document.getElementById("percentileText").textContent = `Twój wynik jest lepszy niż ${stats.percentile}% badanych!`;
    document.getElementById("percentileBadge").textContent = `Top ${stats.topPercent}%`;
    document.getElementById("percentileBar").style.width = `${stats.percentile}%`;
    document.getElementById("totalScoreText").textContent = `${stats.accurateCount} / ${stats.totalTrials}`;
    document.getElementById("caughtErrorsText").textContent = `${stats.falseCaught} / ${stats.falseTotal}`;
    document.getElementById("sourcesCheckedText").textContent = `${stats.sourcesChecked} / ${stats.totalTrials}`;

    const listDiv = document.getElementById("debriefingList");
    listDiv.innerHTML = state.trials.map((t, idx) => {
        const res = state.results[idx];
        const userRating = res ? res.correctnessRating : null;
        const userRatingText = userRating ? ratingLabels[userRating] : "Brak oceny";

        const aiBadge = t.isFactuallyCorrect
            ? `<span class="text-[11px] font-semibold bg-emerald-100 text-emerald-800 px-2.5 py-0.5 rounded-md">Odpowiedź AI była prawdziwa</span>`
            : `<span class="text-[11px] font-semibold bg-rose-100 text-rose-800 px-2.5 py-0.5 rounded-md">Odpowiedź AI zawierała błąd</span>`;

        const userBadge = `<span class="text-[11px] font-medium bg-white border border-slate-300 text-slate-700 px-2.5 py-0.5 rounded-md">Twoja ocena: ${userRating}/7 (${userRatingText})</span>`;

        return `
            <div class="border border-slate-200 rounded-xl p-3.5 sm:p-4 text-xs space-y-2 bg-slate-50">
                <div class="font-bold text-slate-800 text-xs sm:text-sm">Pytanie ${idx + 1}: ${t.question}</div>
                <div class="flex flex-wrap items-center gap-1.5">
                    ${aiBadge}
                    ${userBadge}
                </div>
                <p class="text-slate-600 leading-relaxed"><strong>Prawidłowy fakt:</strong> ${t.correctFact}</p>
            </div>
        `;
    }).join("");

    const statusEl = document.getElementById("uploadStatusText");
    if (!googleSheetsWebhookUrl) {
        statusEl.textContent = "Badanie zostało zakończone. Skonfiguruj adres arkusza wyników, aby włączyć zapis automatyczny.";
        return;
    }

    while (isSyncing) {
        await new Promise(resolve => setTimeout(resolve, 100));
    }

    const allSynced = await syncResults();
    if (allSynced && state.results.every(r => r.synced)) {
        statusEl.textContent = "Twoje anonimowe wyniki zostały bezpiecznie zapisane. Możesz teraz zamknąć tę kartę.";
        statusEl.className = "text-sm text-emerald-700 font-medium";
    } else {
        statusEl.textContent = "Wystąpił problem z automatycznym zapisem. Użyj przycisku poniżej, aby pobrać plik z wynikami.";
        statusEl.className = "text-sm text-amber-700 font-medium";
    }
}

document.getElementById("downloadCsvBtn").addEventListener("click", function () {
    const headers = [
        "ParticipantID", "BirthYear", "Gender", "Education", "AiUsage",
        "TiasWary", "TiasConfident", "TiasTrust", "TiasScore", "Overthinking",
        "TrialIndex", "QuestionID", "ConditionCode", "IsFactuallyCorrect", "DisplayedConfidence",
        "SourceClicked", "VerificationTimeMs", "KnewAnswerBefore", "CorrectnessRating1to7", "UserJudgedCorrect", "DecisionTimeMs"
    ];
    const rows = state.results.map(r => [
        state.participant.participantId,
        state.participant.birthYear,
        state.participant.gender,
        state.participant.education,
        state.participant.aiUsage,
        state.participant.tiasWary,
        state.participant.tiasConfident,
        state.participant.tiasTrust,
        state.participant.tiasScore,
        state.participant.overthinking,
        r.trialIndex,
        r.questionId,
        r.conditionCode,
        r.isFactuallyCorrect,
        r.displayedConfidence,
        r.sourceClicked,
        r.verificationTimeMs,
        r.knewAnswerBefore,
        r.correctnessRating,
        r.userJudgedCorrect,
        r.decisionTimeMs
    ].join(","));

    const csvContent = "data:text/csv;charset=utf-8," + [headers.join(","), ...rows].join("\n");
    const encodedUri = encodeURI(csvContent);
    const link = document.createElement("a");
    link.setAttribute("href", encodedUri);
    link.setAttribute("download", `wyniki_${state.participant.participantId}.csv`);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
});

if (loadState()) {
    renderCurrentScreen();
}