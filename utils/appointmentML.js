/**
 * =====================================================================
 * APPOINTMENT ML ENGINE — Naive Bayes Classifier
 * =====================================================================
 *
 * Two ML features:
 *
 * 1. NO-SHOW / CANCELLATION RISK PREDICTION (Naive Bayes)
 *    - Trains on historical appointment data stored in Firestore
 *    - Predicts risk level: LOW / MODERATE / HIGH
 *    - Features: purpose, dayOfWeek, timeOfDay, studentCancelRate,
 *                waitDays, appointmentCount
 *
 * 2. SMART SLOT RECOMMENDATION (Rule-based scoring)
 *    - Scores available time slots based on appointment purpose
 *    - Used when guidance counselor assigns a slot to a student
 *
 * References:
 *  - Naive Bayes: P(class|features) ∝ P(class) × ∏ P(feature|class)
 *  - Laplace smoothing applied to avoid zero-probability issues
 * =====================================================================
 */

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 1 — NAIVE BAYES CLASSIFIER
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Classes:
 *   "show"   — appointment was completed (status: 'done' or 'approved')
 *   "noshow" — appointment was cancelled (status: 'cancelled')
 */
const CLASSES = ['show', 'noshow'];

/**
 * Feature extraction from an appointment record.
 * Returns a flat object of discrete feature values.
 */
function extractFeatures(appt, studentHistory = {}) {
  // ── Purpose category ──────────────────────────────────────────
  const purposeMap = {
    // HIGH sensitivity — personal/emotional topics, highest cancel risk
    'Personal Concern':     'sensitive',
    'Mental Health':        'sensitive',
    'Family Concern':       'sensitive',
    'Counseling':           'sensitive',
    'Counseling Session':   'sensitive',
    'Crisis Intervention':  'sensitive',

    // MODERATE — academic but needs preparation, moderate cancel risk
    'Academic Concern':     'academic',
    'Academic':             'academic',
    'Career Counseling':    'academic',
    'Scholarship Concern':  'academic',
    'Behavioral Concern':   'academic',

    // LOW — general consultation, lowest cancel risk
    'Consultation':         'general',
    'General Inquiry':      'general',
    'Other':                'general',
  };
  const purposeCategory = purposeMap[appt.purpose] ||
    (appt.purpose?.toLowerCase().includes('counsel') ? 'sensitive' :
     appt.purpose?.toLowerCase().includes('academ')  ? 'academic'  :
     appt.purpose?.toLowerCase().includes('doc')     ? 'document'  : 'general');

  // ── Day of week ───────────────────────────────────────────────
  // 0=Sun,1=Mon,...,6=Sat  →  bucket: 'early_week','mid_week','late_week'
  const dateStr = appt.assignedDate || appt.date || appt.createdAt;
  const dow = dateStr ? new Date(dateStr).getDay() : -1;
  const dayBucket =
    dow === 1 ? 'monday'    :
    dow === 5 ? 'friday'    :
    (dow === 2 || dow === 3 || dow === 4) ? 'midweek' : 'other';

  // ── Time of day ───────────────────────────────────────────────
  const timeStr = appt.assignedTime || appt.timeSlot || '';
  const hour = getHourFromSlot(timeStr);
  const timeBucket =
    hour >= 8  && hour < 10 ? 'early_morning' :
    hour >= 10 && hour < 12 ? 'late_morning'  :
    hour >= 13 && hour < 15 ? 'early_afternoon':
    hour >= 15              ? 'late_afternoon' : 'unknown';

  // ── Student cancel rate ───────────────────────────────────────
  // Bucketise ratio: low (<0.2), moderate (0.2–0.5), high (>0.5)
  const cancelRate = studentHistory.cancelRate ?? 0;
  const cancelBucket =
    cancelRate === 0        ? 'never'    :
    cancelRate < 0.2        ? 'low'      :
    cancelRate < 0.5        ? 'moderate' : 'high';

  // ── Days between booking and appointment ─────────────────────
  const bookMs  = appt.createdAt ? new Date(appt.createdAt).getTime()  : Date.now();
  const apptMs  = dateStr        ? new Date(dateStr).getTime()          : Date.now();
  const waitDays = Math.max(0, Math.round((apptMs - bookMs) / 86400000));
  const waitBucket =
    waitDays === 0 ? 'same_day'  :
    waitDays <= 2  ? 'very_soon' :
    waitDays <= 7  ? 'this_week' :
    waitDays <= 14 ? 'two_weeks' : 'long_wait';

  // ── Total past appointments ───────────────────────────────────
  const totalAppts = studentHistory.total ?? 0;
  const experienceBucket =
    totalAppts === 0 ? 'first_time' :
    totalAppts <= 2  ? 'new'        :
    totalAppts <= 5  ? 'regular'    : 'experienced';

  return {
    purposeCategory,
    dayBucket,
    timeBucket,
    cancelBucket,
    waitBucket,
    experienceBucket,
  };
}

/**
 * NaiveBayesClassifier — trains on historical data, predicts on new records.
 *
 * Stores:
 *   classCounts     : { show: N, noshow: N }
 *   featureCounts   : { show: { feat_val: count }, noshow: { feat_val: count } }
 *   featureVocab    : Set of all "featureName_value" strings seen during training
 *   totalTraining   : total records trained on
 */
class NaiveBayesClassifier {
  constructor() {
    this.classCounts   = { show: 0, noshow: 0 };
    this.featureCounts = { show: {}, noshow: {} };
    this.featureVocab  = new Set();
    this.totalTraining = 0;
    this.trained       = false;
  }

  /**
   * Train on a single labelled example.
   * @param {object} features  - output of extractFeatures()
   * @param {string} label     - 'show' or 'noshow'
   */
  _trainOne(features, label) {
    this.classCounts[label] = (this.classCounts[label] || 0) + 1;
    this.totalTraining++;

    for (const [key, val] of Object.entries(features)) {
      const fv = `${key}_${val}`;
      this.featureVocab.add(fv);
      if (!this.featureCounts[label]) this.featureCounts[label] = {};
      this.featureCounts[label][fv] = (this.featureCounts[label][fv] || 0) + 1;
    }
  }

  /**
   * Train on an array of historical appointments.
   * @param {Array} appointments - Firestore appointmentRequests docs
   * @param {object} studentHistoryMap - { userId: { cancelRate, total } }
   */
  train(appointments, studentHistoryMap = {}) {
    // Reset
    this.classCounts   = { show: 0, noshow: 0 };
    this.featureCounts = { show: {}, noshow: {} };
    this.featureVocab  = new Set();
    this.totalTraining = 0;

    for (const appt of appointments) {
      let label = null;
      if (appt.status === 'done' || appt.status === 'approved') label = 'show';
      else if (appt.status === 'cancelled') label = 'noshow';
      else continue; // skip pending — unknown outcome

      const history = studentHistoryMap[appt.userId] || {};
      const features = extractFeatures(appt, history);
      this._trainOne(features, label);
    }

    this.trained = this.totalTraining >= 5; // need at least 5 samples
    console.log(`🤖 ML Naive Bayes trained: ${this.totalTraining} samples, trained=${this.trained}`);
    console.log(`   show=${this.classCounts.show}, noshow=${this.classCounts.noshow}`);
    return this;
  }

  /**
   * Predict class probabilities for a new appointment.
   * Uses Laplace (add-1) smoothing.
   *
   * @param {object} features - output of extractFeatures()
   * @returns {{ prediction, confidence, probShow, probNoShow, riskLevel }}
   */
  predict(features) {
    if (!this.trained || this.totalTraining === 0) {
      // Not enough data — return neutral
      return {
        prediction:  'show',
        confidence:  'low',
        probShow:    0.5,
        probNoShow:  0.5,
        riskLevel:   'MODERATE',
        riskLabel:   '🟡 Insufficient Data',
        riskColor:   'yellow',
        dataNote:    'Need more appointment history to make accurate predictions.',
      };
    }

    const vocabSize = this.featureVocab.size;
    const logProbs  = {};

    for (const cls of CLASSES) {
      // Prior: log P(class)
      const prior = (this.classCounts[cls] + 1) / (this.totalTraining + CLASSES.length);
      let logP = Math.log(prior);

      // Likelihood: log P(feature_value | class) with Laplace smoothing
      for (const [key, val] of Object.entries(features)) {
        const fv    = `${key}_${val}`;
        const count = (this.featureCounts[cls]?.[fv] || 0);
        const total = this.classCounts[cls] || 0;
        // Laplace: (count + 1) / (classTotal + vocabSize)
        const likelihood = (count + 1) / (total + vocabSize + 1);
        logP += Math.log(likelihood);
      }

      logProbs[cls] = logP;
    }

    // Convert log-probs to actual probabilities (softmax-style)
    const maxLogP  = Math.max(...Object.values(logProbs));
    const expShow  = Math.exp(logProbs.show   - maxLogP);
    const expNoShow= Math.exp(logProbs.noshow - maxLogP);
    const total    = expShow + expNoShow;
    const probShow   = expShow   / total;
    const probNoShow = expNoShow / total;

    // Risk level thresholds
    let riskLevel, riskLabel, riskColor, confidence;
    if (probNoShow >= 0.65) {
      riskLevel = 'HIGH';     riskLabel = '🔴 High Cancel Risk'; riskColor = 'red';    confidence = 'high';
    } else if (probNoShow >= 0.40) {
      riskLevel = 'MODERATE'; riskLabel = '🟡 Moderate Risk';    riskColor = 'yellow'; confidence = 'medium';
    } else {
      riskLevel = 'LOW';      riskLabel = '🟢 Likely to Show';   riskColor = 'green';  confidence = 'high';
    }

    return {
      prediction:  probShow >= probNoShow ? 'show' : 'noshow',
      probShow:    Math.round(probShow    * 100) / 100,
      probNoShow:  Math.round(probNoShow  * 100) / 100,
      riskLevel,
      riskLabel,
      riskColor,
      confidence,
    };
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 2 — SMART SLOT RECOMMENDATION (purpose-based scoring)
// ─────────────────────────────────────────────────────────────────────────────

const PURPOSE_PREFERENCES = {
  // ── HIGH RISK category (sensitive) ─ afternoon, private, long
  // Cancel risk HIGH: emotional topics = student may back out last minute
  'Personal Concern':     { preferAfternoon: true,  needsPrivacy: true,  duration: 60 },
  'Mental Health':        { preferAfternoon: true,  needsPrivacy: true,  duration: 60 },
  'Family Concern':       { preferAfternoon: true,  needsPrivacy: true,  duration: 60 },
  'Counseling':           { preferAfternoon: true,  needsPrivacy: true,  duration: 60 },
  'Counseling Session':   { preferAfternoon: true,  needsPrivacy: true,  duration: 60 },
  'Crisis Intervention':  { preferAfternoon: true,  needsPrivacy: true,  duration: 60 },

  // ── MODERATE RISK category (academic) ─ morning, structured, medium
  // Cancel risk MODERATE: academic concerns may resolve before the appointment
  'Academic Concern':     { preferMorning: true,    needsPrivacy: false, duration: 30 },
  'Academic':             { preferMorning: true,    needsPrivacy: false, duration: 30 },
  'Career Counseling':    { preferMorning: true,    needsPrivacy: false, duration: 45 },
  'Scholarship Concern':  { preferMorning: true,    needsPrivacy: false, duration: 30 },
  'Behavioral Concern':   { preferAfternoon: true,  needsPrivacy: true,  duration: 45 },

  // ── LOW RISK category (general) ─ flexible, short
  // Cancel risk LOW: general inquiries, students almost always show up
  'Consultation':         { preferMorning: false,   needsPrivacy: false, duration: 20 },
  'General Inquiry':      { preferMorning: true,    needsPrivacy: false, duration: 20 },
  'Other':                { preferMorning: false,   needsPrivacy: false, duration: 20 },

  // Default fallback
  'default':              { preferMorning: false,   needsPrivacy: false, duration: 30 },
};

function getHourFromSlot(timeStr) {
  if (!timeStr) return 12;
  const match = timeStr.match(/(\d+):(\d+)\s*(AM|PM)?/i);
  if (!match) return 12;
  let hour = parseInt(match[1]);
  const period = match[3];
  if (period) {
    if (period.toUpperCase() === 'PM' && hour !== 12) hour += 12;
    if (period.toUpperCase() === 'AM' && hour === 12) hour = 0;
  }
  return hour;
}

function scoreSlot(slot, prefs, existingBookings) {
  let score = 100;
  const hour = getHourFromSlot(slot.time || slot.timeSlot || slot.startTime || '');
  if (prefs.preferMorning   && hour >= 8  && hour < 12) score += 30;
  if (prefs.preferAfternoon && hour >= 13 && hour < 17) score += 30;
  if (prefs.preferMorning   && hour >= 13)              score -= 10;
  if (prefs.preferAfternoon && hour < 12)               score -= 10;
  if (prefs.needsPrivacy    && hour >= 15)              score += 20;
  if (prefs.needsPrivacy    && hour <= 9)               score -= 10;

  const capacity = parseInt(slot.capacity || slot.maxSlots || 1);
  const booked   = existingBookings.filter(b =>
    b.assignedSlotId === slot.id ||
    (b.date === slot.date && b.timeSlot === (slot.time || slot.timeSlot))
  ).length;
  const remaining = capacity - booked;
  if (remaining <= 0)  return -1;
  if (remaining === 1) score -= 15;
  if (remaining >= 3)  score += 10;

  if (slot.date) {
    const day = new Date(slot.date).getDay();
    if (prefs.needsPrivacy && day === 1)                score -= 15;
    if ((day === 2 || day === 3 || day === 4) && prefs.needsPrivacy) score += 10;
  }
  return score;
}

function buildReason(purpose, prefs, slot) {
  const hour      = getHourFromSlot(slot.time || slot.timeSlot || '');
  const timeLabel = hour < 12 ? 'morning' : hour < 17 ? 'afternoon' : 'evening';
  if (prefs.needsPrivacy) return `${timeLabel} slot recommended for ${purpose} to ensure privacy and focused discussion`;
  return `${timeLabel} slot recommended based on ${purpose} appointment type`;
}

export function recommendSlot(purpose, student, availableSlots, existingBookings = []) {
  if (!availableSlots || availableSlots.length === 0) return null;
  const prefs = PURPOSE_PREFERENCES[purpose] ||
    Object.entries(PURPOSE_PREFERENCES).find(([key]) =>
      purpose?.toLowerCase().includes(key.toLowerCase())
    )?.[1] || PURPOSE_PREFERENCES['default'];

  const scored = availableSlots
    .filter(s => s.isAvailable !== false)
    .map(s => ({ slot: s, score: scoreSlot(s, prefs, existingBookings) }))
    .filter(s => s.score > 0)
    .sort((a, b) => b.score - a.score);

  if (scored.length === 0) return null;
  const best = scored[0];
  console.log(`🤖 Slot Recommendation for "${purpose}": ${best.slot.date} ${best.slot.time || best.slot.timeSlot} (score: ${best.score})`);
  return {
    recommended:  best.slot,
    alternatives: scored.slice(1, 3).map(s => s.slot),
    confidence:   best.score >= 120 ? 'high' : best.score >= 100 ? 'medium' : 'low',
    reason:       buildReason(purpose, prefs, best.slot),
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 3 — SMART WAITLIST FILL
// ─────────────────────────────────────────────────────────────────────────────

export function findBestWaitlistMatch(freedSlot, pendingAppointments) {
  if (!pendingAppointments || pendingAppointments.length === 0) return null;
  if (!freedSlot || !freedSlot.date || !freedSlot.timeSlot)    return null;

  const freeHour = getHourFromSlot(freedSlot.timeSlot);

  const scored = pendingAppointments.map(appt => {
    const prefs = PURPOSE_PREFERENCES[appt.purpose] ||
      Object.entries(PURPOSE_PREFERENCES).find(([key]) =>
        appt.purpose?.toLowerCase().includes(key.toLowerCase())
      )?.[1] || PURPOSE_PREFERENCES['default'];

    let score = 100;
    if (prefs.preferMorning   && freeHour >= 8  && freeHour < 12) score += 30;
    if (prefs.preferAfternoon && freeHour >= 13 && freeHour < 17) score += 30;
    if (prefs.preferMorning   && freeHour >= 13)                  score -= 10;
    if (prefs.preferAfternoon && freeHour < 12)                   score -= 10;
    if (prefs.needsPrivacy    && freeHour >= 15)                  score += 20;

    const waitDays = (Date.now() - new Date(appt.createdAt).getTime()) / 86400000;
    score += Math.min(waitDays * 5, 40);

    return { appt, score, prefs };
  });

  scored.sort((a, b) => b.score - a.score);
  const best = scored[0];
  console.log(`🔄 Waitlist fill: Best match for ${freedSlot.date} ${freedSlot.timeSlot} → "${best.appt.purpose}" (score: ${best.score})`);
  return {
    appointment: best.appt,
    confidence:  best.score >= 120 ? 'high' : best.score >= 100 ? 'medium' : 'low',
    reason:      buildReason(best.appt.purpose, best.prefs, { time: freedSlot.timeSlot }),
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 4 — PUBLIC ML PREDICTION API
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Build a per-student history map from all historical appointments.
 * { userId: { total, cancelled, done, cancelRate } }
 */
function buildStudentHistoryMap(allAppointments) {
  const map = {};
  for (const appt of allAppointments) {
    if (!appt.userId) continue;
    if (!map[appt.userId]) map[appt.userId] = { total: 0, cancelled: 0, done: 0 };
    if (appt.status === 'cancelled') { map[appt.userId].cancelled++; map[appt.userId].total++; }
    else if (appt.status === 'done' || appt.status === 'approved') { map[appt.userId].done++; map[appt.userId].total++; }
  }
  for (const uid of Object.keys(map)) {
    const h = map[uid];
    h.cancelRate = h.total > 0 ? h.cancelled / h.total : 0;
  }
  return map;
}

// Singleton classifier instance — trained once per server cycle
let _classifier      = null;
let _lastTrainedAt   = null;
const RETRAIN_EVERY_MS = 30 * 60 * 1000; // retrain every 30 minutes

/**
 * trainModel — call this with all historical appointment data.
 * Stores the trained classifier in memory.
 *
 * @param {Array} allHistoricalAppointments
 */
export function trainModel(allHistoricalAppointments) {
  const historyMap = buildStudentHistoryMap(allHistoricalAppointments);
  _classifier    = new NaiveBayesClassifier();
  _classifier.train(allHistoricalAppointments, historyMap);
  _lastTrainedAt = Date.now();
  return _classifier;
}

/**
 * predictNoShow — predict cancellation risk for a single appointment.
 *
 * @param {object} appointment      - The appointment to predict
 * @param {object} studentHistory   - { cancelRate, total } for this student
 * @returns {object}  { riskLevel, riskLabel, riskColor, probNoShow, probShow, confidence }
 */
export function predictNoShow(appointment, studentHistory = {}) {
  if (!_classifier || !_classifier.trained) {
    return {
      riskLevel:  'MODERATE',
      riskLabel:  '🟡 Insufficient Data',
      riskColor:  'yellow',
      probShow:    0.5,
      probNoShow:  0.5,
      confidence:  'low',
      dataNote:   'Train the model first by calling trainModel(historicalData).',
    };
  }
  const features = extractFeatures(appointment, studentHistory);
  return _classifier.predict(features);
}

/**
 * isModelStale — check if the model needs retraining.
 */
export function isModelStale() {
  if (!_lastTrainedAt) return true;
  return (Date.now() - _lastTrainedAt) > RETRAIN_EVERY_MS;
}

/**
 * getModelStats — return info about the trained model (for the ML dashboard widget).
 */
export function getModelStats() {
  if (!_classifier || !_classifier.trained) {
    return { trained: false, totalSamples: 0, showCount: 0, noshowCount: 0, lastTrainedAt: null };
  }
  return {
    trained:       true,
    totalSamples:  _classifier.totalTraining,
    showCount:     _classifier.classCounts.show,
    noshowCount:   _classifier.classCounts.noshow,
    lastTrainedAt: _lastTrainedAt ? new Date(_lastTrainedAt).toISOString() : null,
    accuracy:      _classifier.totalTraining > 0
      ? Math.round((_classifier.classCounts.show / _classifier.totalTraining) * 100) + '% base rate'
      : 'N/A',
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 5 — COMBINED RISK-AWARE SLOT RECOMMENDATION
// ─────────────────────────────────────────────────────────────────────────────

/**
 * recommendSlotWithRisk
 *
 * Combines the Naive Bayes risk prediction with slot recommendation.
 * - If student is HIGH RISK → recommend the EARLIEST available slot
 *   (less wait time = less chance to cancel; also flags for counselor follow-up)
 * - If MODERATE RISK → recommend best-purpose-matched slot as normal
 * - If LOW RISK → standard purpose-based recommendation
 *
 * @param {string} purpose
 * @param {object} student          - { id, firstName, ... }
 * @param {object} studentHistory   - { cancelRate, total }
 * @param {Array}  availableSlots
 * @param {Array}  existingBookings
 * @returns {{ slotResult, riskResult, strategy }}
 */
export function recommendSlotWithRisk(purpose, student, studentHistory, availableSlots, existingBookings = []) {
  // Step 1 — predict risk for this student + purpose combo
  const draftAppt = {
    purpose,
    userId:      student.id || student.userId,
    createdAt:   new Date().toISOString(),
    assignedDate: null,
    assignedTime: null,
  };
  const riskResult = predictNoShow(draftAppt, studentHistory);

  // Step 2 — choose recommendation strategy based on risk
  let strategy;
  let slotResult = null;

  const openSlots = (availableSlots || []).filter(s => s.isAvailable !== false);

  if (riskResult.riskLevel === 'HIGH') {
    // HIGH RISK → pick the soonest slot regardless of purpose preference
    // This minimises the gap between booking and appointment (reduces cancel odds)
    strategy = 'earliest_slot';
    const sorted = [...openSlots].sort((a, b) => {
      const da = new Date(a.date || '9999-12-31');
      const db = new Date(b.date || '9999-12-31');
      return da - db;
    });
    // Check capacity on each sorted slot
    for (const slot of sorted) {
      const capacity = parseInt(slot.maxSlots || slot.capacity || 1);
      const booked   = existingBookings.filter(b =>
        b.assignedSlotId === slot.id ||
        (b.date === slot.date && b.timeSlot === (slot.time || slot.timeSlot))
      ).length;
      if (booked < capacity) {
        slotResult = {
          recommended:  slot,
          alternatives: sorted.filter(s => s.id !== slot.id).slice(0, 2),
          confidence:   'high',
          reason:       `Earliest available slot selected — your history suggests scheduling sooner reduces cancellation risk.`,
        };
        break;
      }
    }
    // Fallback to purpose-based if no early slot found
    if (!slotResult) slotResult = recommendSlot(purpose, student, openSlots, existingBookings);

  } else if (riskResult.riskLevel === 'MODERATE') {
    // MODERATE RISK → purpose-based but prefer sooner slots (within 7 days)
    strategy = 'soon_purpose_match';
    const soonSlots = openSlots.filter(s => {
      if (!s.date) return true;
      const days = (new Date(s.date) - Date.now()) / 86400000;
      return days <= 7;
    });
    slotResult = recommendSlot(purpose, student, soonSlots.length > 0 ? soonSlots : openSlots, existingBookings);
    if (slotResult) slotResult.reason = `Slot selected within 7 days based on your appointment type and schedule fit.`;

  } else {
    // LOW RISK → standard purpose-based recommendation
    strategy = 'purpose_match';
    slotResult = recommendSlot(purpose, student, openSlots, existingBookings);
  }

  return { slotResult, riskResult, strategy };
}

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 6 — ML PRIORITY QUEUE SCORING
// ─────────────────────────────────────────────────────────────────────────────

/**
 * PURPOSE URGENCY WEIGHTS
 * Higher = more urgent = gets scheduled first
 * Based on psychological/academic impact of the concern
 */
const PURPOSE_URGENCY = {
  // CRITICAL — immediate intervention needed
  'Crisis Intervention':  40,
  'Mental Health':        35,

  // HIGH — sensitive personal concerns
  'Personal Concern':     30,
  'Family Concern':       28,
  'Counseling Session':   25,

  // MODERATE — academic/career impact
  'Behavioral Concern':   20,
  'Academic Concern':     18,
  'Career Counseling':    15,
  'Scholarship Concern':  12,

  // LOW — general inquiries
  'Consultation':         8,
  'General Inquiry':      5,
};

/**
 * computePriorityScore
 *
 * Computes a priority score for a pending appointment.
 * Higher score = should be scheduled first.
 *
 * Score breakdown:
 *   Risk Level Weight    (HIGH=50, MODERATE=30, LOW=10)
 *   Purpose Urgency      (Crisis=40 ... General=5)
 *   Wait Time Bonus      (+1 per day waiting, capped at 20)
 *   First-timer Bonus    (+10 if no appointment history)
 *
 * @param {object} appointment   - The appointment record
 * @param {object} studentHistory - { cancelRate, total }
 * @returns {object} { score, breakdown, priorityLabel, priorityColor }
 */
export function computePriorityScore(appointment, studentHistory = {}) {
  let score = 0;
  const breakdown = {};

  // ── 1. Risk Level Weight ─────────────────────────────────────
  // High risk students need earlier slots → higher priority
  const riskWeights = { HIGH: 50, MODERATE: 30, LOW: 10 };
  const riskWeight  = riskWeights[appointment.mlRiskLevel] || 30;
  score            += riskWeight;
  breakdown.riskWeight = riskWeight;

  // ── 2. Purpose Urgency ───────────────────────────────────────
  const purpose = appointment.purpose || '';
  let urgency   = PURPOSE_URGENCY[purpose] || 0;

  // Partial match if exact not found
  if (!urgency) {
    for (const [key, val] of Object.entries(PURPOSE_URGENCY)) {
      if (purpose.toLowerCase().includes(key.toLowerCase()) ||
          key.toLowerCase().includes(purpose.toLowerCase())) {
        urgency = val;
        break;
      }
    }
  }
  score            += urgency;
  breakdown.urgency = urgency;

  // ── 3. Wait Time Bonus ───────────────────────────────────────
  // Longer wait = higher priority (fairness)
  const waitDays  = appointment.createdAt
    ? Math.floor((Date.now() - new Date(appointment.createdAt).getTime()) / 86400000)
    : 0;
  const waitBonus = Math.min(waitDays, 20);
  score           += waitBonus;
  breakdown.waitBonus = waitBonus;
  breakdown.waitDays  = waitDays;

  // ── 4. First-timer Bonus ─────────────────────────────────────
  // Students with no appointment history get a small boost
  const firstTimer = (studentHistory.total || 0) === 0;
  if (firstTimer) {
    score           += 10;
    breakdown.firstTimer = 10;
  }

  // ── Priority Label ───────────────────────────────────────────
  let priorityLabel, priorityColor, priorityRank;
  if (score >= 80) {
    priorityLabel = '🔴 Priority 1 — Urgent';    priorityColor = 'red';    priorityRank = 1;
  } else if (score >= 55) {
    priorityLabel = '🟠 Priority 2 — High';       priorityColor = 'orange'; priorityRank = 2;
  } else if (score >= 35) {
    priorityLabel = '🟡 Priority 3 — Moderate';   priorityColor = 'yellow'; priorityRank = 3;
  } else {
    priorityLabel = '🟢 Priority 4 — Standard';   priorityColor = 'green';  priorityRank = 4;
  }

  return { score, breakdown, priorityLabel, priorityColor, priorityRank };
}

/**
 * sortByPriority
 *
 * Sorts an array of appointments by priority score (highest first).
 * Attaches priorityScore, priorityLabel, priorityColor, priorityRank to each.
 *
 * @param {Array}  appointments
 * @param {object} studentHistoryMap - { userId: { cancelRate, total } }
 * @returns {Array} sorted appointments with priority fields attached
 */
export function sortByPriority(appointments, studentHistoryMap = {}) {
  const withScores = appointments.map((appt, idx) => {
    const history  = studentHistoryMap[appt.userId] || {};
    const priority = computePriorityScore(appt, history);
    return {
      ...appt,
      priorityScore: priority.score,
      priorityLabel: priority.priorityLabel,
      priorityColor: priority.priorityColor,
      priorityRank:  priority.priorityRank,
      priorityBreakdown: priority.breakdown,
      // Queue position shown to guidance counselor (1 = serve first)
      queuePosition: idx + 1,
    };
  });

  // Sort by score descending, then by createdAt ascending (older first on tie)
  withScores.sort((a, b) => {
    if (b.priorityScore !== a.priorityScore) return b.priorityScore - a.priorityScore;
    return new Date(a.createdAt) - new Date(b.createdAt);
  });

  // Re-assign queue positions after sort
  withScores.forEach((appt, idx) => { appt.queuePosition = idx + 1; });

  return withScores;
}
