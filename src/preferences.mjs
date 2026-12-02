import { verificationCadence, verificationCadences } from './verification.mjs';
import { contextLimit, validateContextLimit } from './context-rollover.mjs';

const fail = message => { throw Object.assign(new Error(message), { status: 400 }); };
// Graphite is the warm dark that earlier versions called Dark and keeps its saved key, so a saved choice never changes
// meaning; Dark is the near-black palette. System follows the OS between Light and Dark until a choice is saved.
export const appearances = ['system', 'light', 'dark', 'graphite'];
export const appearance = config => appearances.includes(config.appearance) ? config.appearance : 'system';
// view is the layout setup chose for new workspaces: Normal (every panel) or Plan (cards with chat beside them).
export const defaultPreferences = { provider: 'codex', model: null, effort: null, mode: 'edit', billing: 'subscription', view: 'normal' };
// Experimental features (#176): newer parts of Codeshi that can each be turned on or off. Smart results (#190) starts
// off by default; the others start on, so a missing or partial saved value keeps those defaults.
export const experimentalFeatures = ['remote', 'plan', 'review', 'smartResults', 'tasks'];
export const experimentalDefaults = { remote: true, plan: true, review: true, smartResults: false, tasks: true };
export const experimental = config => Object.fromEntries(experimentalFeatures.map(id => [id, typeof config.experimental?.[id] === 'boolean' ? config.experimental[id] : experimentalDefaults[id]]));
export function preferencePatch(input, previous = {}, { languages = ['en'] } = {}) {
  const patch = {};
  // The interface language (#27): System follows the computer, or a language with a catalog.
  if (input.language !== undefined) {
    if (input.language !== 'system' && !languages.includes(input.language)) fail('Choose System or a listed language.');
    patch.language = input.language;
  }
  if (input.contextLimit !== undefined) patch.contextLimit = validateContextLimit(input.contextLimit);
  if (input.verificationCadence !== undefined) {
    if (!verificationCadences.includes(input.verificationCadence)) fail('Choose As needed or Review first for testing.');
    patch.verificationCadence = input.verificationCadence;
  }
  // Suggestions after a run (#106), usage notices included. On unless turned off.
  if (input.suggestions !== undefined) {
    if (typeof input.suggestions !== 'boolean') fail('Turn suggestions on or off.');
    patch.suggestions = input.suggestions;
  }
  if (input.experimental !== undefined) {
    const value = input.experimental;
    if (!value || typeof value !== 'object' || Array.isArray(value) || Object.entries(value).some(([id, on]) => !experimentalFeatures.includes(id) || typeof on !== 'boolean')) fail('Turn each experimental feature on or off.');
    patch.experimental = { ...experimental(previous), ...value };
  }
  if (input.theme !== undefined) {
    if (!appearances.includes(input.theme)) fail('Choose System, Light, Dark or Graphite.');
    patch.appearance = input.theme;
  }
  if (input.defaults !== undefined) {
    const value = input.defaults;
    if (!value || typeof value !== 'object' || Array.isArray(value)) fail('Choose valid assistant defaults.');
    const next = { ...defaultPreferences, ...previous.defaults };
    if (next.view === 'flow') next.view = 'normal';
    for (const key of Object.keys(defaultPreferences)) if (value[key] !== undefined) next[key] = value[key];
    if (!['codex', 'claude', 'gemini'].includes(next.provider) || !['read', 'edit'].includes(next.mode) || !['subscription', 'api'].includes(next.billing)) fail('Choose a supported assistant, access level and billing preference.');
    if (!['normal', 'plan'].includes(next.view)) fail('Choose Normal or Plan.');
    if (next.model !== null && (typeof next.model !== 'string' || !next.model.trim() || next.model.length > 200)) fail('Choose a model or Provider default.');
    if (next.effort !== null && !['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra'].includes(next.effort)) fail('Choose a supported effort or Provider default.');
    patch.defaults = next;
  }
  if (input.onboarding !== undefined) {
    const value = input.onboarding;
    if (!value || typeof value !== 'object' || !Number.isInteger(value.step) || value.step < 0 || value.step > 4) fail('Choose a valid setup step.');
    patch.onboarding = { ...previous.onboarding, step: value.step, dismissed: value.dismissed === true };
    if (value.completed === true) patch.onboarding.completedAt = new Date().toISOString();
  }
  return patch;
}
export function publicPreferences(config, hasProjects, { languages = [], language = 'en' } = {}) {
  const defaults = { ...defaultPreferences, ...config.defaults };
  if (defaults.view === 'flow') defaults.view = 'normal';
  return { defaults, theme: appearance(config), language: config.language || 'system', activeLanguage: language, languages, verificationCadence: verificationCadence(config), contextLimit: contextLimit(config), suggestions: config.suggestions !== false, experimental: experimental(config), onboarding: config.onboarding || { step: 0 }, firstRun: !hasProjects && !config.onboarding?.completedAt && !config.onboarding?.dismissed };
}
