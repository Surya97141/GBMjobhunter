// The reviewed resume profile shared by the Opportunities planner and the
// Insights globe, kept in memory by ReviewedProfileContext while the dashboard
// is mounted. Nothing here is persisted (no storage, cookies or URL), and
// nothing here talks to the network: these are pure functions so they can be
// unit-tested.
//
// What the state holds:
//   source   - a MINIMAL copy of GET /users/me/resume and GET /users/me: the
//              parsed skills, work experience and education, and the target
//              role and years of experience. Never the raw resume text,
//              contact details, links or the account record.
//   draft    - the user's editable profile, built from `source` by
//              buildAiProfile (contact details and company/school names are
//              already gone) plus free-text achievements.
//   edited   - true once the user changed the draft; a later source load then
//              leaves their edits alone.
//   guidance - the last validated AI plan: { plan, profileUsed, profileSent,
//              providerLabel, origin }. `profileSent` is exactly what was sent,
//              so the page can tell when the draft has changed since.
//   mapApplied - whether the Insights globe shows searches from `guidance`.

import { buildAiProfile, finalizeAiProfile } from './aiProfile.js';

export const INITIAL_REVIEWED_STATE = Object.freeze({
  sourceState: 'idle', // idle | loading | ready | error
  source:      null,
  draft:       null,
  edited:      false,
  guidance:    null,
  mapApplied:  false,
});

// Keeps only the parsed fields the profile rules read.
export function minimalSource({ resume, user } = {}) {
  return {
    resume: resume ? {
      skills:         Array.isArray(resume.skills) ? resume.skills : [],
      workExperience: Array.isArray(resume.workExperience) ? resume.workExperience : [],
      education:      Array.isArray(resume.education) ? resume.education : [],
    } : null,
    user: user ? {
      target_role:         user.target_role ?? null,
      years_of_experience: user.years_of_experience ?? null,
    } : null,
  };
}

export function draftFromSource(source) {
  return { ...buildAiProfile({ resume: source?.resume, user: source?.user }), achievementsText: '' };
}

// The profile the user has reviewed: every rule re-applied to the draft.
export function reviewedFromDraft(draft) {
  if (!draft) return null;
  return finalizeAiProfile({ ...draft, achievements: String(draft.achievementsText ?? '').split('\n') });
}

// True when the parsed resume/profile has nothing to personalize from.
export function sourceIsEmpty(source) {
  return !source?.resume?.skills?.length && !source?.user?.target_role;
}

const DRAFT_FIELDS = new Set(['targetRole', 'yearsOfExperience', 'skills', 'experience', 'education', 'achievementsText']);

export function reviewedProfileReducer(state, action) {
  switch (action.type) {
    case 'sourceLoading':
      return state.sourceState === 'ready' ? state : { ...state, sourceState: 'loading' };
    case 'sourceLoaded': {
      const source = minimalSource(action);
      return {
        ...state,
        sourceState: 'ready',
        source,
        draft: state.edited && state.draft ? state.draft : draftFromSource(source),
      };
    }
    case 'sourceFailed':
      return state.sourceState === 'ready' ? state : { ...state, sourceState: 'error' };
    case 'edit': {
      if (!state.draft) return state;
      // Only known draft fields; anything else in the patch is ignored.
      const patch = Object.fromEntries(Object.entries(action.patch ?? {}).filter(([k]) => DRAFT_FIELDS.has(k)));
      return { ...state, draft: { ...state.draft, ...patch }, edited: true };
    }
    case 'reset':
      return state.source ? { ...state, draft: draftFromSource(state.source), edited: false } : state;
    case 'guidance':
      return {
        ...state,
        guidance: {
          plan:          action.plan,
          profileUsed:   action.profileUsed,
          profileSent:   action.profileSent,
          providerLabel: action.providerLabel ?? null,
          origin:        action.origin === 'insights' ? 'insights' : 'opportunities',
        },
        // A plan requested from the map is shown on the map straight away.
        mapApplied: action.origin === 'insights' ? true : state.mapApplied,
      };
    case 'applyToMap':
      return state.guidance ? { ...state, mapApplied: true } : state;
    case 'removeFromMap':
      return { ...state, mapApplied: false };
    case 'clearGuidance':
      return { ...state, guidance: null, mapApplied: false };
    default:
      return state;
  }
}

export function sameProfile(a, b) {
  return JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
}

// 'none' | 'current' | 'stale': stale when the plan was generated from a
// different profile than the one now reviewed (edited since, or sent from the
// Insights map, which sends fewer fields).
export function guidanceStatus(guidance, profile) {
  if (!guidance) return 'none';
  return sameProfile(guidance.profileSent, profile) ? 'current' : 'stale';
}

// ── Grounding evidence for the plan view ────────────────────────────────────

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function mentionsTerm(text, term) {
  return new RegExp(`(?:^|[^a-z0-9+#])${escapeRe(term.toLowerCase())}(?![a-z0-9+#])`).test(text.toLowerCase());
}

// Past roles from the reviewed profile that mention any of the given skills,
// as "Role (start to end)". Computed locally from what the user sent, so the
// evidence is never model-generated.
export function experienceEvidence(skills, profile) {
  const list = (Array.isArray(skills) ? skills : []).filter(s => typeof s === 'string' && s);
  if (!list.length) return [];
  return (profile?.experience ?? [])
    .filter(e => list.some(s => mentionsTerm(`${e.role ?? ''} ${e.highlights ?? ''}`, s)))
    .map(e => {
      const dates = [e.start, e.end].filter(Boolean).join(' to ');
      return dates ? `${e.role} (${dates})` : e.role;
    })
    .filter(Boolean);
}

const slug = (s) => String(s ?? '').toLowerCase().replace(/[\s_]+/g, '-');

// The rule-based recommendation for the same skill, if the Opportunities API
// returned one; null otherwise. Used to link an AI skill gap to real records.
export function relatedRecommendation(skill, recommendations) {
  const key = slug(skill);
  if (!key) return null;
  return (Array.isArray(recommendations) ? recommendations : []).find(r => slug(r?.skill) === key) ?? null;
}
