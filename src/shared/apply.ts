/** One question on an application form, with the answer the app plans to enter from your profile. */
export type PlannedAnswer = {
  label: string;
  required: boolean;
  /** "text", "long text", "file", "choice" or "multiple choice". */
  kind: string;
  /** The form field's name, which is also its element id on the page (the location field is mapped separately). */
  field: string | null;
  /** The answer, exactly as it would be entered (for a choice, the option's label). Null when there is none. */
  answer: string | null;
  /** Where the answer comes from, e.g. "Contact › Email". */
  source: string | null;
  /**
   * filled: answered from your profile. needs_you: required, but your profile can't answer it.
   * your_call: a consent or attestation only you can give; never filled automatically.
   * optional: optional and left blank.
   */
  status: 'filled' | 'needs_you' | 'your_call' | 'optional';
  /** Why it isn't filled, or what to check. */
  note: string | null;
  /** The choices, for choice questions. */
  options?: string[];
  section: 'questions' | 'location' | 'eeo';
};

/**
 * What happened to one question in the browser window.
 * filled: typed or chosen, and read back. needs_you / your_call: outlined for you. left_for_you: deliberately not
 * touched (the resume upload). optional: optional and blank. failed: the app tried and couldn't, so it's outlined too.
 */
export type FillOutcome = 'filled' | 'needs_you' | 'your_call' | 'left_for_you' | 'optional' | 'failed';
export type FilledQuestion = { label: string; required: boolean; answer: string | null; source: string | null; outcome: FillOutcome; note: string | null };

export type FillResult = {
  jobId: number;
  company: string;
  title: string;
  /** The application page the window opened. */
  url: string;
  questions: FilledQuestion[];
  counts: { filled: number; needsYou: number; yourCall: number; failed: number; leftForYou: number };
  finishedAt: number;
};
