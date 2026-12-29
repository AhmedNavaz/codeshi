// Auto (#12, #128): Smart, Saver and Ultra routing modes, spending allowance where it resets soonest.
// On Send, Saver uses local rules with light and standard models at low effort; Smart and Ultra run a short agent
// assessment (after local triage settles bare go-aheads) and choose by task need, model/effort support and window
// spendability. Manual choices skip all of it.
//
// Loaded as a plain script in the page and as a module in tests: the page reads window.relayRouting, tests globalThis.
(root => {
  'use strict';
  const MODES = ['saver', 'smart', 'ultra'];
  // Which version of these rules chose an agent. Smart results (#139) only compare tasks routed by the same version, so
  // raise it whenever route(), classify() or the mode plans change what gets chosen.
  // 2: new work and handoffs share each mode's handoff line (#12).
  // 3: retries, reviewers, reset resumption and plan steps use that line too, and plan steps are chosen when they start.
  // 4: only models on the rated list are chosen, so Fable and Astra stay manual and unknown models aren't guessed.
  // 5: a message with images goes only to a model and connection known to take images.
  // 6: Ultra sends deep work to Fable and Astra; Gemini's plain ids are rated (Argon deep, Hydrogen standard); deep work
  //    goes to a model below deep only when no deep model has usable allowance.
  // 7: weekly windows resetting within burndown hours get steeper spendability and fit under handoff so expiring
  //    allowance is used before fresh weeks on other agents, and Ultra uses Fable/Astra while their weekly limit is expiring.
  // 8: room is left for other tasks running on the same agent, models with three or more tested runs are ranked by how
  //    often they pass within a tier, and agents that can't run a needed skill or fit a reported context are skipped.
  //    Gemini 4 Carbon (Ultra deep only) and Neon are rated deep, and the 3.6 and Flash-Lite models light, from Google's model page.
  // 9: Smart adapts model tier and effort to pooled weekly allowance across connected subscriptions and recent work pace (#214).
  // 10: what weekly surplus steps up is limited per account by one run's measured or estimated cost of its 5-hour limit,
  //     by plan, model and effort level, and by the room left in that limit (#214).
  // 11: Ultra runs each account at the strongest model and effort its plan can sustain: one run may take about a quarter
  //     of the 5-hour limit and half of what's left, measured or estimated as in 10, unless that limit resets soon.
  const POLICY_VERSION = 12;
  const LEGACY_MODES = Object.freeze({ saving: 'saver', balanced: 'smart', quality: 'ultra' });
  const normalizeMode = mode => MODES.includes(mode) ? mode : LEGACY_MODES[mode] || null;
  const modeNames = { saver: 'Saver', smart: 'Smart', ultra: 'Ultra', saving: 'Saver', balanced: 'Smart', quality: 'Ultra' };
  const handoffThresholds = Object.freeze({ saver: 80, smart: 90, ultra: 95, saving: 80, balanced: 90, quality: 95 });
  const agentNames = { codex: 'Codex', claude: 'Claude', gemini: 'Gemini' };
  const EFFORTS = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra'];
  const TIERS = ['light', 'standard', 'deep'];

  // Shared by the page, task budgets, handoff and retries. Each applicable window constrains the selected model;
  // short-window room never cancels a weekly/model limit. Missing observation times are not evidence of fresh room.
  const windowApplies = (row, model) => {
    const name = String(model || '').toLowerCase();
    return Array.isArray(row.scopes) ? row.scopes.some(scope => typeof scope === 'string' && name.includes(scope.toLowerCase())) : !row.scope || name.includes(String(row.scope).toLowerCase());
  };

  function windowPeriodHours(row) {
    const label = `${row?.label || ''} ${row?.id || ''}`;
    if (/week|7[- ]?d/i.test(label)) return 168;
    if (/day|24[- ]?h|daily/i.test(label)) return 24;
    return 5;
  }

  // What one run usually spends of a window before any run was measured: a few points of a week, more of five hours.
  function defaultSpend(row, tier = null) {
    const periodHours = windowPeriodHours(row);
    return periodHours >= 168 ? (tier === 'deep' ? 3 : 2) : periodHours >= 24 ? 4 : (tier === 'deep' ? 8 : 5);
  }

  function adaptiveThreshold(row, baseThreshold = 90, { now = Date.now(), workload = null, tier = null } = {}) {
    if (baseThreshold <= 0) return 0;
    const periodHours = windowPeriodHours(row);
    const resetMs = row?.resetsAt ? Date.parse(row.resetsAt) : NaN;
    const hasReset = Number.isFinite(resetMs) && resetMs > now;
    const hoursLeft = hasReset ? Math.max(0.1, (resetMs - now) / 3600000) : null;
    const expectedSpend = typeof workload === 'number' && Number.isFinite(workload) && workload > 0 ? workload : defaultSpend(row, tier);

    if (hasReset && hoursLeft !== null) {
      if (periodHours >= 168) {
        if (hoursLeft <= 2 || hoursLeft / periodHours <= 0.05) {
          return Math.max(baseThreshold, Math.min(98, 100 - Math.max(2, expectedSpend)));
        }
        const timeFraction = Math.min(1, hoursLeft / periodHours);
        const buffer = Math.max(2.5, expectedSpend * (1 + timeFraction * 0.75));
        return Math.max(baseThreshold, Math.min(97, Math.round(100 - buffer)));
      }
      if (hoursLeft <= 0.5) {
        return Math.max(baseThreshold, Math.min(98, 100 - Math.max(2, expectedSpend)));
      }
    }
    return baseThreshold;
  }

  // How soon a window must reset for its leftover allowance to be spent rather than kept (#153). Mid-window, the safety
  // margin protects the days still to come; this close to a reset, what is left would only expire unused.
  const BURNDOWN_HOURS = { weekly: 6, daily: 2, short: 0.5 };
  function burndownHours(row) {
    const period = windowPeriodHours(row);
    return period >= 168 ? BURNDOWN_HOURS.weekly : period >= 24 ? BURNDOWN_HOURS.daily : BURNDOWN_HOURS.short;
  }

  function assessQuota(usage, model = null, { now = Date.now(), threshold = 90, staleMs = 15 * 60 * 1000, adaptive = true, workload = null, tier = null } = {}) {
    model ||= usage?.defaultModel || null;
    const all = (usage?.available && Array.isArray(usage.windows) ? usage.windows : []).filter(row => row && !row.disabled);
    const unresolvedModel = !model && all.some(row => row.scope || row.scopes?.length);
    const rows = all.filter(row => windowApplies(row, model));
    const rawTime = usage?.checkedAt ?? usage?.observedAt ?? usage?.fetchedAt;
    const time = typeof rawTime === 'number' ? rawTime : Date.parse(rawTime), age = now - time;
    const observedAt = Number.isFinite(time) ? new Date(time).toISOString() : null;
    const old = Number.isFinite(time) && (age > staleMs || age < -60000);
    const windows = rows.map(row => {
      const usedPercent = Number.isFinite(row.usedPercent) && row.usedPercent >= 0 ? row.usedPercent : null;
      const resetPassed = row.resetsAt && Date.parse(row.resetsAt) <= now;
      // workload may be a function of the window, so a weekly window is judged by what a run spends of a week.
      const effectiveThreshold = adaptive ? adaptiveThreshold(row, threshold, { now, workload: typeof workload === 'function' ? workload(row) : workload, tier }) : threshold;
      return { id: row.id || null, label: row.label || row.id || 'Plan limit', usedPercent, resetsAt: row.resetsAt || null,
        ...(row.scope ? { scope: row.scope } : {}), ...(Array.isArray(row.scopes) ? { scopes: row.scopes } : {}),
        state: old || resetPassed ? 'stale' : usedPercent === null ? 'unknown' : usedPercent >= 100 ? 'exhausted' : usedPercent >= effectiveThreshold ? 'near' : 'ok' };
    });
    const state = windows.some(row => row.state === 'exhausted') ? 'exhausted' : old || windows.some(row => row.state === 'stale') ? 'stale'
      : unresolvedModel || !observedAt || !windows.length || windows.some(row => row.state === 'unknown') ? 'unknown' : windows.some(row => row.state === 'near') ? 'near' : 'ok';
    // Near its limit only in windows about to reset, with room in every other one: Auto may spend what is left (#153).
    const resetsIn = row => { const ms = row.resetsAt ? Date.parse(row.resetsAt) : NaN; return Number.isFinite(ms) && ms > now ? (ms - now) / 3600000 : null; };
    const nearRows = windows.filter(row => row.state === 'near');
    const expiring = state === 'near' && nearRows.every(row => resetsIn(row) !== null && resetsIn(row) <= burndownHours(row)) ? nearRows.reduce((last, row) => !last || Date.parse(row.resetsAt) > Date.parse(last.resetsAt) ? row : last, null) : null;
    return { state, windows, observedAt, usedPercent: ['ok', 'near', 'exhausted'].includes(state) ? Math.max(...windows.map(row => row.usedPercent ?? 0)) : null,
      ...(expiring ? { burndown: { label: expiring.label, resetsAt: expiring.resetsAt, remaining: Math.max(0, 100 - expiring.usedPercent) } } : {}),
      ...(['unknown', 'stale'].includes(state) ? { reason: state === 'stale' ? (usage?.timedOut ? 'Usage check timed out.' : (usage?.reason && usage.reason !== 'Usage needs a fresh reading.') ? usage.reason : 'Usage needs a fresh reading.') : usage?.reason || 'Fresh plan usage is not reported for this model.' } : {}) };
  }
  const quotaText = quota => !quota || ['unknown', 'stale'].includes(quota.state) ? `Plan usage ${quota?.state || 'unknown'}${quota?.reason ? ': ' + quota.reason : ''}`
    : quota.windows.map(row => `${row.label}: ${Math.round(row.usedPercent)}% used`).join('; ');

  // Values remaining allowance in a window by how long it has to last (#128). Allowance resetting within the hour is
  // nearly free to spend; weekly allowance with days to go is preserved. The tightest (binding) window on an agent
  // decides, so an early 5-hour reset never outweighs a tighter weekly window on the same agent.
  function windowSpendability(row, now = Date.now()) {
    const usedPercent = Number.isFinite(row?.usedPercent) ? row.usedPercent : 100;
    const remaining = Math.max(0, 100 - usedPercent);
    const resetMs = row?.resetsAt ? Date.parse(row.resetsAt) : NaN;
    const hasReset = Number.isFinite(resetMs) && resetMs > now;
    const hoursLeft = hasReset ? Math.max(0.1, (resetMs - now) / 3600000) : null;
    const periodHours = windowPeriodHours(row);
    const fraction = hasReset ? Math.min(1, Math.max(0.05, hoursLeft / periodHours)) : 1;
    const daysLeft = hasReset ? hoursLeft / 24 : 0;
    const burndown = hasReset && hoursLeft !== null && hoursLeft <= burndownHours(row);
    // A weekly or daily window inside its burndown hours is about to expire, so its leftover allowance is valued
    // much more freely than allowance that still has days to last.
    const denom = hasReset ? (burndown && periodHours >= 24 ? 0.1 + 0.15 * (hoursLeft / burndownHours(row)) : 0.25 + 0.75 * fraction + 0.25 * daysLeft) : 1;
    const spendability = remaining > 0 ? remaining / denom : 0;
    return { ...row, usedPercent, remaining, hoursLeft, periodHours, spendability, ...(burndown ? { burndown: true } : {}) };
  }
  function bindingWindow(quota, now = Date.now()) {
    if (!quota?.windows?.length) return null;
    return quota.windows.map(row => windowSpendability(row, now)).reduce((tightest, row) => {
      if (!tightest) return row;
      if (Math.abs(row.spendability - tightest.spendability) > 1e-6) return row.spendability < tightest.spendability ? row : tightest;
      return row.usedPercent > tightest.usedPercent ? row : tightest;
    }, null);
  }
  function resetDayName(resetsAt, now = Date.now()) {
    const ms = resetsAt ? Date.parse(resetsAt) : NaN;
    if (!Number.isFinite(ms) || ms <= now) return null;
    const hours = (ms - now) / 3600000;
    if (hours < 1) return `in ${Math.max(1, Math.round(hours * 60))}m`;
    if (hours < 6) return `in ${Math.round(hours)}h`;
    return new Date(ms).toLocaleDateString('en-US', { weekday: 'long', timeZone: 'UTC' });
  }

  // Says why an agent near its limit is still used (#153), for the run's reason and its activity row.
  function remainderText(provider, quota, { asked = false, now = Date.now() } = {}) {
    const name = agentNames[provider] || provider;
    const tightest = (quota?.windows || []).filter(row => row.state === 'near').reduce((top, row) => !top || row.usedPercent > top.usedPercent ? row : top, null);
    const row = !asked && quota?.burndown || tightest;
    if (!row) return `Spending ${name}'s remaining allowance${asked ? ' as you asked' : ''}`;
    const left = Math.max(0, Math.round(100 - (row.usedPercent ?? 100 - (row.remaining ?? 0)))), when = resetDayName(row.resetsAt, now);
    return asked
      ? `Spending ${name}'s remaining allowance as you asked (${row.label}: ${left}% left${when ? `, resets ${when}` : ''})`
      : `Spending ${name}'s remaining ${row.label} allowance (${left}% left) before it resets${when ? ` ${when}` : ''}`;
  }

  // Work that needs the strongest reasoning, named so the reason can say what was recognised.
  const deepSignals = [
    [/\barchitect(ure|ural)?\b|\bsystem design\b|\bdesign (a|the|an) (new )?(system|service|api|schema)\b/, 'architecture'],
    [/\brefactor(ing)?\b|\brestructur(e|ing)?\b|\brewrite\b/, 'refactoring'],
    [/\bmigrat(e|ion|ing)\b|\bupgrade\b.*\b(framework|version|major)\b/, 'a migration'],
    [/\brace condition|\bdeadlock|\bconcurren(cy|t)\b|\bthread[- ]safe/, 'concurrency'],
    [/\bmemory leak|\bperformance\b|\boptimi[sz](e|ation)\b|\bslow(ness)?\b|\blatency\b/, 'performance'],
    [/\bsecurity\b|\bvulnerab|\bxss\b|\binjection\b|\bauth(entication|orization)?\b|\bencrypt/, 'security'],
    [/\broot cause\b|\binvestigate\b|\bflaky\b|\bintermittent\b|\bheisenbug\b|\bdebug(ging)?\b/, 'debugging'],
    [/\bfrom scratch\b|\bend[- ]to[- ]end\b|\bacross (the )?(whole |entire )?(code ?base|project|repo)\b|\bevery (file|module|component)\b/, 'a broad change'],
  ];
  // Small, well-defined work a light model handles well.
  const lightSignals = /\b(rename|typo|spelling|reword|format(ting)?|lint|indent(ation)?|comment|docstring|readme|changelog|bump|version number|log message|copy ?edit|one[- ]line|small|quick|tiny|minor|simple)\b/;
  const questionStart = /^(what|where|which|who|when|how (do|does|can|to)|is|are|does|do|can|could|explain|show me|list)\b/;

  // How demanding a message looks: light, standard or deep, with a short reason.
  function classify(text, { attachments = 0, context = null } = {}) {
    const value = String(text || '').trim(), lower = value.toLowerCase();
    if (context && value.length <= 400 && /^(?:yes\b|ok(?:ay)?\b|go ahead\b|do (?:it|that|this)\b|continue\b|carry on\b|(?:now )?(?:implement|fix|finish) (?:it|that|this|the above)\b|(?:also|and|then)\b)/i.test(value) && !lightSignals.test(lower)) {
      const previous = classify(String(context).slice(-4000), { attachments });
      return { ...previous, reason: `continuing ${previous.reason}` };
    }
    const steps = (value.match(/^\s*(\d+[.)]|[-*•])\s+\S/gm) || []).length;
    const paths = new Set(lower.match(/[\w.-]+\/[\w./-]+|\b[\w-]+\.(js|mjs|ts|tsx|jsx|py|rb|go|rs|java|kt|swift|css|html|json|md|yml|yaml|sql)\b/g) || []).size;
    for (const [pattern, name] of deepSignals) if (pattern.test(lower)) return { tier: 'deep', reason: `a complex task (${name})` };
    if (value.length > 1500 || steps >= 5 || paths >= 5) return { tier: 'deep', reason: 'a large, multi-part task' };
    if (value.length <= 300 && steps < 2 && paths <= 2 && !attachments) {
      if (lightSignals.test(lower)) return { tier: 'light', reason: 'a small, well-defined change' };
      if (questionStart.test(lower) && !/\b(why|bug|error|fail|broken|crash)\b/.test(lower)) return { tier: 'light', reason: 'a quick question' };
    }
    return { tier: 'standard', reason: 'a focused change' };
  }

  // A message that rejects the last result or shows the person's frustration with it ("that's wrong", "still broken",
  // "are you dumb"). It is never light work however short it is: the last attempt missed, so the next one gets care.
  const rejection = /\b(?:are you (?:dumb|stupid|serious|kidding|even)|you(?:'re| are) (?:dumb|stupid|wrong|useless)|wtf|what the (?:hell|heck|fuck)|(?:that'?s|this is|it'?s|is that) (?:not|wrong|incorrect|bad|broken)|(?:still|again) (?:not|wrong|broken|fail|doesn'?t|isn'?t|the same|clipped|happening)|(?:doesn'?t|does not|didn'?t|did not|isn'?t|is not|not) (?:work|working|fixed|right|correct|what i)|not what i (?:asked|wanted|meant|said)|i (?:don'?t|do not) like|i (?:said|told you|asked)\b|you (?:missed|broke|ignored|forgot|misunderstood)|try again|redo (?:it|this|that))/i;
  function dissatisfied(text) { return rejection.test(String(text || '')); }
  // Raises a rating for such a message to at least a standard task at high effort; any other rating is returned as is.
  function dissatisfiedFloor(assessment, text) {
    if (!assessment || !dissatisfied(text)) return assessment;
    const tier = assessment.tier === 'deep' ? 'deep' : 'standard';
    if (tier === assessment.tier && assessment.effort === 'high') return assessment;
    return { ...assessment, tier, effort: 'high', reason: 'Your last result missed, so this gets more care', floor: true };
  }

  // What Send can settle without asking an agent. Judging a request takes a model: keyword rules agreed with an agent on
  // barely half of real prompts. So this covers only what needs no judging, a bare go-ahead that carries on work already
  // rated, and anything else returns null. A go-ahead after light work is assessed too: what it approves may be bigger.
  const agreement = 'yes|yep|yeah|yup|sure';
  const filler = `${agreement}|ok|okay|please|now|then`;
  const proceed = 'go|go ahead|go on|go for it|do it|do that|do this|do so|do them|do both|continue|carry on|keep going|proceed|start|start it|implement it|implement that|implement this|fix it|fix that|fix this|fix them|fix both|finish it|finish that|apply it|apply that';
  const goAhead = new RegExp(`^(?:(?:(?:${filler})[\\s,.!;-]+)*(?:${proceed})(?:[\\s,.!;-]+(?:${filler}))*|(?:${agreement})(?:[\\s,.!;-]+(?:please|now))?)[\\s,.!]*$`);
  function triage(text, { attachments = 0, previous = null } = {}) {
    if (attachments || !previous || !['standard', 'deep'].includes(previous.tier) || !goAhead.test(String(text || '').trim().toLowerCase())) return null;
    return { tier: previous.tier, effort: ['low', 'medium', 'high'].includes(previous.effort) ? previous.effort : previous.tier === 'deep' ? 'high' : 'medium', reason: 'Continuing the same task', source: 'local' };
  }

  // The models routing may choose on its own (#12), by exact catalog id. A tier guessed from a name put Fable, Claude's
  // most capable model, in the middle of the ladder, so Saver and Smart sent everyday work to it. A model not listed
  // here is "not rated": routing never picks it, and you can still choose it yourself. Unknown models do not inherit a
  // rating from a similar name. Each rating comes from the vendor's own catalog description on the date below, not
  // from measured quality; review the list when an agent's catalog changes. ultra: chosen on its own only for deep work
  // in Ultra, with the agent's other deep model used when its allowance is tight (Astra and Fable, Nov 16, 2026).
  // manual: rated, but only ever chosen by you. prefer: Codeshi's order within a tier, higher first, ahead of the model
  // the agent marks as its default; measured outcomes can still put another one first. Codex 0.165.0 made GPT-6.1
  // Terra its default ("efficient model that excels at visual understanding and computer use"), so routing followed it
  // off Sol; you chose Sol first in every mode (Dec 27, 2026). Codex 0.180.0 lists GPT-6.3 Astra ("our most capable and
  // intuitive model", its default), GPT-6.2 Astra (now "previous generation") and GPT-6.2 Sol ("fast, go-to model for
  // coding and everyday work"); you chose the newest Astra and Sol first, the older ones after them (Dec 27, 2026).
  // Raise POLICY_VERSION when a change here changes what gets chosen.
  const MODEL_LIST_DATE = '2026-12-27';
  const rate = (tier, ids, extra = {}) => ids.map(id => [id, { tier, ...extra }]);
  // A Gemini model's plain id and the older listing's ids with the thinking level on the end.
  const gemini = ids => ids.flatMap(id => [id, `${id}-low`, `${id}-medium`, `${id}-high`, `${id}-xhigh`]);
  const MODEL_LIST = new Map([
    // Codex
    ...rate('light', ['gpt-6-luna', 'gpt-5.6-luna']),
    ...rate('standard', ['gpt-6.2-sol'], { prefer: 3 }),
    ...rate('standard', ['gpt-6.1-sol'], { prefer: 2 }),
    ...rate('standard', ['gpt-6-sol', 'gpt-5.6-sol'], { prefer: 1 }),
    ...rate('standard', ['gpt-6.1-terra', 'gpt-5.6-terra']),
    ...rate('deep', ['gpt-6.3-astra'], { ultra: true, prefer: 3 }),
    ...rate('deep', ['gpt-6.2-astra'], { ultra: true, prefer: 2 }),
    ...rate('deep', ['gpt-6-astra'], { ultra: true, prefer: 1 }),
    // Claude. Its catalog doesn't say what input a model takes; images: every model here takes images, per Anthropic's
    // model documentation. Within a tier the first listed wins, and Claude Code lists its newest first: in 2.1.358
    // (Dec 27, 2026) the short names are Opus 5.6, Sonnet 5.6 and Fable 5.2, ahead of the pinned earlier versions. A
    // short name isn't always the newest (on Nov 12, fable was 5.1 and claude-fable-5-2 was listed first), so it isn't
    // preferred by name.
    ...rate('light', ['haiku', 'claude-haiku-4-5-20251001'], { images: true }),
    ...rate('standard', ['sonnet', 'claude-sonnet-5-5', 'claude-sonnet-5', 'claude-sonnet-4-6'], { images: true }),
    ...rate('deep', ['opus', 'claude-opus-5-5', 'claude-opus-5', 'claude-opus-4-8', 'claude-opus-4-7', 'claude-opus-4-6'], { images: true }),
    ...rate('deep', ['fable', 'claude-fable-5', 'claude-fable-5-1', 'claude-fable-5-2'], { ultra: true, images: true }),
    // Gemini, through Antigravity: its catalog has no descriptions, so these ratings follow Google's model page
    // (ai.google.dev/gemini-api/docs/models, read Nov 24, 2026). Carbon is "our strongest reasoning model", so like
    // Fable and Astra it is chosen on its own only for deep work in Ultra. Neon is "frontier-level" and Argon is the
    // efficient frontier model, both deep (Argon was rated deep by you, Nov 16). Hydrogen is "everyday coding and
    // agentic workflows" (standard). The Flash models, including the older 3.6 Flash and the Flash-Lite ones, are light,
    // as you rated 3.8 Flash. Models that aren't for coding (live, speech, image, video, embedding) and older retiring
    // ones stay unrated, so routing never picks them. Antigravity reports plain ids with the thinking level as the
    // effort; the older agy listing put the level in the id, and every level shares one rating. All take text, image,
    // audio, video and PDF; the connection must report image input as well (imageConnection). Each takes 1M tokens.
    ...rate('light', gemini(['gemini-3.8-flash', 'gemini-3.6-flash', 'gemini-3.5-flash-lite', 'gemini-3.1-flash-lite']), { images: true, contextWindow: 1000000 }),
    ...rate('standard', gemini(['gemini-4-hydrogen']), { images: true, contextWindow: 1000000 }),
    ...rate('deep', gemini(['gemini-4-argon', 'gemini-4-neon']), { images: true, contextWindow: 1000000 }),
    ...rate('deep', gemini(['gemini-4-carbon']), { ultra: true, images: true, contextWindow: 1000000 }),
    // Codex's catalog lists each model's input types (inputModalities), so its entries carry no images rating.
  ]);
  const modelId = row => row?.id || row?.model || row?.value || '';
  // A model's rating from the list, or null when it isn't rated.
  const modelRating = row => MODEL_LIST.get(String(modelId(row)).toLowerCase()) || null;
  // A rated model's tier, or null. Nothing is worked out from the name.
  const modelTier = row => modelRating(row)?.tier || null;
  // Whether a model takes images: what its agent's catalog reports, else the list, else null for not known.
  const takesImages = row => Array.isArray(row?.inputModalities) ? row.inputModalities.includes('image') : typeof modelRating(row)?.images === 'boolean' ? modelRating(row).images : null;
  // A model's known context window in tokens, when reported by its catalog or rated entry; null when not reported.
  const contextWindowOf = row => {
    const raw = row?.contextWindow ?? row?.maxInputTokens ?? row?.context_length ?? modelRating(row)?.contextWindow;
    return typeof raw === 'number' && Number.isFinite(raw) && raw > 0 ? raw : null;
  };

  // Summarizes completed and checked runs by model id (#12), so repeated verified passes or failures can inform
  // choice among models at the same tier when enough evidence (at least 3 checked runs) has been recorded.
  function measuredOutcomes(runs = []) {
    const byModel = {};
    for (const run of Array.isArray(runs) ? runs : []) {
      if (!run || run.review || run.orchestrate || run.relation === 'assessment' || run.status !== 'complete') continue;
      const id = String(run.effectiveModel || run.model || '').toLowerCase();
      if (!id) continue;
      const entry = byModel[id] ||= { completed: 0, checked: 0, passed: 0, failed: 0, retries: 0, passRate: null };
      entry.completed++;
      if (run.retryOf) entry.retries++;
      const checkStatus = run.check?.status || run.stepCheck?.outcome || run.stepCheck?.status;
      if (checkStatus === 'passed') { entry.checked++; entry.passed++; }
      else if (checkStatus === 'failed' || checkStatus === 'timed-out') { entry.checked++; entry.failed++; }
      entry.passRate = entry.checked >= 3 ? Math.round((entry.passed / entry.checked) * 1000) / 1000 : null;
    }
    return byModel;
  }

  // What a task needs from a model, beyond its size (#12). images: how many images the request itself carries, which
  // the chosen model and its connection must both be known to take; one that can't, or isn't known to, is left out.
  // contextTokens: estimated tokens the model's context window must fit when known.
  // tools/skills: required tool or skill capabilities the model/agent must support.
  // files: attachment records ({ kind }) or a count, which says nothing about images.
  function taskNeeds(files, { contextTokens = 0, tools = null, skills = null } = {}) {
    const images = Array.isArray(files) ? files.filter(file => file?.kind === 'image').length : 0;
    const tokens = typeof contextTokens === 'number' && Number.isFinite(contextTokens) && contextTokens > 0 ? Math.ceil(contextTokens) : 0;
    const toolList = Array.isArray(tools) ? tools.filter(item => typeof item === 'string' && item) : [];
    const skillList = Array.isArray(skills) ? skills.filter(item => typeof item === 'string' && item) : [];
    return {
      ...(images ? { images } : {}),
      ...(tokens ? { contextTokens: tokens } : {}),
      ...(toolList.length ? { tools: toolList } : {}),
      ...(skillList.length ? { skills: skillList } : {}),
    };
  }
  function normalizeNeeds(needs) {
    if (!needs || typeof needs !== 'object') return null;
    const images = needs.images > 0 ? needs.images : 0;
    const contextTokens = typeof needs.contextTokens === 'number' && Number.isFinite(needs.contextTokens) && needs.contextTokens > 0 ? Math.ceil(needs.contextTokens) : 0;
    const tools = Array.isArray(needs.tools) ? needs.tools.filter(item => typeof item === 'string' && item) : [];
    const skills = Array.isArray(needs.skills) ? needs.skills.filter(item => typeof item === 'string' && item) : [];
    if (!images && !contextTokens && !tools.length && !skills.length) return null;
    return {
      ...(images ? { images } : {}),
      ...(contextTokens ? { contextTokens } : {}),
      ...(tools.length ? { tools } : {}),
      ...(skills.length ? { skills } : {}),
    };
  }
  // Whether a model may take this task's needs. Unknown image support counts as no; reported context windows and tool
  // lists must cover what the task requires.
  const meetsNeeds = (row, needs) => {
    if (needs?.images && takesImages(row) !== true) return false;
    if (needs?.contextTokens) {
      const limit = contextWindowOf(row);
      if (limit !== null && limit < needs.contextTokens) return false;
    }
    if (needs?.tools?.length) {
      const capabilities = Array.isArray(row?.tools) ? row.tools : Array.isArray(row?.capabilities) ? row.capabilities : null;
      if (capabilities && needs.tools.some(tool => !capabilities.includes(tool))) return false;
    }
    return true;
  };
  // Whether routing may choose a model on its own: rated, not kept for manual choice, listed and not hidden. A model
  // rated ultra only when top is set: deep work in Ultra, or Smart when weekly surplus is abundant.
  const routable = (row, { top = false } = {}) => Boolean(modelId(row)) && modelId(row) !== 'default' && !row.hidden && Boolean(modelRating(row)) && !modelRating(row).manual && (top || !modelRating(row).ultra);
  const ultraModel = row => Boolean(modelRating(row)?.ultra);
  const effortsOf = row => (row?.supportedEffortLevels || row?.supportedReasoningEfforts?.map(level => level.reasoningEffort) || []).filter(level => EFFORTS.includes(level)).sort((a, b) => EFFORTS.indexOf(a) - EFFORTS.indexOf(b));

  // The model tier and effort each mode uses for each kind of task (#128):
  // - Saver: light and standard models at low effort.
  // - Smart: whole ladder from light/low through standard/medium to deep/high, adapted by weeklyPacing (#214).
  // - Ultra: strongest models first, stepping down one tier only when no strong model has usable allowance. Deep work
  //   goes to Fable or Astra first (ultraModel), and to the agent's other deep model when theirs is tight. On each
  //   account, as strong as its plan can sustain (ULTRA_RUN_COST), never below what Smart would use (ULTRA_FLOOR).
  const plan = {
    saver: { light: ['light', 'low'], standard: ['standard', 'low'], deep: ['standard', 'low'] },
    smart: { light: ['light', 'low'], standard: ['standard', 'medium'], deep: ['deep', 'high'] },
    ultra: { light: ['deep', 'high'], standard: ['deep', 'high'], deep: ['deep', 'highest'] },
  };
  const smartPacingPlan = {
    conserve: { light: ['light', 'low'], standard: ['standard', 'low'], deep: ['deep', 'medium'] },
    balanced: plan.smart,
    generous: { light: ['light', 'low'], standard: ['standard', 'high'], deep: ['deep', 'highest'] },
    abundant: { light: ['light', 'medium'], standard: ['deep', 'medium'], deep: ['deep', 'highest'] },
  };

  // Pooled weekly allowance pacing across all connected subscription accounts (#214).
  // Compares total remaining weekly supply rate (sum of remaining% / fraction-of-week-left) against expected weekly
  // demand (observed burn rate smoothed with a habit-adjusted prior from local activity history). Returns null when no
  // subscription reports a fresh weekly window with a future reset time, leaving Smart on its balanced ladder.
  function weeklyPacing(candidates = [], { now = Date.now(), habits = null, staleMs = 15 * 60 * 1000 } = {}) {
    const entries = [], seen = new Set();
    const isUnscoped = row => !row.scope && !row.scopes?.length;
    for (const candidate of Array.isArray(candidates) ? candidates : []) {
      if (!candidate || !candidate.eligible) continue;
      const listed = Array.isArray(candidate.models) ? candidate.models : [];
      const baseRoutable = listed.filter(row => routable(row));
      const routableRows = baseRoutable.length ? baseRoutable : listed.filter(row => routable(row, { top: true }));
      const coverage = row => {
        if (isUnscoped(row)) return 2;
        if (routableRows.length) return routableRows.filter(m => windowApplies(row, modelId(m))).length / routableRows.length;
        return candidate.provider && windowApplies(row, candidate.provider) ? 1 : 0;
      };
      const accounts = Array.isArray(candidate.accounts) && candidate.accounts.length
        ? candidate.accounts
        : [{ accountId: candidate.accountId || 'existing', usage: candidate.usage, billingSource: candidate.billingSource, eligible: true }];
      for (const acct of accounts) {
        if (!acct || acct.eligible === false || acct.billingSource !== 'subscription') continue;
        const key = `${candidate.provider}@${acct.accountId || 'existing'}`;
        if (seen.has(key)) continue;
        seen.add(key);
        const usage = acct.usage;
        if (!usage?.available || !Array.isArray(usage.windows)) continue;
        const rawTime = usage.checkedAt ?? usage.observedAt ?? usage.fetchedAt;
        const time = typeof rawTime === 'number' ? rawTime : Date.parse(rawTime), age = now - time;
        if (!Number.isFinite(time) || age > staleMs || age < -60000) continue;
        const active = usage.windows.filter(row => row && !row.disabled && Number.isFinite(row.usedPercent) && row.usedPercent >= 0 && row.usedPercent <= 100);
        const weeklyRows = active
          .map(row => {
            if (windowPeriodHours(row) < 168 || !row.resetsAt) return null;
            const resetMs = Date.parse(row.resetsAt);
            if (!Number.isFinite(resetMs) || resetMs <= now || resetMs - now > 192 * 3600000) return null;
            const cov = coverage(row);
            return cov >= 0.5 ? { row, cov, resetMs } : null;
          })
          .filter(Boolean);
        if (!weeklyRows.length) continue;
        weeklyRows.sort((a, b) => b.cov - a.cov || b.row.usedPercent - a.row.usedPercent);
        const best = weeklyRows[0];
        const shortRows = active.filter(row => {
          if (windowPeriodHours(row) >= 24 || coverage(row) < 0.5) return false;
          if (!row.resetsAt) return true;
          const resetMs = Date.parse(row.resetsAt);
          return Number.isFinite(resetMs) && resetMs > now && (resetMs - now) / 3600000 > burndownHours(row);
        });
        const shortUsed = shortRows.length ? Math.max(...shortRows.map(row => row.usedPercent)) : null;
        entries.push({
          provider: candidate.provider,
          accountId: acct.accountId || 'existing',
          usedPercent: best.row.usedPercent,
          remaining: Math.max(0, 100 - best.row.usedPercent),
          hoursLeft: Math.min(168, Math.max(0.1, (best.resetMs - now) / 3600000)),
          resetsAt: best.row.resetsAt,
          label: best.row.label || best.row.id || 'Weekly',
          shortUsed,
        });
      }
    }
    if (!entries.length) return null;
    const count = entries.length;
    const rawMultiplier = habits && typeof habits.demandMultiplier === 'number' && Number.isFinite(habits.demandMultiplier) && habits.demandMultiplier > 0 ? habits.demandMultiplier : 1;
    const demandMultiplier = Math.min(2, Math.max(0.45, rawMultiplier));
    const priorPerAccount = (100 * demandMultiplier) / count;
    const PRIOR_WEEKS = 0.25;
    let totalRemaining = 0, totalSupplyRate = 0, totalDemandRate = 0;
    for (const entry of entries) {
      const fractionLeft = Math.min(1, Math.max(0.05, entry.hoursLeft / 168));
      const elapsed = Math.max(0, 1 - Math.min(1, entry.hoursLeft / 168));
      totalRemaining += entry.remaining;
      totalSupplyRate += Math.min(300, entry.remaining / fractionLeft);
      totalDemandRate += (entry.usedPercent + PRIOR_WEEKS * priorPerAccount) / (elapsed + PRIOR_WEEKS);
    }
    const ratio = totalDemandRate > 0 ? totalSupplyRate / totalDemandRate : (totalSupplyRate > 0 ? 3 : 0);
    // Do not step up effort/tier when every subscription with weekly headroom is currently hot on its 5-hour window.
    const shortWindowRoom = entries.some(entry => entry.remaining >= 10 && (entry.shortUsed === null || entry.shortUsed < 70));
    let posture = ratio < 0.75 ? 'conserve' : ratio < 1.35 ? 'balanced' : ratio < 2.0 ? 'generous' : 'abundant';
    let cappedByShortWindow = false;
    if (!shortWindowRoom && (posture === 'generous' || posture === 'abundant')) {
      posture = 'balanced';
      cappedByShortWindow = true;
    }
    const soonestResetAt = entries.reduce((min, entry) => !min || Date.parse(entry.resetsAt) < Date.parse(min) ? entry.resetsAt : min, null);
    return {
      posture,
      ratio: Math.round(ratio * 100) / 100,
      accounts: count,
      providers: [...new Set(entries.map(entry => entry.provider))],
      remainingPercent: Math.round(totalRemaining / count),
      totalRemaining: Math.round(totalRemaining),
      supplyRate: Math.round(totalSupplyRate),
      demandRate: Math.round(totalDemandRate),
      soonestResetAt,
      ...(habits?.observedDays >= 7 ? { habits: { activeDaysPerWeek: habits.activeDaysPerWeek ?? null, runsPerWeek: habits.runsPerWeek ?? null, demandMultiplier: Math.round(demandMultiplier * 100) / 100 } } : {}),
      ...(cappedByShortWindow ? { cappedByShortWindow: true } : {}),
    };
  }

  // What one run costs out of an account's 5-hour limit (#214). It isn't the same everywhere: effort levels differ by agent
  // (Claude goes up to max, Codex to xhigh, Gemini to high), a model's weight differs, and so do plans: one deep run at
  // max effort can use a large part of Claude Pro's 5-hour limit, while Gemini on Google AI Pro barely moves. So Smart
  // estimates each run's cost in points of the 5-hour limit, for this account, model and effort level:
  // 1. measured: the median of at least two earlier runs of this model at this effort on this account (usualWindowSpend);
  // 2. measured at another effort of the same model, scaled by effort;
  // 3. otherwise a rough prior from the plan, the model's tier and the effort level. These starting numbers are
  //    estimates, not vendor figures, and measurements replace them as runs are seen.
  // An account whose plan isn't known and that has no measurements has no estimate, and keeps the full ladder.
  const PLAN_SIZES = {
    claude: [[/max\s*20|20\s*x/i, 'xlarge'], [/max|enterprise/i, 'large'], [/free/i, 'free'], [/pro|team/i, 'entry']],
    codex: [[/^(?:chatgpt\s+)?(?:pro|enterprise|edu)\b/i, 'large'], [/free/i, 'free'], [/plus|^(?:chatgpt\s+)?go$|team|business/i, 'entry']],
    gemini: [[/ultra|enterprise/i, 'large'], [/free/i, 'free'], [/pro|standard/i, 'entry']],
  };
  // Points of a 5-hour limit one run of the agent's deep model at high effort takes, by plan size.
  const PLAN_COST = {
    claude: { free: 40, entry: 18, large: 4, xlarge: 1 },
    codex: { free: 20, entry: 8, large: 1.5, xlarge: 1.5 },
    gemini: { free: 8, entry: 3, large: 1, xlarge: 1 },
  };
  const TIER_WEIGHT = { light: 0.25, standard: 0.5, deep: 1 }, ULTRA_WEIGHT = 1.6;
  const EFFORT_WEIGHT = { none: 0.4, minimal: 0.4, low: 0.5, medium: 0.75, high: 1, xhigh: 1.4, max: 2, ultra: 2.5 };
  // The most of a 5-hour limit one run may take when weekly surplus is what's stepping it up, and the share of what's
  // left in that limit it may take (a third, so about three runs still fit).
  const STEP_UP_COST = 10;
  // Ultra uses the strongest model and effort, but on a small plan one run at the top of the scale can take half of a
  // 5-hour limit, or all of it (Fable at max on Claude Pro). So one Ultra run may take at most about a quarter of an
  // account's 5-hour limit, keeping about four full-strength runs in it, and at most half of what's left. Ultra steps
  // down effort first, then from Fable or Astra to the agent's other deep model, and for smaller work to a standard model,
  // never below ULTRA_FLOOR, which is no less than Smart would use. With no estimate (plan unknown, nothing measured), or
  // when the 5-hour limit resets soon and what's left would expire unused, nothing is held back.
  const ULTRA_RUN_COST = 25;
  const ULTRA_FLOOR = { light: 'medium', standard: 'medium', deep: 'high' };
  function planRoom(candidate) {
    const raw = candidate?.plan ?? candidate?.usage?.plan ?? candidate?.account?.planType ?? null;
    const plan = typeof raw === 'string' && raw.trim() ? raw.trim().slice(0, 60) : null;
    const size = plan ? (PLAN_SIZES[candidate?.provider] || []).find(([pattern]) => pattern.test(plan))?.[1] || null : null;
    return { plan, size };
  }
  function runCost(candidate, model, effort) {
    const id = model?.id ? String(model.id) : '', weight = level => EFFORT_WEIGHT[level] ?? 1;
    const usual = candidate?.usualSpend ?? candidate?.usualPercent, byModel = usual && typeof usual === 'object' ? usual.byModel : null;
    if (id && byModel) {
      const exact = byModel[`${id}|${effort || ''}`];
      if (Number.isFinite(exact)) return { points: exact, measured: true };
      const other = Object.entries(byModel).find(([key, value]) => key.startsWith(`${id}|`) && Number.isFinite(value));
      if (other) return { points: other[1] * weight(effort) / weight(other[0].slice(id.length + 1)), measured: true };
    }
    const { size, plan } = planRoom(candidate), base = size ? PLAN_COST[candidate?.provider]?.[size] : null;
    if (!base) return null;
    return { points: base * (model?.ultra ? ULTRA_WEIGHT : TIER_WEIGHT[model?.tier] ?? 1) * weight(effort), measured: false, plan };
  }
  const costOf = (candidate, row, effort) => row ? runCost(candidate, { id: modelId(row), tier: modelTier(row), ultra: ultraModel(row) }, effort) : null;

  function outcomeBias(row, outcomes) {
    if (!outcomes || typeof outcomes !== 'object') return 0;
    const stats = outcomes[String(modelId(row)).toLowerCase()];
    if (!stats || typeof stats.passRate !== 'number') return 0;
    return stats.passRate < 0.5 ? -1.5 : stats.passRate >= 0.75 ? 0.5 : 0;
  }

  // Whether a model is the first choice in its tier among rows: the one with the highest prefer, else the agent's own
  // default when no model of that tier is rated prefer.
  const preferOf = row => Number(modelRating(row)?.prefer) || 0;
  function firstChoice(row, rows = []) {
    const tier = modelTier(row), top = Math.max(0, ...(rows || []).filter(other => other && !other.hidden && modelTier(other) === tier).map(preferOf));
    return top > 0 ? preferOf(row) >= top : Boolean(row?.isDefault);
  }
  // The agent's model list with each tier's first choice moved ahead of the others of its tier, keeping its order
  // otherwise, so a model list shows Sol above Terra even when Codex lists Terra first.
  function listOrder(rows = []) {
    const list = [...(rows || [])];
    for (const row of list.filter(item => preferOf(item) && firstChoice(item, list))) {
      const from = list.indexOf(row), to = list.findIndex(item => modelTier(item) === modelTier(row));
      if (to >= 0 && to < from) { list.splice(from, 1); list.splice(to, 0, row); }
    }
    return list;
  }

  // The agent's rated model closest to the wanted tier, preferring an Ultra-only model when top is set, then verified
  // measured outcomes and the tier's first choice (firstChoice), within a tier.
  function pickModel(rows, tier, { top = false, outcomes = null } = {}) {
    const usable = (rows || []).filter(row => routable(row, { top }));
    if (!usable.length) return null;
    const distance = row => Math.abs(TIERS.indexOf(modelTier(row)) - TIERS.indexOf(tier));
    const rank = row => (top && ultraModel(row) ? 2 : 0) + (firstChoice(row, usable) ? 1 : 0) + outcomeBias(row, outcomes);
    return usable.reduce((best, row) => {
      if (!best) return row;
      const a = distance(row), b = distance(best);
      return a < b || a === b && rank(row) > rank(best) ? row : best;
    }, null);
  }
  // The supported level closest to the wanted one; "highest" takes the top level.
  function pickEffort(levels, wanted) {
    if (!levels.length) return null;
    if (wanted === 'highest') return levels.at(-1);
    const target = EFFORTS.indexOf(wanted);
    return levels.reduce((best, level) => Math.abs(EFFORTS.indexOf(level) - target) < Math.abs(EFFORTS.indexOf(best) - target) ? level : best, levels[0]);
  }

  // One step stronger than a choice, for a retry after failed tests (#12, stage 2): the same agent, so it keeps its
  // session, with a stronger model or more effort. Null when the choice is already the agent's strongest.
  const LADDER = [['light', 'low'], ['standard', 'medium'], ['deep', 'high'], ['deep', 'highest']];
  function escalate(provider, rows, choice, needs = null) {
    // A model routing may not choose has no place on the ladder, so there is nothing to step up from. A retry carries
    // the same request, so the stronger model must take what it needs too.
    needs = normalizeNeeds(needs);
    rows = (rows || []).filter(row => meetsNeeds(row, needs));
    const current = rows.find(row => modelId(row) === choice.model);
    if (!current || !routable(current)) return null;
    const tier = TIERS.indexOf(modelTier(current)), effort = choice.effort ? EFFORTS.indexOf(choice.effort) : -1;
    for (const [wantedTier, wantedEffort] of LADDER) {
      const model = pickModel(rows, wantedTier);
      if (!model) continue;
      const level = pickEffort(effortsOf(model), wantedEffort), stepTier = TIERS.indexOf(modelTier(model)), stepEffort = level ? EFFORTS.indexOf(level) : -1;
      if (stepTier > tier || stepTier === tier && stepEffort > effort) return { provider, model: modelId(model), modelName: model.displayName || model.name || modelId(model), effort: level, tier: TIERS[stepTier] };
    }
    return null;
  }

  // What a candidate usually spends on a standard or deep run in a given window (#128).
  function usualForWindow(candidate, row, tier) {
    const raw = candidate?.usualSpend ?? candidate?.usualPercent;
    if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) return raw;
    if (!raw || typeof raw !== 'object') return null;
    const key = row?.id || row?.label || '';
    const isWeekly = /week|7[- ]?d/i.test(`${row?.label || ''} ${row?.id || ''}`);
    const value = raw.byWindow?.[key] ?? raw.byWindow?.[row?.label] ?? raw[key] ?? (isWeekly ? raw.weekly : raw.short) ?? raw.byTier?.[tier] ?? raw.usual ?? raw.percent ?? null;
    return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : null;
  }
  function checkUsualRoom(candidate, quota, tier, now) {
    if (!['standard', 'deep'].includes(tier) || !quota?.windows?.length) return null;
    const others = Number.isFinite(candidate?.activeTasks) && candidate.activeTasks > 0 ? candidate.activeTasks : 0;
    for (const raw of quota.windows) {
      const row = windowSpendability(raw, now);
      const usual = usualForWindow(candidate, row, tier);
      if (usual !== null && row.remaining < usual * (1 + others)) {
        return { window: row, remaining: row.remaining, usual: usual * (1 + others), resetsSoon: row.hoursLeft !== null && row.hoursLeft <= burndownHours(raw) };
      }
    }
    return null;
  }

  // Each mode's handoff line (#12): the share of a limit at which a routed task moves to another agent. Choosing an agent
  // for new work and deciding whether a running task moves apply this one test, so a task is never started on an agent
  // it would leave at its first usage check. The agent already on the task fits up to the line, and past it while the
  // only windows over it reset soon (#153). Moving means the next agent re-reads the task, so another agent fits only
  // with room under the line for what a run of this size usually spends there — unless its tight window resets within
  // burndown hours, when using up the expiring allowance is the point. The line rises near a reset, as the safety margin
  // does. usual is a candidate's measured spend (usualWindowSpend); tier is the task's size; activeTasks reserves room
  // for other concurrent tasks already running on that agent.
  function handoffFit(usage, model, { mode, current = false, tier = null, usual = null, activeTasks = 0, now = Date.now() } = {}) {
    const line = handoffThresholds[normalizeMode(mode)] ?? null;
    if (!line) return { fits: true, line: null };
    const others = Number.isFinite(activeTasks) && activeTasks > 0 ? activeTasks : 0;
    const spend = row => usualForWindow({ usualSpend: usual }, row, tier) ?? defaultSpend(row, tier);
    const quota = assessQuota(usage, model, { threshold: line, now, tier, workload: spend });
    if (current && quota.state === 'near' && quota.burndown) return { fits: true, line, quota, reason: 'expiring' };
    if (quota.state !== 'ok') return { fits: false, line, quota, reason: quota.state };
    const resetsSoon = row => { const ms = row.resetsAt ? Date.parse(row.resetsAt) : NaN; return Number.isFinite(ms) && ms > now && (ms - now) / 3600000 <= burndownHours(row); };
    if (current && !others) return { fits: true, line, quota };
    if (current && others > 0) {
      const crowded = quota.windows.find(row => !resetsSoon(row) && adaptiveThreshold(row, line, { now, workload: spend(row), tier }) - row.usedPercent < spend(row) * (1 + others));
      return crowded ? { fits: false, line, quota, reason: 'active', activeTasks: others, window: { label: crowded.label, usedPercent: crowded.usedPercent, usual: spend(crowded) } } : { fits: true, line, quota };
    }
    const tight = quota.windows.find(row => !resetsSoon(row) && adaptiveThreshold(row, line, { now, workload: spend(row), tier }) - row.usedPercent < spend(row) * (1 + others));
    return tight ? { fits: false, line, quota, reason: others > 0 && adaptiveThreshold(tight, line, { now, workload: spend(tight), tier }) - tight.usedPercent >= spend(tight) ? 'active' : 'room', ...(others > 0 ? { activeTasks: others } : {}), window: { label: tight.label, usedPercent: tight.usedPercent, usual: spend(tight) } } : { fits: true, line, quota };
  }

  // Chooses for one message. candidates: [{ provider, models, billingSource, usage, eligible, allowedModels, usualSpend, activeTasks, outcomes, accounts }].
  // Only eligible agents are chosen; without allowApi, only agents billed to a subscription. An agent at 95% of a
  // limit is skipped, and allowance is spent where it resets soonest while respecting continuity.
  // allowNear: you chose "Proceed with remaining allowance", so an agent past the safety threshold but not at its limit
  // may still be chosen, after every agent with ordinary headroom.
  // needs: what the task needs beyond its size (taskNeeds). An agent is left out when its connection, or every model it
  // may use, isn't known to take them; candidate.images says whether its connection sends images (true, false or unknown).
  // habits: optional recent weekly work cadence (from activity.mjs) so Smart can pace weekly allowance across subscriptions (#214).
  function route({ text, attachments = 0, context = null, assessment = null, mode = 'smart', candidates = [], current = null, allowApi = false, allowNear = false, quotaThreshold = 95, needs = null, habits = null, now = Date.now() }) {
    mode = normalizeMode(mode) || 'smart';
    const task = assessment && TIERS.includes(assessment.tier) && typeof assessment.reason === 'string' ? assessment : classify(text, { attachments, context });
    const pacing = mode === 'smart' ? weeklyPacing(candidates, { now, habits }) : null;
    const posture = pacing?.posture || 'balanced';
    const [defaultTier, defaultEffort] = plan[mode][task.tier];
    const tier = mode === 'smart' ? smartPacingPlan[posture][task.tier][0] : defaultTier;
    // Deep work in Ultra may use Fable, Astra and Carbon; Smart may also use them on deep work when weekly surplus is
    // abundant and the model's own scoped weekly window has healthy room (#214). Deep work is owed a deep model in Smart and Ultra alike.
    const top = mode === 'ultra' && task.tier === 'deep';
    const owedDeep = task.tier === 'deep' && tier === 'deep';
    const effortFor = (own, baseEffort) => mode !== 'smart'
      ? baseEffort
      : own === 'conserve' && !task.floor
        ? baseEffort
        : baseEffort === 'highest'
          ? 'highest'
          : ['low', 'medium', 'high'].includes(task.effort) && EFFORTS.indexOf(task.effort) > EFFORTS.indexOf(baseEffort)
            ? task.effort
            : baseEffort;
    // Weekly surplus is pooled, but what one run may spend is each account's own business (#214). Smart steps an account
    // up only while the step-up's estimated cost (runCost) stays within a tenth of a 5-hour limit and a third of what is
    // left in it; and no account steps up when its own 5-hour limit lacks room for about three runs of this size.
    const shortWindows = candidate => (candidate?.usage?.windows || []).filter(row => row && !row.disabled && Number.isFinite(row.usedPercent) && windowPeriodHours(row) < 24 && !row.scope && !row.scopes?.length && !(windowSpendability(row, now).hoursLeft !== null && windowSpendability(row, now).hoursLeft <= burndownHours(row)));
    const shortRoomFor = candidate => {
      for (const row of shortWindows(candidate)) {
        const spend = usualForWindow(candidate, row, task.tier === 'light' ? 'standard' : task.tier) ?? defaultSpend(row, task.tier);
        if (100 - row.usedPercent < spend * 3) return { label: row.label || '5-hour', remaining: Math.max(0, Math.round(100 - row.usedPercent)) };
      }
      return null;
    };
    const allowanceFor = candidate => Math.min(STEP_UP_COST, ...shortWindows(candidate).map(row => Math.max(0, 100 - row.usedPercent) / 3));
    const affordable = (candidate, cost) => !cost || cost.points <= allowanceFor(candidate);
    // What one Ultra run may take of this account's 5-hour limit (ULTRA_RUN_COST); unlimited when every 5-hour limit it
    // reports resets soon.
    const ultraAllowanceFor = candidate => {
      const reported = (candidate?.usage?.windows || []).filter(row => row && !row.disabled && Number.isFinite(row.usedPercent) && windowPeriodHours(row) < 24 && !row.scope && !row.scopes?.length);
      const live = shortWindows(candidate);
      if (reported.length && !live.length) return Infinity;
      return Math.min(ULTRA_RUN_COST, ...live.map(row => Math.max(0, 100 - row.usedPercent) / 2));
    };
    const ultraAffordable = (candidate, cost) => !cost || cost.points <= ultraAllowanceFor(candidate);
    // Ultra's effort for a chosen model: the top of the mode's plan, stepped down while one run at it would take more than
    // the account can sustain, but not below ULTRA_FLOOR. On the last of an allowance the top level isn't used (#153).
    const ultraEffort = candidate => {
      const model = candidate.selectedModel, levels = effortsOf(model);
      const top = pickEffort(levels, candidate.quota?.state === 'near' && candidate.pace?.effort === 'highest' ? 'high' : candidate.pace?.effort || defaultEffort);
      if (!model || !top) return { effort: top, wanted: top, held: null };
      const floor = pickEffort(levels, ULTRA_FLOOR[task.tier]);
      let effort = top;
      while (floor && EFFORTS.indexOf(effort) > EFFORTS.indexOf(floor) && !ultraAffordable(candidate, costOf(candidate, model, effort))) effort = levels[levels.indexOf(effort) - 1] || floor;
      return { effort, wanted: top, held: effort === top ? null : { cost: costOf(candidate, model, top), what: `${top} effort on ${model.displayName || model.name || modelId(model)}`, instead: `${effort} effort` } };
    };
    const paceFor = (candidate, rows = null) => {
      if (mode === 'ultra') {
        // Smaller work in Ultra runs on a deep model when one run of it at medium effort fits this account, and on a
        // standard model at high effort otherwise. Deep work keeps a deep model.
        if (task.tier !== 'deep' && rows) {
          const deep = pickModel(rows, 'deep');
          const level = deep ? pickEffort(effortsOf(deep), 'medium') : null;
          const cost = deep && modelTier(deep) === 'deep' ? costOf(candidate, deep, level) : null;
          if (!ultraAffordable(candidate, cost) && rows.some(row => routable(row) && modelTier(row) === 'standard')) {
            return { posture: null, tier: 'standard', effort: defaultEffort, smartTop: false, limit: 'cost', held: { cost, what: `${deep.displayName || deep.name || modelId(deep)}${level ? ` at ${level} effort` : ''}` } };
          }
        }
        return { posture: null, tier: defaultTier, effort: defaultEffort, smartTop: false, limit: null };
      }
      if (mode !== 'smart') return { posture: null, tier: defaultTier, effort: defaultEffort, smartTop: false, limit: null };
      let own = posture, limit = null, short = null, held = null;
      // Abundant moves standard work to a deep model; that move has to be affordable here too.
      if (own === 'abundant' && task.tier === 'standard') {
        const cost = runCost(candidate, { tier: 'deep' }, 'medium');
        if (!affordable(candidate, cost)) { own = 'generous'; limit = 'cost'; held = { cost, what: 'a deep model' }; }
      }
      if ((own === 'generous' || own === 'abundant') && (short = shortRoomFor(candidate))) { own = 'balanced'; limit = 'short'; }
      const [ownTier, ownEffort] = smartPacingPlan[own][task.tier];
      return { posture: own, tier: ownTier, effort: ownEffort, smartTop: own === 'abundant' && task.tier === 'deep', limit, short, held };
    };
    const skipped = [], unfit = [], unfitContext = [], unfitSkills = [];
    needs = normalizeNeeds(needs);
    const pool = candidates.flatMap(candidate => {
      if (!candidate.eligible) return [];
      if (!allowApi && candidate.billingSource !== 'subscription') { skipped.push(`${agentNames[candidate.provider]} isn’t billed to a subscription`); return []; }
      const name = agentNames[candidate.provider] || candidate.provider;
      if (needs?.skills?.length && Array.isArray(candidate.unsupportedSkills)) {
        const missing = needs.skills.filter(skill => candidate.unsupportedSkills.includes(skill));
        if (missing.length) { skipped.push(`${name} can’t run the ${missing.join(', ')} skill here`); unfitSkills.push(name); return []; }
      }
      if (needs?.tools?.length && Array.isArray(candidate.unsupportedTools)) {
        const missing = needs.tools.filter(tool => candidate.unsupportedTools.includes(tool));
        if (missing.length) { skipped.push(`${name} doesn’t support ${missing.join(', ')}`); unfitSkills.push(name); return []; }
      }
      if (needs?.contextTokens && typeof candidate.contextWindow === 'number' && candidate.contextWindow > 0 && candidate.contextWindow < needs.contextTokens) {
        skipped.push(`${name}’s context window (${Math.round(candidate.contextWindow / 1000)}K) is smaller than the ~${Math.round(needs.contextTokens / 1000)}K tokens this task needs`);
        unfitContext.push(name);
        return [];
      }
      const listed = (candidate.models || []).filter(row => !candidate.allowedModels || candidate.allowedModels.includes(modelId(row)));
      if (needs?.images) {
        const imageRows = listed.filter(row => takesImages(row) === true);
        const why = candidate.images === false ? `${name}’s connection can’t send images`
          : candidate.images !== true ? `${name}’s connection isn’t known to take images`
          : !listed.some(row => modelId(row) && modelId(row) !== 'default' && !row.hidden) ? `${name}’s models couldn’t be read, so none is known to take images`
          : listed.some(routable) && !imageRows.some(routable) ? `${name} has no ${candidate.allowedModels ? 'allowed ' : ''}rated model known to take images` : null;
        if (why) { skipped.push(why); unfit.push(name); return []; }
      }
      const rows = listed.filter(row => meetsNeeds(row, needs));
      if (needs?.contextTokens && listed.some(routable) && !rows.some(routable)) {
        skipped.push(`${name} has no ${candidate.allowedModels ? 'allowed ' : ''}rated model with a context window of at least ~${Math.round(needs.contextTokens / 1000)}K tokens`);
        unfitContext.push(name);
        return [];
      }
      if (needs?.tools?.length && listed.some(routable) && !rows.some(routable)) {
        skipped.push(`${name} has no ${candidate.allowedModels ? 'allowed ' : ''}rated model supporting ${needs.tools.join(', ')}`);
        unfitSkills.push(name);
        return [];
      }
      const outcomes = candidate.outcomes || candidate.measuredOutcomes || null;
      const pace = paceFor(candidate, rows), ownTier = pace.tier, smartTop = pace.smartTop;
      const distance = row => Math.abs(TIERS.indexOf(modelTier(row)) - TIERS.indexOf(ownTier));
      let passedOver = null, passedOverCost = null;
      const decorate = (model, steppedDown = false, steppedDownFrom = null, steppedDownQuota = null) => {
        const quota = assessQuota(candidate.usage, model && modelId(model), { threshold: quotaThreshold, now, tier: task.tier, workload: row => usualForWindow(candidate, row, task.tier) });
        const binding = bindingWindow(quota, now);
        const shortRoom = checkUsualRoom(candidate, quota, task.tier, now);
        const line = handoffFit(candidate.usage, model && modelId(model), { mode, current: candidate.provider === current, tier: task.tier, usual: candidate.usualSpend ?? candidate.usualPercent ?? null, activeTasks: candidate.activeTasks || 0, now });
        return { ...candidate, selectedModel: model, quota, bindingWindow: binding, shortRoom, line, steppedDown, steppedDownFrom, steppedDownQuota, passedOver, passedOverCost, pace };
      };
      // Deep work in Ultra tries Fable, Astra or Carbon first; Smart tries them on deep work when their own weekly
      // allowance is expiring within burndown hours, or when overall weekly surplus is abundant and their own scoped
      // weekly window has healthy room (#214).
      const strongest = pickModel(rows, ownTier, { top: true, outcomes });
      if (strongest && ultraModel(strongest)) {
        const tries = [strongest, ...rows.filter(row => row !== strongest && ultraModel(row) && routable(row, { top: true }) && distance(row) === distance(strongest))].map(model => decorate(model));
        const hasExpiringScope = row => (row.quota?.windows || []).some(win => (win.scope || win.scopes?.length) && windowSpendability(win, now).burndown && (win.usedPercent ?? 100) < 100);
        const scopedWeeklyHealthy = row => (row.quota?.windows || []).every(win => {
          if (!(win.scope || win.scopes?.length) || windowPeriodHours(win) < 168) return true;
          const info = windowSpendability(win, now);
          if (info.burndown) return true;
          if (info.usedPercent >= 60) return false;
          if (info.hoursLeft !== null) {
            const fractionLeft = Math.min(1, Math.max(0.05, info.hoursLeft / 168));
            if (info.remaining / fractionLeft < 90) return false;
          }
          return true;
        });
        const fitOk = row => row.quota.state === 'ok' && row.line.fits || row.quota.state === 'near' && Boolean(row.quota.burndown);
        // Surplus promotes to Fable, Astra or Carbon only where one run of it at high effort is affordable on this account.
        const affordTop = row => {
          const model = row.selectedModel, cost = costOf(candidate, model, pickEffort(effortsOf(model), 'high'));
          if (affordable(candidate, cost)) return true;
          if (!pace.held) Object.assign(pace, { limit: 'cost', held: { cost, what: model.displayName || model.name || modelId(model) } });
          return false;
        };
        // Ultra uses Fable, Astra or Carbon only where one run of it at high effort fits what this account can sustain.
        const sustainTop = row => {
          const model = row.selectedModel, cost = costOf(candidate, model, pickEffort(effortsOf(model), 'high'));
          if (ultraAffordable(candidate, cost)) return true;
          passedOverCost ||= { cost, what: model.displayName || model.name || modelId(model) };
          return false;
        };
        const ready = tries.filter(row => top ? fitOk(row) && sustainTop(row) : (mode !== 'saver' && task.tier === 'deep' && fitOk(row) && (hasExpiringScope(row) || (smartTop && scopedWeeklyHealthy(row) && affordTop(row)))));
        if (ready.length) return ready;
        if (top) passedOver = tries[0];
      }
      // When Fable or Astra is all an agent may use, it stays the choice, under the usual allowance rules.
      let preferred = pickModel(rows, ownTier, { outcomes });
      if (!preferred && passedOver) { preferred = strongest; passedOver = null; passedOverCost = null; }
      // An agent that lists models but none routing may choose is left out, rather than run on a default nobody rated.
      // Only an agent whose list couldn't be read runs its own default.
      if (!preferred && listed.some(row => modelId(row) && modelId(row) !== 'default' && !row.hidden)) { skipped.push(`${agentNames[candidate.provider]} has no ${candidate.allowedModels ? 'model allowed by task limits that is ' : 'model '}on Codeshi’s rated list`); return []; }
      if (candidate.allowedModels && !preferred) { skipped.push(`${agentNames[candidate.provider]} has no model allowed by task limits`); return []; }
      const options = preferred ? [preferred, ...rows.filter(row => row !== preferred && routable(row, { top: ultraModel(preferred) }) && distance(row) === distance(preferred))] : [null];
      const choices = options.map(model => decorate(model));
      const usable = choices.filter(row => !['exhausted', 'near', 'stale'].includes(row.quota.state));
      if (usable.length) return usable;
      // If the preferred model is near its limit only because its window is about to reset (burndown), keep it to spend
      // the expiring allowance before stepping down a tier (#153) — unless a model-specific window is near mid-week.
      const expiringPreferred = choices.filter(row => row.quota.state === 'near' && Boolean(row.quota.burndown));
      if (expiringPreferred.length) return expiringPreferred;
      // Weekly and model-specific windows count separately (#128): an exhausted Opus weekly window leaves Claude
      // usable at the next tier down (never light for deep work), and Ultra steps down one tier when needed.
      let fallbackChoices = [];
      if (preferred) {
        const preferredTierIndex = TIERS.indexOf(modelTier(preferred));
        const nextTier = preferredTierIndex > 0 ? TIERS[preferredTierIndex - 1] : null;
        if (nextTier && !(task.tier === 'deep' && nextTier === 'light')) {
          const fallbackRows = rows.filter(row => routable(row) && modelTier(row) === nextTier);
          const fallbackPreferred = pickModel(fallbackRows, nextTier, { outcomes });
          if (fallbackPreferred) {
            const fallbackOptions = [fallbackPreferred, ...fallbackRows.filter(row => row !== fallbackPreferred)];
            fallbackChoices = fallbackOptions.map(model => decorate(model, true, preferred, choices[0].quota));
            const fallbackUsable = fallbackChoices.filter(row => !['exhausted', 'near', 'stale'].includes(row.quota.state));
            if (fallbackUsable.length) return fallbackUsable;
          }
        }
      }
      // Past the safety margin but not at the limit, allowance is still spent rather than the work paused (#153): when
      // the window resets soon enough that it would expire unused, or when you chose "Proceed with remaining allowance".
      // The strongest model comes first; a tier down is tried before pausing.
      const spendable = row => row.quota.state === 'near' && (allowNear || Boolean(row.quota.burndown));
      const remaining = choices.filter(spendable);
      if (remaining.length) return remaining;
      const remainingBelow = fallbackChoices.filter(spendable);
      if (remainingBelow.length) return remainingBelow;
      skipped.push(`${agentNames[candidate.provider]}: ${quotaText(choices[0].quota)}`);
      return [];
    });
    if (!pool.length) return { error: `Auto found no connected agent within your rules${skipped.length ? ` (${skipped.join('; ')})` : ''}. Refresh plan usage or choose a model yourself. API-billed agents need separate consent.`, task, mode };

    const shortOfDeep = candidate => owedDeep && Boolean(candidate.selectedModel) && modelTier(candidate.selectedModel) !== 'deep';
    // Rank by binding window spendability (discounted for concurrent active tasks on that agent), continuity,
    // full-tier availability, measured outcomes and usual-run headroom (#12, #128).
    const spendabilityOf = candidate => {
      const others = Number.isFinite(candidate.activeTasks) && candidate.activeTasks > 0 ? candidate.activeTasks : 0;
      if (candidate.bindingWindow) {
        if (!others) return candidate.bindingWindow.spendability;
        const perTask = usualForWindow(candidate, candidate.bindingWindow, task.tier) ?? defaultSpend(candidate.bindingWindow, task.tier);
        const adjusted = windowSpendability({ ...candidate.bindingWindow, usedPercent: Math.min(100, candidate.bindingWindow.usedPercent + others * perTask) }, now);
        return adjusted.spendability;
      }
      return Math.max(0, 100 - (candidate.quota.usedPercent ?? 100));
    };
    const continuityBonus = candidate => {
      if (candidate.provider !== current) return 0;
      if (candidate.quota.state !== 'ok') return 15;
      if ((candidate.quota.usedPercent ?? 0) >= 80) return 0;
      if (candidate.shortRoom && !candidate.shortRoom.resetsSoon) return 0;
      const base = spendabilityOf(candidate);
      return Math.min(15, Math.max(4, base * 0.35));
    };
    const outcomeBonus = candidate => {
      const outcomes = candidate.outcomes || candidate.measuredOutcomes;
      const id = candidate.selectedModel ? String(modelId(candidate.selectedModel)).toLowerCase() : '';
      const stats = id && outcomes?.[id];
      if (!stats || typeof stats.passRate !== 'number') return 0;
      return Math.max(-15, Math.min(5, Math.round((stats.passRate - 0.75) * 20)));
    };
    const score = candidate => {
      // An agent near its limit comes last, and among those, the one with the most allowance left to spend: running out
      // partway costs more than starting a new session.
      if (candidate.quota.state === 'near') return -2000 + spendabilityOf(candidate);
      if (candidate.quota.state !== 'ok') return -1000 + continuityBonus(candidate);
      // A model below the tier deep work is owed costs the same as stepping down on one agent, so an agent whose best
      // model is in the middle (Codex without Astra) takes deep work only when no deep model has room.
      const stepPenalty = candidate.steppedDown || shortOfDeep(candidate) ? 400 : 0;
      const roomPenalty = candidate.shortRoom && !candidate.shortRoom.resetsSoon ? 200 : 0;
      // Ultra prefers an agent that can run the task at full strength over one its plan holds back, unless the other has
      // far more allowance to spend.
      const holdPenalty = mode !== 'ultra' ? 0 : candidate.passedOverCost || candidate.pace?.limit === 'cost' ? 40 : ultraEffort(candidate).held ? 20 : 0;
      return spendabilityOf(candidate) + continuityBonus(candidate) + outcomeBonus(candidate) - stepPenalty - roomPenalty - holdPenalty;
    };
    const order = ['codex', 'claude', 'gemini'];
    // An agent the task could keep comes before one it would leave at the first usage check (#12). Past the line, an
    // agent is still used when no other fits: allowance short of the limit is not unusable, and with nowhere to move
    // the task stays.
    const fits = candidate => candidate.line.fits || (candidate.quota.state === 'near' && Boolean(candidate.quota.burndown)) ? 0 : 1;
    const ranked = [...pool].sort((a, b) => fits(a) - fits(b) || score(b) - score(a) || order.indexOf(a.provider) - order.indexOf(b.provider));
    const chosen = ranked[0];
    const alternatives = ranked.slice(1).map(item => ({
      provider: item.provider,
      model: item.selectedModel ? modelId(item.selectedModel) : null,
      tier: item.selectedModel ? modelTier(item.selectedModel) : null,
      quota: item.quota.state,
      usedPercent: item.quota.usedPercent,
      fits: item.line.fits,
      score: Math.round(score(item) * 100) / 100,
      ...(item.steppedDown ? { steppedDown: true } : {}),
      ...(item.activeTasks > 0 ? { activeTasks: item.activeTasks } : {}),
    }));
    // On the last of an allowance, the top effort level isn't used: it can spend the rest in one turn (#153).
    // When Smart abundant stepped a standard task up to deep/medium but the chosen agent's strongest non-Ultra model is
    // standard (e.g. Codex Sol), give it high effort so it still receives the surplus boost.
    const spendingRemainder = chosen.quota.state === 'near';
    const model = chosen.selectedModel;
    const pace = chosen.pace || paceFor(chosen), ownPosture = pace.posture || posture;
    const wantedEffort = effortFor(ownPosture, pace.effort);
    const effectiveWantedEffort = mode === 'smart' && ownPosture === 'abundant' && task.tier === 'standard' && pace.tier === 'deep' && model && modelTier(model) === 'standard' && wantedEffort === 'medium' ? 'high' : wantedEffort;
    let effort = pickEffort(effortsOf(model), spendingRemainder && effectiveWantedEffort === 'highest' ? 'high' : effectiveWantedEffort);
    // A level above what balanced Smart would use is kept only while one run at it is affordable on this account: Claude's
    // max on Pro steps back towards high, while Gemini's high, its top level, is cheap enough to keep (#214).
    if (mode === 'smart' && model && effort && (ownPosture === 'generous' || ownPosture === 'abundant')) {
      const levels = effortsOf(model), floorTarget = ['low', 'medium', 'high'].includes(task.effort) && EFFORTS.indexOf(task.effort) > EFFORTS.indexOf(defaultEffort) ? task.effort : defaultEffort;
      const floor = pickEffort(levels, floorTarget), wanted = effort;
      while (effort && floor && EFFORTS.indexOf(effort) > EFFORTS.indexOf(floor) && !affordable(chosen, costOf(chosen, model, effort))) effort = levels[levels.indexOf(effort) - 1] || floor;
      if (effort !== wanted) Object.assign(pace, { limit: 'cost', held: { cost: costOf(chosen, model, wanted), what: `${wanted} effort on ${model.displayName || model.name || modelId(model)}`, instead: `${effort} effort` } });
    }
    const ultraLevel = mode === 'ultra' ? ultraEffort(chosen) : null;
    if (ultraLevel) effort = ultraLevel.effort;
    const plannedHandoff = Boolean(chosen.shortRoom);
    const why = [task.reason[0].toUpperCase() + task.reason.slice(1)];
    // "Max effort on Opus would use about 36% of Claude’s 5-hour limit (estimated for the Pro plan), so high effort".
    const heldText = (name, { cost, what, instead }) => {
      const points = Math.max(1, Math.round(cost.points));
      const basis = cost.measured ? 'measured on this account' : cost.plan ? `estimated for the ${cost.plan} plan` : 'estimated';
      return `${what[0].toUpperCase() + what.slice(1)} would use about ${points}% of ${name}’s 5-hour limit (${basis}), so ${instead || (model ? model.displayName || model.name || modelId(model) : 'less')}`;
    };
    if (spendingRemainder) why.push(remainderText(chosen.provider, chosen.quota, { asked: allowNear && !chosen.quota.burndown, now }));

    // Explain weekly pacing adjustments in Smart when the choice actually stepped up or conserved compared to balanced (#214).
    if (mode === 'smart' && pacing && posture !== 'balanced' && !spendingRemainder) {
      const balancedEffortTarget = ['low', 'medium', 'high'].includes(task.effort) && EFFORTS.indexOf(task.effort) > EFFORTS.indexOf(defaultEffort) ? task.effort : defaultEffort;
      const balancedPickedEffort = pickEffort(effortsOf(model), balancedEffortTarget);
      const promotedUltra = pace.smartTop && model && ultraModel(model);
      const steppedUpTier = model && TIERS.indexOf(modelTier(model)) > TIERS.indexOf(defaultTier);
      const steppedUpEffort = effort && balancedPickedEffort && EFFORTS.indexOf(effort) > EFFORTS.indexOf(balancedPickedEffort);
      const steppedDownEffort = effort && balancedPickedEffort && EFFORTS.indexOf(effort) < EFFORTS.indexOf(balancedPickedEffort);
      const scope = pacing.accounts > 1 ? ' across your subscriptions' : '';
      if ((ownPosture === 'generous' || ownPosture === 'abundant') && (promotedUltra || steppedUpTier || steppedUpEffort)) {
        why.push(ownPosture === 'abundant' ? `Plenty of weekly allowance left${scope}, so stepping up` : `Weekly allowance has extra room${scope}, so using higher effort`);
      } else if (posture === 'conserve' && !task.floor && steppedDownEffort) {
        why.push(`Pacing weekly allowance${scope} to last until reset`);
      }
      // Say when the account's own limits held back what the weekly surplus would have allowed.
      const name = agentNames[chosen.provider] || chosen.provider;
      if ((posture === 'generous' || posture === 'abundant') && pace.limit === 'short' && pace.short) {
        why.push(`${name}’s ${pace.short.label} limit has ${pace.short.remaining}% left, so not stepping up`);
      } else if ((posture === 'generous' || posture === 'abundant') && pace.limit === 'cost' && pace.held?.cost) {
        why.push(heldText(name, pace.held));
      }
    }
    // Say what Ultra held back on this account, and what one run of it would have cost.
    if (mode === 'ultra') {
      const name = agentNames[chosen.provider] || chosen.provider;
      if (chosen.passedOverCost?.cost) why.push(heldText(name, chosen.passedOverCost));
      else if (pace.limit === 'cost' && pace.held?.cost) why.push(heldText(name, pace.held));
      if (ultraLevel?.held?.cost) why.push(heldText(name, ultraLevel.held));
    }

    // Explain stepping down one tier when a strong model's allowance was unavailable.
    if (chosen.steppedDown && chosen.steppedDownFrom && model) {
      const fromName = chosen.steppedDownFrom.displayName || chosen.steppedDownFrom.name || modelId(chosen.steppedDownFrom);
      const toName = model.displayName || model.name || modelId(model);
      why.push(`${fromName} has no usable allowance (${quotaText(chosen.steppedDownQuota)}), so stepping down one tier to ${toName}`);
    } else if (shortOfDeep(chosen) && model && candidates.some(item => item.eligible && (item.models || []).some(row => routable(row) && modelTier(row) === 'deep'))) {
      // Only when a deep model was there to choose: with none connected, there is nothing to explain.
      why.push(`No deep model had usable allowance, so ${model.displayName || model.name || modelId(model)}`);
    }
    // Say why Ultra didn't use Fable or Astra for deep work.
    if (chosen.passedOver && model && !chosen.passedOverCost) {
      const skippedModel = chosen.passedOver.selectedModel, name = skippedModel.displayName || skippedModel.name || modelId(skippedModel);
      const state = chosen.passedOver.quota.state, instead = model.displayName || model.name || modelId(model);
      why.push(['unknown', 'stale'].includes(state) ? `${name}’s usage isn’t confirmed, so ${instead}` : `${name} ${state === 'exhausted' ? 'has reached' : 'is near'} its limit (${quotaText(chosen.passedOver.quota)}), so ${instead}`);
    }

    // Explain the allowance / reset-timing logic in words (#128).
    const others = pool.filter(item => item.provider !== chosen.provider && item.quota.state === 'ok');
    const previous = current && chosen.provider !== current ? pool.find(item => item.provider === current) : null;
    const moreRemainingOther = others.find(item => (item.bindingWindow?.remaining ?? 0) > (chosen.bindingWindow?.remaining ?? 100));
    const compared = previous || moreRemainingOther || null;
    const explainAllowance = (target, other) => {
      const wTarget = target.bindingWindow, wOther = other?.bindingWindow;
      if (wTarget && wOther && wTarget.hoursLeft !== null && wOther.hoursLeft !== null && wTarget.hoursLeft + 6 < wOther.hoursLeft) {
        if (wTarget.hoursLeft < 2) return `${agentNames[target.provider]}'s usable allowance resets sooner`;
        const day = resetDayName(wTarget.resetsAt, now);
        if (/week|7[- ]?d/i.test(wTarget.label || '')) {
          return `${agentNames[target.provider]} has ${Math.round(wTarget.remaining)}% of its week left and resets ${day}; ${agentNames[other.provider]} is kept for later in the week`;
        }
        return `${agentNames[target.provider]}'s usable allowance resets sooner (${day})`;
      }
      return null;
    };

    if (current && chosen.provider !== current) {
      const before = candidates.find(candidate => candidate.provider === current);
      const allowanceNote = previous ? explainAllowance(chosen, previous) : null;
      if (!before?.eligible || !previous) why.push(`${agentNames[current]} isn’t available under your rules`);
      else if (previous.line.reason === 'active' && chosen.line.fits) why.push(`${agentNames[current]} is already running ${previous.activeTasks === 1 ? 'another task' : `${previous.activeTasks} other tasks`} and has little room under ${modeNames[mode]}’s ${previous.line.line}% handoff line`);
      else if (previous.shortRoom && !previous.shortRoom.resetsSoon) why.push(`${agentNames[current]} has ${Math.round(previous.shortRoom.remaining)}% left and usually spends ~${Math.round(previous.shortRoom.usual)}% on a ${task.tier} run`);
      else if (!previous.line.fits && chosen.line.fits && previous.quota.state === 'ok') why.push(`${agentNames[current]} is at ${Math.round(previous.line.quota.usedPercent)}% of a limit, past ${modeNames[mode]}’s ${previous.line.line}% handoff line`);
      else if (allowanceNote) why.push(allowanceNote);
      else if (previous.quota.usedPercent >= 80) why.push(`${agentNames[current]} is at ${Math.round(previous.quota.usedPercent)}% of its limit`);
      else if (previous.quota.state !== 'ok') why.push(`${agentNames[current]} has no confirmed allowance`);
      else if (task.tier === 'deep') why.push(`${agentNames[chosen.provider]} has more room for demanding work`);
      else why.push(`${agentNames[chosen.provider]} has more allowance left`);
    } else if (compared) {
      const allowanceNote = explainAllowance(chosen, compared);
      if (allowanceNote) why.push(allowanceNote);
    }


    // Kept or chosen past the line only because no other agent fits: say so, so a later move isn't a surprise.
    if (!chosen.line.fits && !spendingRemainder && chosen.quota.state === 'ok') {
      why.push(chosen.line.reason === 'room' || chosen.line.reason === 'active'
        ? `${agentNames[chosen.provider]} has little room under ${modeNames[mode]}’s ${chosen.line.line}% handoff line, and no agent has more`
        : `${agentNames[chosen.provider]} is past ${modeNames[mode]}’s ${chosen.line.line}% handoff line, and no other agent has room under it`);
    }

    // Say when images, context size or skill/tool requirements narrowed the choice, so a different agent isn't a surprise.
    if (unfit.length) why.push(`The message has images, which ${unfit.join(' and ')} can’t take here`);
    if (unfitContext.length) why.push(`The task needs ~${Math.round(needs.contextTokens / 1000)}K context tokens, which ${unfitContext.join(' and ')} can’t fit`);
    if (unfitSkills.length) why.push(`The task uses skills or tools that ${unfitSkills.join(' and ')} can’t run here`);

    if (plannedHandoff) {
      why.push(`${agentNames[chosen.provider]} has ${Math.round(chosen.shortRoom.remaining)}% left before its reset (usual ${task.tier} run ~${Math.round(chosen.shortRoom.usual)}%), so a handoff is planned`);
    }

    const choice = {
      provider: chosen.provider,
      model: model ? modelId(model) : null,
      modelName: model ? (model.displayName || model.name || modelId(model)) : null,
      effort,
      tier: task.tier,
      mode,
      reason: why.join(' · '),
      ...(pacing ? { pacing } : {}),
      ...(chosen.steppedDown ? { steppedDown: true } : {}),
      ...(plannedHandoff ? { plannedHandoff: true } : {}),
      ...(spendingRemainder ? { remainder: chosen.quota.burndown ? 'expiring' : 'asked' } : {}),
      ...(needs ? { needs } : {}),
    };
    // A retry after failed tests goes one step up. In Ultra, a step past what this account can sustain is offered rather
    // than taken on its own, with what one run of it would cost.
    let escalation = escalate(chosen.provider, chosen.models, choice, needs);
    if (escalation && mode === 'ultra') {
      const row = (chosen.models || []).find(item => modelId(item) === escalation.model), cost = costOf(chosen, row, escalation.effort);
      if (!ultraAffordable(chosen, cost)) {
        const name = agentNames[chosen.provider] || chosen.provider, what = escalation.effort ? `${escalation.effort} effort on ${escalation.modelName}` : escalation.modelName;
        escalation = { ...escalation, held: `${what[0].toUpperCase() + what.slice(1)} would use about ${Math.max(1, Math.round(cost.points))}% of ${name}’s 5-hour limit` };
      }
    }
    return { ...choice, ...(assessment ? { assessment: task } : {}), quota: chosen.quota, bindingWindow: chosen.bindingWindow, handoffLine: { percent: chosen.line.line, fits: chosen.line.fits }, escalation, ...(alternatives.length ? { alternatives } : {}) };
  }

  // A plan step (Orchestrate) is routed by the tier it was planned with, which then counts instead of how its text reads.
  const planned = { light: 'a small step, as planned', standard: 'a focused step, as planned', deep: 'a complex step, as planned' };
  const plannedStep = tier => TIERS.includes(tier) ? { tier, reason: planned[tier] } : null;

  // Who plans an orchestrated message: the deepest work each mode allows, under the same allowance rules as any message.
  // A planning run is read-only, so it never escalates and tests never retry it.
  function planner(options) {
    const routed = route({ ...options, assessment: { tier: 'deep', reason: 'plans the steps' } });
    if (routed.error) return routed;
    const { assessment, ...choice } = routed;
    return { ...choice, reason: 'Plans the steps', escalation: null };
  }

  // The same choice when the agent is already decided: a queued prompt that moved at a handoff, or a task resuming after
  // a limit reset on another agent (#12, #93), is routed for that agent. Null when that agent lists no models.
  function routeTo(provider, rows, { text, attachments = 0, assessment = null, mode = 'smart', needs = null, outcomes = null }) {
    mode = normalizeMode(mode) || 'smart';
    needs = normalizeNeeds(needs);
    rows = (rows || []).filter(row => meetsNeeds(row, needs));
    const task = assessment && TIERS.includes(assessment.tier) ? assessment : classify(text, { attachments }), [tier, baseEffort] = plan[mode][task.tier];
    const wantedEffort = mode === 'smart' && ['low', 'medium', 'high'].includes(task.effort) && EFFORTS.indexOf(task.effort) > EFFORTS.indexOf(baseEffort) ? task.effort : baseEffort;
    // No usage is checked here, so Fable and Astra are used only when they are all the agent may run.
    const model = pickModel(rows, tier, { outcomes }) || (mode === 'ultra' && task.tier === 'deep' ? pickModel(rows, tier, { top: true, outcomes }) : null);
    if (!model) return null;
    if (task.tier === 'deep' && modelTier(model) === 'light') return null;
    const reasonText = String(task.reason || 'Continuing the task');
    const choice = { provider, model: modelId(model), modelName: model.displayName || model.name || modelId(model), effort: pickEffort(effortsOf(model), wantedEffort), tier: task.tier, mode, reason: reasonText[0].toUpperCase() + reasonText.slice(1), ...(needs ? { needs } : {}) };
    return { ...choice, escalation: escalate(provider, rows, choice, needs) };
  }

  // Replays a sequence of prompts across modes with recorded usage readings (#128), comparing choices and remaining allowance.
  const DEFAULT_STEP_MOVE = { light: { short: 2, weekly: 0.5 }, standard: { short: 6, weekly: 2 }, deep: { short: 14, weekly: 5 } };
  function replay(prompts, { candidates = [], modes = MODES, current = null, allowApi = false, habits = null, now = Date.now() } = {}) {
    const results = {};
    for (const rawMode of modes) {
      const mode = normalizeMode(rawMode) || 'smart';
      const state = candidates.map(candidate => ({
        ...candidate,
        usage: candidate.usage ? {
          ...candidate.usage,
          windows: (candidate.usage.windows || []).map(row => ({ ...row })),
        } : candidate.usage,
      }));
      let active = current, previousAssessment = null, previousText = '', assessmentCalls = 0;
      const choices = [];
      for (const entry of prompts) {
        const item = typeof entry === 'string' ? { text: entry } : entry;
        const attachments = item.attachments || 0;
        let assessment = triage(item.text, { attachments, previous: previousAssessment });
        if (!assessment) {
          if (mode === 'saver') {
            const estimate = classify(item.text, { attachments, context: previousText });
            assessment = { tier: estimate.tier, effort: 'low', reason: estimate.reason, source: 'local' };
          } else {
            assessmentCalls++;
            if (item.assessment) {
              assessment = { ...item.assessment, source: 'agent' };
            } else {
              const estimate = classify(item.text, { attachments, context: previousText });
              const tier = estimate.tier === 'light' ? 'standard' : estimate.tier;
              assessment = { tier, effort: tier === 'deep' ? 'high' : 'medium', reason: estimate.reason, source: 'fallback' };
            }
          }
        }
        const choice = route({ text: item.text, attachments, context: previousText, assessment, mode, candidates: state, current: active, allowApi, habits, now });
        choices.push(choice);
        if (!choice.error) {
          const target = state.find(row => row.provider === choice.provider);
          const selectedRow = (target?.models || []).find(row => modelId(row) === choice.model);
          const actualTier = (selectedRow && modelTier(selectedRow)) || choice.tier || 'standard';
          const effortBoost = ['max', 'xhigh', 'ultra'].includes(choice.effort) ? 1.25 : choice.effort === 'high' ? 1.1 : choice.effort === 'low' ? 0.8 : 1;
          const defaults = DEFAULT_STEP_MOVE[actualTier] || DEFAULT_STEP_MOVE.standard;
          const customSpend = item.spend?.[choice.provider] ?? item.spend;
          for (const win of target?.usage?.windows || []) {
            if (!windowApplies(win, choice.model) || !Number.isFinite(win.usedPercent)) continue;
            const isWeekly = /week|7[- ]?d/i.test(`${win.label || ''} ${win.id || ''}`);
            const delta = typeof customSpend === 'number' ? customSpend
              : typeof customSpend === 'object' && customSpend !== null ? (customSpend[win.id || win.label] ?? (isWeekly ? customSpend.weekly : customSpend.short) ?? (isWeekly ? defaults.weekly : defaults.short) * effortBoost)
              : (isWeekly ? defaults.weekly : defaults.short) * effortBoost;
            win.usedPercent = Math.min(100, Math.round((win.usedPercent + delta) * 100) / 100);
          }
          active = choice.provider;
          previousAssessment = assessment;
          previousText = item.text;
        }
      }
      const remaining = Object.fromEntries(state.map(row => [
        row.provider,
        Object.fromEntries((row.usage?.windows || []).map(win => [win.label || win.id || 'Plan limit', Math.max(0, Math.round((100 - (win.usedPercent ?? 100)) * 100) / 100)])),
      ]));
      results[mode] = { mode, choices, assessmentCalls, remaining };
    }
    return results;
  }

  root.relayRouting = { MODES, POLICY_VERSION, LEGACY_MODES, normalizeMode, modeNames, handoffThresholds, handoffFit, weeklyPacing, planRoom, runCost, classify, triage, dissatisfied, dissatisfiedFloor, modelTier, modelRating, firstChoice, listOrder, takesImages, contextWindowOf, measuredOutcomes, taskNeeds, MODEL_LIST_DATE, route, routeTo, plannedStep, planner, escalate, assessQuota, adaptiveThreshold, quotaText, remainderText, windowApplies, windowSpendability, bindingWindow, replay };
})(typeof window === 'undefined' ? globalThis : window);
