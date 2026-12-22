"use strict";

/**
 * src/workers/quiz_answer_cache.js
 *
 * Shared persistent JSON cache for verified RoV Academy chapter quiz answers.
 * Keyed by chapterId + deterministic SHA-256 signature of questions and choices
 * so stale caches auto-invalidate whenever Garena updates a chapter's quiz.
 */

const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");

function stripHtml(html) {
  return String(html || "")
    .replace(/<[^>]*>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

function computeQuizSignature(quizList) {
  const list = Array.isArray(quizList) ? quizList : [];
  const normalized = list.map((q) => ({
    q: q?.id ?? stripHtml(q?.question),
    c: (Array.isArray(q?.choice) ? q.choice : []).map((ch) => String(ch?.id ?? "")),
  }));
  return crypto
    .createHash("sha256")
    .update(JSON.stringify(normalized))
    .digest("hex")
    .slice(0, 16);
}

function isValidAnswersArray(answers) {
  return (
    Array.isArray(answers) &&
    answers.length > 0 &&
    answers.every((a) => typeof a === "string" && a.trim().length > 0)
  );
}

function writeJsonAtomic(filePath, data) {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const tmp = path.join(
    dir,
    `.${path.basename(filePath)}.${process.pid}.${Date.now()}.${crypto.randomBytes(4).toString("hex")}.tmp`
  );
  try {
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2) + "\n", "utf8");
    fs.renameSync(tmp, filePath);
  } catch (err) {
    try {
      if (fs.existsSync(tmp)) fs.unlinkSync(tmp);
    } catch (_cleanupErr) {}
    throw err;
  }
}

class QuizAnswerCache {
  /**
   * @param {Object} options
   * @param {string} options.cachePath - Absolute or relative path to quiz_cache.json
   * @param {Function} [options.nowFn] - Clock function returning a Date
   */
  constructor({ cachePath, nowFn = () => new Date() }) {
    this.cachePath = path.resolve(cachePath);
    this.nowFn = nowFn;
    this.data = this._load();
  }

  _load() {
    try {
      if (!fs.existsSync(this.cachePath)) {
        return { version: 1, chapters: {} };
      }
      const parsed = JSON.parse(fs.readFileSync(this.cachePath, "utf8"));
      if (parsed && typeof parsed === "object" && parsed.chapters && typeof parsed.chapters === "object") {
        const cleanChapters = {};
        for (const [k, entry] of Object.entries(parsed.chapters)) {
          if (entry && typeof entry === "object" && isValidAnswersArray(entry.answers)) {
            cleanChapters[k] = entry;
          }
        }
        return {
          version: Number(parsed.version || 1),
          chapters: cleanChapters,
        };
      }
    } catch (_e) {
      // Corrupt or unreadable cache falls back cleanly to empty state
    }
    return { version: 1, chapters: {} };
  }

  _persist() {
    writeJsonAtomic(this.cachePath, this.data);
  }

  /**
   * Retrieve cached answers directly by chapterId without requiring /api/quiz first.
   * Used for instant direct submission; falls back to /api/quiz if rejected.
   */
  getDirectAnswers(chapterId) {
    const entry = this.data.chapters[String(chapterId)];
    if (!entry || !isValidAnswersArray(entry.answers)) {
      return null;
    }
    return [...entry.answers];
  }

  /**
   * Retrieve cached answers if signature and choice IDs still match the live quiz.
   */
  getAnswers(chapterId, quizList) {
    if (!Array.isArray(quizList) || quizList.length === 0) return null;
    const entry = this.data.chapters[String(chapterId)];
    if (!entry || !isValidAnswersArray(entry.answers) || entry.answers.length !== quizList.length) {
      return null;
    }
    if (entry.signature !== computeQuizSignature(quizList)) {
      return null;
    }
    for (let i = 0; i < quizList.length; i++) {
      const choices = Array.isArray(quizList[i]?.choice) ? quizList[i].choice : [];
      const ans = entry.answers[i];
      if (!choices.some((c) => c?.id === ans)) {
        return null;
      }
    }
    return [...entry.answers];
  }

  recordHit(chapterId) {
    const key = String(chapterId);
    const entry = this.data.chapters[key];
    if (!entry) return;
    entry.hit_count = Number(entry.hit_count || 0) + 1;
    entry.last_hit_at = this.nowFn().toISOString();
    this._persist();
  }

  setAnswers(chapterId, quizList, answers) {
    if (!Array.isArray(quizList) || !isValidAnswersArray(answers)) return;
    const key = String(chapterId);
    const prevHitCount = Number(this.data.chapters[key]?.hit_count || 0);
    this.data.chapters[key] = {
      signature: computeQuizSignature(quizList),
      answers: [...answers],
      question_count: quizList.length,
      hit_count: prevHitCount,
      updated_at: this.nowFn().toISOString(),
    };
    this._persist();
  }

  invalidate(chapterId) {
    const key = String(chapterId);
    if (!Object.prototype.hasOwnProperty.call(this.data.chapters, key)) return;
    delete this.data.chapters[key];
    this._persist();
  }

  getStats() {
    const entries = Object.values(this.data.chapters || {});
    const totalHits = entries.reduce((sum, e) => sum + Number(e?.hit_count || 0), 0);
    return {
      cached_chapters: entries.length,
      total_hits: totalHits,
      cache_path: this.cachePath,
    };
  }
}

module.exports = {
  QuizAnswerCache,
  computeQuizSignature,
};
