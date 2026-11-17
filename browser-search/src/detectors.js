// Manual-action detection uses DOM structure, never a word from article text.
// A page that merely discusses "captcha", "robot" or "verify" is not a
// challenge. Unrecognised blocked screens are diagnostics, never a click.
export const MANUAL_STATE = Object.freeze({
  NONE: "none",
  CHALLENGE: "challenge",
  CONSENT: "consent",
  LOGIN: "login",
  UNRECOGNIZED: "unrecognized",
});

const INSTRUCTIONS = Object.freeze({
  challenge:
    "Complete the challenge in the visible browser tab, then call resume with the pending operationId.",
  consent:
    "Choose the required consent option in the visible browser tab, then call resume with the pending operationId.",
  login:
    "Sign in in the visible browser tab if the task requires it, then call resume with the pending operationId.",
  unrecognized:
    "The page needs a decision this adapter cannot classify; inspect it and close the task or retry later.",
});

export function detectManualAction(snapshot) {
  const page = snapshot !== null && typeof snapshot === "object" ? snapshot : {};
  const explicitChallenge =
    page.hasChallengeWidget === true ||
    (page.hasChallengeForm === true && page.hasPassword !== true);
  const explicitConsent = page.hasConsentWidget === true;
  const explicitLogin = page.hasLoginForm === true && page.hasPassword === true;

  if (explicitChallenge) {
    return {
      state: MANUAL_STATE.CHALLENGE,
      reason: "explicit_challenge_widget",
      instruction: INSTRUCTIONS.challenge,
      autoActionAllowed: false,
    };
  }
  if (explicitConsent) {
    return {
      state: MANUAL_STATE.CONSENT,
      reason: "explicit_consent_widget",
      instruction: INSTRUCTIONS.consent,
      autoActionAllowed: false,
    };
  }
  if (explicitLogin) {
    return {
      state: MANUAL_STATE.LOGIN,
      reason: "login_form_with_password",
      instruction: INSTRUCTIONS.login,
      autoActionAllowed: false,
    };
  }
  if (page.hasBlockedMarker === true) {
    return {
      state: MANUAL_STATE.UNRECOGNIZED,
      reason: "blocked_page_without_explicit_widget",
      instruction: INSTRUCTIONS.unrecognized,
      autoActionAllowed: false,
    };
  }
  return {
    state: MANUAL_STATE.NONE,
    reason: "no_manual_action_detected",
    instruction: null,
    autoActionAllowed: false,
  };
}

export function isManualPause(state) {
  return (
    state === MANUAL_STATE.CHALLENGE ||
    state === MANUAL_STATE.CONSENT ||
    state === MANUAL_STATE.LOGIN
  );
}
