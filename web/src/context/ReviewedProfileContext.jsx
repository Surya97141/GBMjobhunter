import { createContext, useCallback, useContext, useMemo, useReducer } from 'react';
import client from '../api/client';
import {
  INITIAL_REVIEWED_STATE, reviewedProfileReducer, reviewedFromDraft, guidanceStatus,
} from '../utils/reviewedProfile';

// The reviewed resume profile and the last validated AI plan, shared by the
// Opportunities planner and the Insights globe so the user reviews once.
//
// Memory only: mounted inside the dashboard layout next to AiSettingsProvider,
// so it is gone after a reload, a sign-out or leaving the dashboard. It never
// writes to storage, cookies or the URL, and it never calls an AI provider:
// sending stays an explicit action in each feature.

const ReviewedProfileContext = createContext(null);

export function ReviewedProfileProvider({ children }) {
  const [state, dispatch] = useReducer(reviewedProfileReducer, INITIAL_REVIEWED_STATE);

  // A page that already fetched the resume/profile hands it over (no second
  // request). Only the parsed fields are kept; see minimalSource.
  const provideSource = useCallback(({ resume, user }) => {
    dispatch({ type: 'sourceLoaded', resume, user });
  }, []);

  // Reads the existing parsed resume and profile from this app's own API, for
  // a page that has not loaded them yet. It does not upload or parse anything.
  const loadSource = useCallback(async () => {
    dispatch({ type: 'sourceLoading' });
    const [resumeRes, userRes] = await Promise.allSettled([
      client.get('/users/me/resume'),
      client.get('/users/me'),
    ]);
    const resume = resumeRes.status === 'fulfilled' ? resumeRes.value.data?.data?.resume ?? null : null;
    const user   = userRes.status === 'fulfilled' ? userRes.value.data?.data?.user ?? null : null;
    if (!resume && !user) dispatch({ type: 'sourceFailed' });
    else dispatch({ type: 'sourceLoaded', resume, user });
  }, []);

  const value = useMemo(() => {
    const reviewed = reviewedFromDraft(state.draft);
    return {
      ...state,
      reviewed,
      guidanceStatus: guidanceStatus(state.guidance, reviewed),
      provideSource,
      loadSource,
      edit:          (patch) => dispatch({ type: 'edit', patch }),
      reset:         () => dispatch({ type: 'reset' }),
      setGuidance:   (result) => dispatch({ type: 'guidance', ...result }),
      clearGuidance: () => dispatch({ type: 'clearGuidance' }),
      applyToMap:    () => dispatch({ type: 'applyToMap' }),
      removeFromMap: () => dispatch({ type: 'removeFromMap' }),
    };
  }, [state, provideSource, loadSource]);

  return <ReviewedProfileContext.Provider value={value}>{children}</ReviewedProfileContext.Provider>;
}

export function useReviewedProfile() {
  const ctx = useContext(ReviewedProfileContext);
  if (!ctx) throw new Error('useReviewedProfile must be used inside <ReviewedProfileProvider>');
  return ctx;
}
