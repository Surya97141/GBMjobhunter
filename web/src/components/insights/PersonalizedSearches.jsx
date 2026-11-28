import { useId, useMemo, useReducer, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import client from '../../api/client';
import { useAiSettings } from '../../context/AiSettingsContext';
import { useReviewedProfile } from '../../context/ReviewedProfileContext';
import AiSettingsPanel from '../ai/AiSettingsPanel';
import { aiFailureMessage } from '../../utils/aiFailureMessage';
import { hasEnoughProfile, readPlanResponse, LIMITS } from '../../utils/aiProfile';
import { sourceIsEmpty } from '../../utils/reviewedProfile';
import {
  buildGlobeProfile, describeGlobeProfile, personalizeReducer, INITIAL_PERSONALIZE_STATE, termsFromPlan,
  mapSearchTerms, mapGuidanceStatus,
} from '../../utils/jobSearchLinks';
import styles from './Insights.module.css';

// "Personalize the map": role search terms for the globe, from the SAME
// reviewed profile and AI plan the Opportunities page uses (shared in memory
// by ReviewedProfileContext), so the user reviews once and nothing is uploaded
// again.
//
// - A plan already generated (here or on Opportunities) is shown on the map
//   with one click. Nothing is sent for that.
// - Otherwise the user reviews the shared profile and presses Send. The map
//   sends a smaller profile than Opportunities (target role, years, skills,
//   role titles with dates) through the same validated endpoint,
//   POST /agent/ai/opportunity-plan.
// - If no profile is loaded yet, "Review my resume profile" reads the existing
//   parsed resume from this app's API. Uploading stays on the Profile page.
//
// Nothing is fetched or sent on page load. The provider key stays in
// AiSettingsContext memory; this component never stores or logs it. The page
// builds the job-board links itself; the model never supplies a URL.

export default function PersonalizedSearches() {
  const ai = useAiSettings();
  const shared = useReviewedProfile();
  const id = useId();
  const [state, dispatch] = useReducer(personalizeReducer, INITIAL_PERSONALIZE_STATE);
  const [newSkill, setNewSkill] = useState('');
  const sendingRef = useRef(false);

  const { draft, guidance, mapApplied } = shared;
  const profile  = useMemo(() => (shared.reviewed ? buildGlobeProfile(shared.reviewed) : null), [shared.reviewed]);
  const enough   = profile ? hasEnoughProfile(profile) : false;
  const canSend  = Boolean(ai.aiPayload) && enough && (state.phase === 'reviewing' || state.phase === 'error');
  const terms    = mapSearchTerms(guidance);
  const status   = mapGuidanceStatus(guidance, shared.reviewed);
  const noSource = shared.sourceState === 'error' || (shared.sourceState === 'ready' && sourceIsEmpty(shared.source));

  function startReview() {
    dispatch({ type: 'review' });
    // Only when nothing is loaded yet: read the existing parsed profile.
    if (!draft && shared.sourceState !== 'loading') shared.loadSource();
  }

  async function send() {
    if (!canSend || sendingRef.current) return;
    sendingRef.current = true;
    dispatch({ type: 'send' });
    try {
      const res = await client.post('/agent/ai/opportunity-plan', { ai: ai.aiPayload, profile }, { timeout: 35000 });
      const plan = readPlanResponse(res.data);
      const profileUsed = res.data?.profileUsed ?? profile;
      const result = plan ? termsFromPlan(plan, profileUsed) : { ok: false, message: res.data?.message };
      if (result.ok) {
        shared.setGuidance({
          plan, profileUsed, profileSent: profile,
          providerLabel: res.data?.providerLabel ?? ai.selected.label,
          origin: 'insights',
        });
        dispatch({ type: 'success' });
      } else {
        dispatch({ type: 'failure', message: result.message || 'The AI response could not be used. Try again.' });
      }
    } catch (err) {
      dispatch({ type: 'failure', message: aiFailureMessage(err) });
    } finally {
      sendingRef.current = false;
    }
  }

  function addSkill() {
    const value = newSkill.trim();
    if (!value) return;
    shared.edit({ skills: [...draft.skills, value] });
    setNewSkill('');
  }

  const reviewing = state.phase !== 'idle';
  const origin = guidance?.origin === 'insights' ? 'on this map' : 'on the Opportunities page';

  return (
    <section className={styles.section} aria-labelledby={`${id}-title`}>
      <h2 id={`${id}-title`} className={styles.title}>Personalized job-board searches</h2>
      <p className={styles.hint}>
        Adds labelled markers to the map that open searches on LinkedIn Jobs and Indeed for roles that fit your
        reviewed resume profile. These are <strong>searches, not job listings</strong>: the job board decides what
        each search shows, and this app does not count or compare openings between regions. Nothing is sent to an
        AI provider until you review your profile and press Send.
      </p>

      {!reviewing && guidance && !mapApplied && (
        <div className={styles.reuse}>
          <p className={styles.success}>
            You already have a plan from your reviewed profile, generated {origin} by{' '}
            {guidance.providerLabel ?? 'your AI provider'}.
            {terms.length > 0
              ? <> It suggests searching for <strong>{terms.join(' · ')}</strong>. Showing these on the map sends nothing new.</>
              : ' It has no role suggestions that match your skills, so there is nothing to search for yet.'}
          </p>
          {status === 'stale' && (
            <p className={styles.muted}>Your reviewed profile has changed since this plan was generated. Review and send again to refresh it.</p>
          )}
        </div>
      )}

      {!reviewing && (
        <div className={styles.actions}>
          {guidance && !mapApplied && terms.length > 0 && (
            <button type="button" className={styles.primaryBtn} onClick={shared.applyToMap}>Show my searches on the map</button>
          )}
          <button
            type="button"
            className={guidance && !mapApplied && terms.length > 0 ? styles.secondaryBtn : styles.primaryBtn}
            onClick={startReview}
          >
            {guidance ? 'Review profile and personalize again' : draft ? 'Review my profile and personalize the map' : 'Review my resume profile'}
          </button>
          {mapApplied && (
            <button type="button" className={styles.secondaryBtn} onClick={shared.removeFromMap}>Remove search markers</button>
          )}
        </div>
      )}

      {mapApplied && terms.length > 0 && (
        <p className={styles.success} role="status">
          Showing searches for <strong>{terms.join(' · ')}</strong>, from your reviewed profile and{' '}
          {guidance.providerLabel ?? 'your AI provider'}. Choose a region below the map, or click a green labelled
          marker on the globe.
          {status === 'stale' && ' Your profile has changed since; review and send again to refresh.'}
        </p>
      )}

      {reviewing && (
        <div className={styles.review}>
          <AiSettingsPanel dataSent="only the reviewed fields listed below: target role, years of experience, skills and past role titles with dates," />

          {shared.sourceState === 'loading' && !draft && <p className={styles.muted} role="status">Loading your resume profile…</p>}
          {noSource && !draft && (
            <p className={styles.error} role="alert">
              No parsed resume or target role was found, so there is nothing to review. The skill demand map still
              works. <Link to="/dashboard/profile">Upload or update your resume on the Profile page</Link>, then come back.
            </p>
          )}

          {draft && profile && (
            <>
              <p className={styles.muted}>
                This is the same reviewed profile the Opportunities page uses: changes here apply there too, and are
                kept in memory only.
              </p>
              <label className={styles.field}>
                <span className={styles.fieldLabel}>Target role</span>
                <input
                  className={styles.input}
                  value={draft.targetRole ?? ''}
                  maxLength={LIMITS.targetRole}
                  onChange={e => shared.edit({ targetRole: e.target.value })}
                  placeholder="Not set"
                />
              </label>

              <div className={styles.field}>
                <span className={styles.fieldLabel} id={`${id}-skills`}>Skills from your resume</span>
                {draft.skills.length > 0 ? (
                  <ul className={styles.chips}>
                    {draft.skills.map(skill => (
                      <li key={skill} className={styles.chip}>
                        {skill}
                        <button
                          type="button"
                          className={styles.chipRemove}
                          onClick={() => shared.edit({ skills: draft.skills.filter(x => x !== skill) })}
                          aria-label={`Remove ${skill}`}
                        >
                          ×
                        </button>
                      </li>
                    ))}
                  </ul>
                ) : <p className={styles.muted}>No skills found. Add one below, or update your resume on the Profile page.</p>}
                <div className={styles.addRow}>
                  <input
                    className={styles.input}
                    value={newSkill}
                    maxLength={LIMITS.skillLength}
                    onChange={e => setNewSkill(e.target.value)}
                    onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); addSkill(); } }}
                    placeholder="Add a skill"
                    aria-labelledby={`${id}-skills`}
                  />
                  <button type="button" className={styles.secondaryBtn} onClick={addSkill}>Add</button>
                </div>
              </div>

              {draft.experience.length > 0 && (
                <div className={styles.field}>
                  <span className={styles.fieldLabel}>Past role titles (company names and descriptions are not sent from this map)</span>
                  <ul className={styles.plainList}>
                    {draft.experience.map((exp, i) => (
                      <li key={`${exp.role}-${i}`}>
                        {exp.role || 'Untitled role'}{(exp.start || exp.end) ? ` · ${[exp.start, exp.end].filter(Boolean).join(' to ')}` : ''}{' '}
                        <button
                          type="button"
                          className={styles.linkBtn}
                          onClick={() => shared.edit({ experience: draft.experience.filter((_, j) => j !== i) })}
                        >
                          Remove
                        </button>
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              <div className={styles.preview} data-testid="globe-profile-preview">
                <p className={styles.previewTitle}>
                  Exactly what will be sent to {ai.aiPayload ? ai.selected.label : 'the selected provider'}:
                </p>
                <dl className={styles.previewList}>
                  {describeGlobeProfile(profile).map(({ label, value }) => (
                    <div key={label} className={styles.previewRow}>
                      <dt>{label}</dt>
                      <dd>{String(value)}</dd>
                    </div>
                  ))}
                </dl>
                <details className={styles.details}>
                  <summary>Show the exact request data</summary>
                  <pre className={styles.json}>{JSON.stringify(profile, null, 2)}</pre>
                </details>
                <p className={styles.muted}>
                  Never sent: your name, email, phone, location, links, company and school names, role
                  descriptions, education, achievements, or the raw resume text.
                </p>
              </div>
            </>
          )}

          <div className={styles.actions}>
            <button type="button" className={styles.primaryBtn} onClick={send} disabled={!canSend}>
              {state.phase === 'sending' ? 'Personalizing…' : `Send to ${ai.aiPayload ? ai.selected.label : 'AI'} and personalize`}
            </button>
            <button type="button" className={styles.secondaryBtn} onClick={() => dispatch({ type: 'cancel' })} disabled={state.phase === 'sending'}>
              Cancel
            </button>
          </div>

          {!ai.aiPayload && (
            <p className={styles.muted} role="status">
              No AI provider is available yet. Choose the shared demo key or enter your own key above to personalize
              the map. The skill demand map works without AI.
            </p>
          )}
          {draft && !enough && (
            <p className={styles.muted}>Add at least one skill or a target role first.</p>
          )}
          {state.phase === 'sending' && (
            <p className={styles.muted} role="status">Asking {ai.selected.label} for role search terms. This can take up to 30 seconds.</p>
          )}
          {state.phase === 'error' && (
            <p className={styles.error} role="alert">
              {state.message} The skill demand map still works without AI
              {mapApplied && terms.length ? ', and your current search markers are kept' : ''}.
            </p>
          )}
        </div>
      )}
    </section>
  );
}
