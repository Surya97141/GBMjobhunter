// The reviewed resume profile shared by Opportunities and the Insights globe,
// the personalized plan view, and the route key that keeps the dashboard (and
// that shared memory) mounted across navigation.
// Run: node --test tests/sharedProfile.test.js

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  INITIAL_REVIEWED_STATE, reviewedProfileReducer, minimalSource, draftFromSource, reviewedFromDraft,
  guidanceStatus, experienceEvidence, relatedRecommendation, sourceIsEmpty,
} from '../src/utils/reviewedProfile.js';
import { buildGlobeProfile, mapSearchTerms } from '../src/utils/jobSearchLinks.js';
import { routeTransitionKey } from '../src/utils/routeKey.js';

const read = (rel) => readFileSync(new URL(rel, import.meta.url), 'utf8');
const code = (src) => src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');

const RESUME = {
  rawText: 'FULL RAW RESUME TEXT', email: 'asha@example.com', phone: '+91 98765 43210', name: 'Asha Rao',
  skills: ['react', 'Node.js', 'CSS'],
  workExperience: [
    { role: 'Frontend Intern', company: 'Acme Corp', startDate: '2023', endDate: '2024', description: 'Built React dashboards' },
    { role: 'Support Engineer', company: 'Help Inc', startDate: '2021', endDate: '2022', description: 'Node.js tooling for tickets' },
  ],
  education: [{ degree: 'B.Tech', school: 'Some University', year: 2024 }],
};
const USER = { id: 7, email: 'asha@example.com', full_name: 'Asha Rao', target_role: 'Frontend Developer', years_of_experience: 1, password_hash: 'x' };

const loaded = () => reviewedProfileReducer(INITIAL_REVIEWED_STATE, { type: 'sourceLoaded', resume: RESUME, user: USER });

// ── Shared reviewed profile ──────────────────────────────────────────────────

test('shared source keeps only parsed fields: no raw text, contact details or account record', () => {
  const state = loaded();
  assert.deepEqual(Object.keys(state.source.resume).sort(), ['education', 'skills', 'workExperience']);
  assert.deepEqual(state.source.user, { target_role: 'Frontend Developer', years_of_experience: 1 });
  const kept = JSON.stringify(state.source);
  for (const s of ['FULL RAW RESUME TEXT', 'asha@example.com', '98765', 'Asha Rao', 'password_hash']) {
    assert.ok(!kept.includes(s), `"${s}" must not be kept in memory`);
  }
  assert.deepEqual(minimalSource({}), { resume: null, user: null });
});

test('shared draft and reviewed profile carry no contact details or company/school names', () => {
  const reviewed = reviewedFromDraft(loaded().draft);
  assert.equal(reviewed.targetRole, 'Frontend Developer');
  assert.deepEqual(reviewed.skills, ['React', 'Node.js', 'CSS']);
  const sent = JSON.stringify(reviewed);
  for (const s of ['Acme', 'Help Inc', 'Some University', 'asha@example.com', 'Asha']) assert.ok(!sent.includes(s), s);
});

test('edits made on one page survive a later source load from another page', () => {
  let state = loaded();
  state = reviewedProfileReducer(state, { type: 'edit', patch: { targetRole: 'Full-stack Developer', skills: ['React'] } });
  assert.equal(state.edited, true);
  // e.g. the Opportunities page loads again after editing on Insights
  state = reviewedProfileReducer(state, { type: 'sourceLoaded', resume: RESUME, user: USER });
  assert.equal(state.draft.targetRole, 'Full-stack Developer');
  assert.deepEqual(state.draft.skills, ['React']);
  state = reviewedProfileReducer(state, { type: 'reset' });
  assert.equal(state.draft.targetRole, 'Frontend Developer');
  assert.equal(state.edited, false);
});

test('edit ignores unknown fields, so nothing extra can ride along in the draft', () => {
  const state = reviewedProfileReducer(loaded(), { type: 'edit', patch: { email: 'x@y.z', rawText: 'raw', apiKey: 'sk-1', targetRole: 'Dev' } });
  assert.equal(state.draft.targetRole, 'Dev');
  assert.ok(!('email' in state.draft) && !('rawText' in state.draft) && !('apiKey' in state.draft));
  assert.equal(reviewedProfileReducer(INITIAL_REVIEWED_STATE, { type: 'edit', patch: { targetRole: 'x' } }), INITIAL_REVIEWED_STATE);
});

test('source loading and failure states', () => {
  let state = reviewedProfileReducer(INITIAL_REVIEWED_STATE, { type: 'sourceLoading' });
  assert.equal(state.sourceState, 'loading');
  state = reviewedProfileReducer(state, { type: 'sourceFailed' });
  assert.equal(state.sourceState, 'error');
  const ready = loaded();
  assert.equal(reviewedProfileReducer(ready, { type: 'sourceFailed' }), ready, 'a later failure keeps loaded data');
  assert.equal(reviewedProfileReducer(ready, { type: 'sourceLoading' }), ready);
  assert.equal(sourceIsEmpty(minimalSource({ resume: { skills: [] }, user: { target_role: null } })), true);
  assert.equal(sourceIsEmpty(ready.source), false);
});

test('a plan generated on Opportunities is reused on the map only after an explicit apply', () => {
  const reviewed = reviewedFromDraft(loaded().draft);
  const plan = { roleFamilies: [{ name: 'Frontend engineering', matchingSkills: ['React'] }], skillGaps: [], nextSteps: [] };
  let state = reviewedProfileReducer(loaded(), {
    type: 'guidance', plan, profileUsed: reviewed, profileSent: reviewed, providerLabel: 'Groq', origin: 'opportunities',
  });
  assert.equal(state.mapApplied, false, 'not shown on the map until the user asks');
  assert.equal(guidanceStatus(state.guidance, reviewed), 'current');
  state = reviewedProfileReducer(state, { type: 'applyToMap' });
  assert.equal(state.mapApplied, true);
  assert.deepEqual(mapSearchTerms(state.guidance), ['Frontend Developer', 'Frontend engineering']);
  state = reviewedProfileReducer(state, { type: 'removeFromMap' });
  assert.equal(state.mapApplied, false);
  assert.equal(reviewedProfileReducer(INITIAL_REVIEWED_STATE, { type: 'applyToMap' }).mapApplied, false, 'nothing to apply');
});

test('a plan requested from the map is shown there and marked as from the smaller profile', () => {
  const reviewed = reviewedFromDraft(loaded().draft);
  const sent = buildGlobeProfile(reviewed);
  const state = reviewedProfileReducer(loaded(), {
    type: 'guidance', plan: { roleFamilies: [], skillGaps: [], nextSteps: [] }, profileUsed: sent, profileSent: sent, origin: 'insights',
  });
  assert.equal(state.mapApplied, true);
  assert.equal(state.guidance.origin, 'insights');
  assert.equal(guidanceStatus(state.guidance, reviewed), 'stale', 'Opportunities asks to refresh with the full profile');
  assert.equal(reviewedProfileReducer(state, { type: 'clearGuidance' }).guidance, null);
});

test('editing the reviewed profile marks an existing plan as stale', () => {
  const draft = draftFromSource(loaded().source);
  const before = reviewedFromDraft(draft);
  const guidance = { profileSent: before };
  assert.equal(guidanceStatus(guidance, before), 'current');
  assert.equal(guidanceStatus(guidance, reviewedFromDraft({ ...draft, skills: ['React'] })), 'stale');
  assert.equal(guidanceStatus(null, before), 'none');
});

// ── Personalized recommendations ─────────────────────────────────────────────

test('fit evidence comes from the reviewed experience, never from the model', () => {
  const reviewed = reviewedFromDraft(loaded().draft);
  assert.deepEqual(experienceEvidence(['React'], reviewed), ['Frontend Intern (2023 to 2024)']);
  assert.deepEqual(experienceEvidence(['Node.js', 'CSS'], reviewed), ['Support Engineer (2021 to 2022)']);
  assert.deepEqual(experienceEvidence(['Go'], { experience: [{ role: 'Barista', highlights: 'good coffee' }] }), [],
    'whole-term match: "Go" is not in "good"');
  assert.deepEqual(experienceEvidence([], reviewed), []);
  assert.deepEqual(experienceEvidence(['React'], null), []);
});

test('an AI skill gap links to a rule-based record only when one really exists', () => {
  const recs = [{ skill: 'TypeScript', courses: [] }, { skill: 'Machine Learning' }];
  assert.equal(relatedRecommendation('typescript', recs).skill, 'TypeScript');
  assert.equal(relatedRecommendation('machine learning', recs).skill, 'Machine Learning');
  assert.equal(relatedRecommendation('Kubernetes', recs), null);
  assert.equal(relatedRecommendation('', recs), null);
  assert.equal(relatedRecommendation('TypeScript', undefined), null);
});

const planner = read('../src/components/opportunities/OpportunityPlanner.jsx');
const page    = read('../src/pages/OpportunitiesPage.jsx');

test('Opportunities: the personalized plan is the primary area and AI output is labelled', () => {
  assert.ok(page.indexOf('<OpportunityPlanner') < page.indexOf('Rule-based skill suggestions'), 'plan first');
  assert.match(planner, /Your personalized skill plan/);
  assert.match(planner, /AI · uses your resume/);
  assert.match(planner, /AI-generated by \{providerLabel\}/);
  assert.match(planner, /Suggestion, not a vacancy/);
  assert.match(planner, /Fits your skills:/);
  assert.match(planner, /Used in your experience:/);
  assert.match(planner, /experienceEvidence\(r\.matchingSkills, profileUsed\)/);
});

test('Opportunities: rule-based suggestions stay available and are labelled as no-AI', () => {
  assert.match(page, /Rule-based skill suggestions<\/h2>\s*<span className=\{styles\.ruleTag\}>No AI<\/span>/);
  assert.match(page, /recommendations\.map\(rec => \(\s*<SkillCard/, 'renders without any AI state');
  assert.match(planner, /use the\s+rule-based suggestions below, which need no AI/);
  assert.match(planner, /The rule-based suggestions below still work without AI/);
});

test('Opportunities: plan uses the shared review and only sends on an explicit click', () => {
  assert.match(planner, /const \{ draft, reviewed: profile, guidance \} = shared;/);
  assert.match(planner, /<ReviewForm draft=\{draft\} onEdit=\{shared\.edit\} onReset=\{shared\.reset\} \/>/);
  assert.match(planner, /onClick=\{generate\} disabled=\{!canSend\}/);
  assert.match(planner, /const canSend = Boolean\(ai\.aiPayload\) && enough && state !== 'loading';/);
  assert.match(planner, /shared\.setGuidance\(\{[\s\S]*?profileSent:\s+profile,/);
  for (const effect of planner.match(/useEffect\(\(\) => \{[\s\S]*?\}, \[[^\]]*\]\)/g) ?? []) {
    assert.ok(!effect.includes('client.'), 'no network call inside an effect');
  }
});

test('Opportunities: no invented records or links in the plan view', () => {
  const view = code(planner);
  // Every href in the planner comes from curatedResourcesFor (records the API returned).
  for (const href of view.match(/href=\{[^}]+\}/g) ?? []) {
    assert.match(href, /href=\{c\.(url|joinUrl)\}/, href);
  }
  assert.match(planner, /const res = curatedResourcesFor\(g\.skill, curated\);/);
});

// ── Shared memory, consent and the route key ─────────────────────────────────

const context = read('../src/context/ReviewedProfileContext.jsx');
const layout  = read('../src/components/dashboard/DashboardLayout.jsx');
const app     = read('../src/App.jsx');

test('the shared profile lives in memory inside the dashboard layout and never calls AI', () => {
  assert.match(layout, /<AiSettingsProvider>\s*<ReviewedProfileProvider>/);
  assert.ok(!/localStorage|sessionStorage|document\.cookie|history\.|location\.(search|hash)/.test(code(context)));
  assert.ok(!/client\.post|\/agent\//.test(code(context)), 'no AI request from the shared state');
  assert.ok(!/useEffect/.test(context), 'nothing loads automatically');
  assert.match(context, /client\.get\('\/users\/me\/resume'\)/, 'reads the existing parsed resume');
  assert.ok(!/FormData|upload/i.test(code(context)), 'no upload logic');
});

test('route key keeps /dashboard/* pages under one mounted layout', () => {
  assert.equal(routeTransitionKey('/dashboard/opportunities'), '/dashboard');
  assert.equal(routeTransitionKey('/dashboard/insights'), '/dashboard');
  assert.equal(routeTransitionKey('/dashboard'), '/dashboard');
  assert.equal(routeTransitionKey('/login'), '/login');
  assert.equal(routeTransitionKey('/'), '/');
  assert.equal(routeTransitionKey(''), '/');
  assert.match(app, /<Routes location=\{location\} key=\{topSegment\}>/);
  assert.match(app, /const topSegment = routeTransitionKey\(location\.pathname\);/);
});
