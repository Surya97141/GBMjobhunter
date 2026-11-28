import { useEffect, useId, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import client from '../../api/client';
import { useAiSettings } from '../../context/AiSettingsContext';
import { useReviewedProfile } from '../../context/ReviewedProfileContext';
import { aiFailureMessage } from '../../utils/aiFailureMessage';
import {
  hasEnoughProfile, describeProfile, validateQuestion,
  curatedResourcesFor, readPlanResponse, readFollowupResponse, LIMITS, QUESTION_MAX,
} from '../../utils/aiProfile';
import { experienceEvidence, relatedRecommendation, sourceIsEmpty } from '../../utils/reviewedProfile';
import styles from './OpportunityPlanner.module.css';

// "Generate personalized opportunities": the one place on this page where the
// selected AI provider does the main work.
//
// Nothing is sent on page load or resume upload. The flow is:
//   1. the user opens the review step, which builds a compact profile from the
//      parsed resume and profile (aiProfile.js: no contact details, no raw text)
//   2. they edit it and see exactly which fields will be sent
//   3. they press Send; the server re-applies the same rules and validates the
//      model's output
//   4. optionally, they ask a bounded follow-up about that guidance.
// Role families are suggestions of kinds of roles, never job openings: this
// app has no live job-listing source.
//
// The draft and the last plan live in ReviewedProfileContext (memory only), so
// the Insights globe can reuse the same review and plan without sending again.

const FOLLOWUP_COOLDOWN_MS = 5000;

function SkillChips({ skills, onRemove }) {
  return (
    <ul className={styles.chips}>
      {skills.map(skill => (
        <li key={skill} className={styles.chip}>
          {skill}
          <button type="button" className={styles.chipRemove} onClick={() => onRemove(skill)} aria-label={`Remove ${skill}`}>×</button>
        </li>
      ))}
    </ul>
  );
}

function ReviewForm({ draft, onEdit, onReset }) {
  const id = useId();
  const [newSkill, setNewSkill] = useState('');

  const update = onEdit;
  const addSkill = () => {
    const value = newSkill.trim();
    if (!value) return;
    update({ skills: [...draft.skills, value] });
    setNewSkill('');
  };

  return (
    <div className={styles.review}>
      <div className={styles.row}>
        <label className={styles.field}>
          <span className={styles.fieldLabel}>Target role</span>
          <input
            className={styles.input}
            value={draft.targetRole ?? ''}
            maxLength={LIMITS.targetRole}
            onChange={e => update({ targetRole: e.target.value })}
            placeholder="Not set"
          />
        </label>
        <label className={`${styles.field} ${styles.narrow}`}>
          <span className={styles.fieldLabel}>Years of experience</span>
          <input
            className={styles.input}
            type="number" min="0" max="60"
            value={draft.yearsOfExperience ?? ''}
            onChange={e => update({ yearsOfExperience: e.target.value === '' ? null : e.target.value })}
            placeholder="Not set"
          />
        </label>
      </div>

      <div className={styles.field}>
        <span className={styles.fieldLabel} id={`${id}-skills`}>Skills</span>
        {draft.skills.length > 0
          ? <SkillChips skills={draft.skills} onRemove={s => update({ skills: draft.skills.filter(x => x !== s) })} />
          : <p className={styles.muted}>No skills yet.</p>}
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

      <div className={styles.field}>
        <span className={styles.fieldLabel}>Relevant experience (role, dates and a short highlight; company names are left out)</span>
        {draft.experience.length === 0 && <p className={styles.muted}>None selected from your resume.</p>}
        {draft.experience.map((exp, i) => (
          <div key={i} className={styles.expCard}>
            <div className={styles.expTop}>
              <strong>{exp.role || 'Untitled role'}</strong>
              {(exp.start || exp.end) && <span className={styles.muted}> · {[exp.start, exp.end].filter(Boolean).join(' to ')}</span>}
              <button
                type="button"
                className={styles.linkBtn}
                onClick={() => update({ experience: draft.experience.filter((_, j) => j !== i) })}
              >
                Remove
              </button>
            </div>
            <textarea
              className={styles.textarea}
              rows={2}
              maxLength={LIMITS.highlight}
              value={exp.highlights}
              aria-label={`Highlight for ${exp.role || 'this role'}`}
              onChange={e => update({
                experience: draft.experience.map((x, j) => (j === i ? { ...x, highlights: e.target.value } : x)),
              })}
            />
          </div>
        ))}
      </div>

      <div className={styles.field}>
        <span className={styles.fieldLabel}>Education (degree and year; school names are left out)</span>
        {draft.education.length === 0 && <p className={styles.muted}>None found in your resume.</p>}
        <ul className={styles.plainList}>
          {draft.education.map((ed, i) => (
            <li key={i}>
              {ed.degree}{ed.year ? ` (${ed.year})` : ''}{' '}
              <button
                type="button"
                className={styles.linkBtn}
                onClick={() => update({ education: draft.education.filter((_, j) => j !== i) })}
              >
                Remove
              </button>
            </li>
          ))}
        </ul>
      </div>

      <label className={styles.field}>
        <span className={styles.fieldLabel}>
          Achievements (optional, one per line, up to {LIMITS.achievements}). Your resume parser does not extract these, so only what you type here is sent.
        </span>
        <textarea
          className={styles.textarea}
          rows={3}
          value={draft.achievementsText}
          onChange={e => update({ achievementsText: e.target.value })}
          placeholder="e.g. Won a college hackathon with a React app"
        />
      </label>

      <button type="button" className={styles.linkBtn} onClick={onReset}>Reset to my resume data</button>
    </div>
  );
}

function Preview({ profile, providerLabel }) {
  return (
    <div className={styles.preview}>
      <p className={styles.previewTitle}>
        Exactly what will be sent to {providerLabel}:
      </p>
      <dl className={styles.previewList}>
        {describeProfile(profile).map(({ label, value }) => (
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
        Never sent: your name, email, phone, location, links, company and school names, or the raw resume text.
      </p>
    </div>
  );
}

function PlanView({ plan, providerLabel, curated, profileUsed }) {
  return (
    <div className={styles.output}>
      <p className={styles.aiLabel}>
        AI-generated by {providerLabel} from the profile above. It can be wrong; check it against your own experience.
      </p>
      {plan.summary && <p className={styles.summary}>{plan.summary}</p>}

      {plan.roleFamilies.length > 0 && (
        <section>
          <h3 className={styles.outputTitle}>Role families to explore</h3>
          <p className={styles.notice}>
            These are suggestions of kinds of roles, not job openings. This app has no live job listings,
            so nothing here means a role is open or accepting applications.
          </p>
          <ul className={styles.cardList}>
            {plan.roleFamilies.map(r => {
              const seenIn = experienceEvidence(r.matchingSkills, profileUsed);
              return (
                <li key={r.name} className={styles.card}>
                  <div className={styles.cardTop}>
                    <strong>{r.name}</strong>
                    <span className={styles.tag}>Suggestion, not a vacancy</span>
                  </div>
                  <p>{r.why}</p>
                  <p className={styles.evidence}>Fits your skills: {r.matchingSkills.join(', ')}</p>
                  {seenIn.length > 0 && (
                    <p className={styles.evidence}>Used in your experience: {seenIn.join('; ')}</p>
                  )}
                </li>
              );
            })}
          </ul>
        </section>
      )}

      {plan.skillGaps.length > 0 && (
        <section>
          <h3 className={styles.outputTitle}>Skill gaps</h3>
          <ul className={styles.cardList}>
            {plan.skillGaps.map(g => {
              const res = curatedResourcesFor(g.skill, curated);
              const ruleBased = relatedRecommendation(g.skill, curated.recommendations);
              return (
                <li key={g.skill} className={styles.card}>
                  <div className={styles.cardTop}>
                    <strong>{g.skill}</strong>
                    {ruleBased && <span className={styles.tagRule}>Also in the rule-based suggestions</span>}
                  </div>
                  <p>{g.why}</p>
                  <p className={styles.evidence}>Evidence from your profile: {g.evidence.join(', ')}</p>
                  {(res.courses.length > 0 || res.communities.length > 0) && (
                    <div className={styles.curated}>
                      <span className={styles.curatedLabel}>From our curated list:</span>
                      <ul className={styles.plainList}>
                        {res.courses.map(c => (
                          <li key={c.url}>
                            <a href={c.url} target="_blank" rel="noopener noreferrer">{c.title}</a>
                            {c.platform && <span className={styles.muted}> · {c.platform}</span>}
                          </li>
                        ))}
                        {res.communities.map(c => (
                          <li key={c.joinUrl}>
                            <a href={c.joinUrl} target="_blank" rel="noopener noreferrer">{c.name}</a>
                            <span className={styles.muted}> · community</span>
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        </section>
      )}

      {plan.nextSteps.length > 0 && (
        <section>
          <h3 className={styles.outputTitle}>Next steps, most important first</h3>
          <ol className={styles.steps}>
            {plan.nextSteps.map(s => (
              <li key={s.priority}>
                {s.action}
                {s.relatedSkill && <span className={styles.muted}> ({s.relatedSkill})</span>}
              </li>
            ))}
          </ol>
        </section>
      )}
    </div>
  );
}

function FollowUp({ profile, plan }) {
  const ai = useAiSettings();
  const id = useId();
  const [question, setQuestion] = useState('');
  const [state, setState] = useState('idle'); // idle | loading | done | error
  const [reply, setReply] = useState(null);
  const [msg, setMsg] = useState('');
  const [coolingDown, setCoolingDown] = useState(false);
  const timer = useRef(null);

  useEffect(() => () => clearTimeout(timer.current), []);

  const check = validateQuestion(question);
  const tooLong = question.trim().length > QUESTION_MAX;

  async function ask(e) {
    e.preventDefault();
    if (!check.ok || !ai.aiPayload || state === 'loading' || coolingDown) return;
    setState('loading');
    setMsg('');
    try {
      const res = await client.post('/agent/ai/opportunity-followup', {
        ai: ai.aiPayload, profile, plan, question: check.question,
      }, { timeout: 35000 });
      const parsed = readFollowupResponse(res.data);
      if (parsed) {
        setReply(parsed);
        setState('done');
      } else {
        setMsg(res.data?.message || 'The AI response could not be used. Try again.');
        setState('error');
      }
    } catch (err) {
      setMsg(aiFailureMessage(err));
      setState('error');
    } finally {
      setCoolingDown(true);
      timer.current = setTimeout(() => setCoolingDown(false), FOLLOWUP_COOLDOWN_MS);
    }
  }

  return (
    <form className={styles.followup} onSubmit={ask}>
      <label htmlFor={`${id}-q`} className={styles.fieldLabel}>
        Ask a follow-up (optional). Answers use only the profile and guidance above.
      </label>
      <textarea
        id={`${id}-q`}
        className={styles.textarea}
        rows={2}
        value={question}
        maxLength={QUESTION_MAX + 50}
        onChange={e => setQuestion(e.target.value)}
        placeholder="e.g. Which skill gap should I start with, and why?"
        aria-describedby={`${id}-count`}
      />
      <div className={styles.followupBar}>
        <span id={`${id}-count`} className={tooLong ? styles.over : styles.muted}>
          {question.trim().length}/{QUESTION_MAX}
        </span>
        <button
          type="submit"
          className={styles.primaryBtn}
          disabled={!check.ok || !ai.aiPayload || state === 'loading' || coolingDown}
        >
          {state === 'loading' ? 'Asking…' : 'Ask'}
        </button>
      </div>
      {tooLong && <p className={styles.error} role="alert">{check.message}</p>}
      {state === 'error' && <p className={styles.error} role="alert">{msg}</p>}
      {state === 'done' && reply && (
        <div className={styles.answer} aria-live="polite">
          <p className={styles.aiLabel}>AI-generated answer. It can be wrong.</p>
          <p>{reply.answer}</p>
          {reply.outOfScope && (
            <p className={styles.muted}>This question needs information the app does not have, such as live openings.</p>
          )}
        </div>
      )}
    </form>
  );
}

export default function OpportunityPlanner({ recommendations, communities }) {
  const ai = useAiSettings();
  const shared = useReviewedProfile();
  const [open,   setOpen]   = useState(false);
  const [state,  setState]  = useState('idle'); // idle | loading | error (the plan itself is shared)
  const [msg,    setMsg]    = useState('');
  const outputRef = useRef(null);

  const { draft, reviewed: profile, guidance } = shared;
  const enough  = profile ? hasEnoughProfile(profile) : false;
  const canSend = Boolean(ai.aiPayload) && enough && state !== 'loading';

  async function generate() {
    if (!canSend) return;
    setState('loading');
    setMsg('');
    try {
      const res = await client.post('/agent/ai/opportunity-plan', { ai: ai.aiPayload, profile }, { timeout: 35000 });
      const plan = readPlanResponse(res.data);
      if (plan) {
        shared.setGuidance({
          plan,
          profileUsed:   res.data.profileUsed ?? profile,
          profileSent:   profile,
          providerLabel: res.data.providerLabel ?? ai.selected.label,
          origin:        'opportunities',
        });
        setState('idle');
        setOpen(false);
        setTimeout(() => outputRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' }), 50);
      } else {
        setMsg(res.data?.message || 'The AI response could not be used. Try again.');
        setState('error');
      }
    } catch (err) {
      setMsg(aiFailureMessage(err));
      setState('error');
    }
  }

  const noSource = shared.sourceState === 'ready' && sourceIsEmpty(shared.source);

  return (
    <section className={styles.section} aria-labelledby="planner-title">
      <div className={styles.titleRow}>
        <h2 id="planner-title" className={styles.title}>Your personalized skill plan</h2>
        <span className={styles.aiTag}>AI · uses your resume</span>
      </div>
      <p className={styles.hint}>
        Your selected AI provider reads the profile you review (skills, experience, target role) and suggests role
        families that fit, why they fit, the skill gaps between you and them, and prioritized next steps. Nothing is
        sent until you press Send. Without AI, the rule-based suggestions below still work.
      </p>

      {!draft && shared.sourceState !== 'error' && !noSource && (
        <p className={styles.muted} role="status">Loading your resume profile…</p>
      )}
      {(shared.sourceState === 'error' || noSource) && (
        <p className={styles.muted}>
          No parsed resume or target role was found, so there is nothing to personalize from yet.{' '}
          <Link to="/dashboard/profile">Upload or update your resume on the Profile page</Link>, then come back.
        </p>
      )}

      {draft && !open && (
        <div className={styles.actions}>
          <button type="button" className={styles.primaryBtn} onClick={() => setOpen(true)}>
            {guidance ? 'Review profile and generate again' : 'Review profile and generate my plan'}
          </button>
        </div>
      )}

      {draft && open && profile && (
        <>
          <p className={styles.muted}>
            This review is shared with the Insights map: changes here apply there too, and are kept in memory only.
          </p>
          <ReviewForm draft={draft} onEdit={shared.edit} onReset={shared.reset} />
          <Preview profile={profile} providerLabel={ai.aiPayload ? ai.selected.label : 'the selected provider'} />

          <div className={styles.actions}>
            <button type="button" className={styles.primaryBtn} onClick={generate} disabled={!canSend}>
              {state === 'loading'
                ? 'Generating…'
                : `Send to ${ai.aiPayload ? ai.selected.label : 'AI'} and generate`}
            </button>
            <button type="button" className={styles.secondaryBtn} onClick={() => setOpen(false)} disabled={state === 'loading'}>
              Cancel
            </button>
          </div>
          {!ai.aiPayload && (
            <p className={styles.muted} role="status">
              No AI provider is available. Choose the shared demo key or enter your own key above, or use the
              rule-based suggestions below, which need no AI.
            </p>
          )}
          {!enough && (
            <p className={styles.muted}>Add at least one skill or a target role first.</p>
          )}
          {state === 'loading' && <p className={styles.muted} role="status">Generating guidance. This can take up to 30 seconds.</p>}
          {state === 'error' && <p className={styles.error} role="alert">{msg} The rule-based suggestions below still work without AI.</p>}
        </>
      )}

      {guidance && (
        <div ref={outputRef}>
          {shared.guidanceStatus === 'stale' && (
            <p className={styles.notice}>
              {guidance.origin === 'insights'
                ? 'This plan was generated from the Insights map, which sends only your target role, skills and role titles.'
                : 'Your reviewed profile has changed since this plan was generated.'}{' '}
              Review and send again to refresh it.
            </p>
          )}
          <PlanView
            plan={guidance.plan}
            providerLabel={guidance.providerLabel}
            profileUsed={guidance.profileUsed}
            curated={{ recommendations, communities }}
          />
          <FollowUp profile={guidance.profileUsed} plan={guidance.plan} />
        </div>
      )}
    </section>
  );
}
