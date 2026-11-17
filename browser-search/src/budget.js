// Per-task budget. Limits are immutable; counters only grow and are never
// reset by a new operationId, a repeated query or a resume.
export function createBudget(limits) {
  let searchesUsed = 0;
  let opensUsed = 0;
  let textCharsUsed = 0;

  function remainingSearches() {
    return Math.max(0, limits.searchesPerTask - searchesUsed);
  }
  function remainingReads() {
    return Math.max(0, limits.sourceOpenAttemptsPerTask - opensUsed);
  }
  function remainingTextChars() {
    return Math.max(0, limits.returnedTextMaxChars - textCharsUsed);
  }

  function canSearch() {
    return remainingSearches() > 0;
  }
  function canOpenSource() {
    return remainingReads() > 0;
  }

  return {
    snapshot() {
      return {
        remainingSearches: remainingSearches(),
        remainingReads: remainingReads(),
        remainingTextChars: remainingTextChars(),
      };
    },
    usage() {
      return {
        searchesUsed,
        opensUsed,
        textCharsUsed,
        activeTextCharsLimit: limits.returnedTextMaxChars,
      };
    },
    canSearch,
    // Call only when a browser search attempt actually begins.
    consumeSearch() {
      if (!canSearch()) {
        return false;
      }
      searchesUsed += 1;
      return true;
    },
    canOpenSource,
    // Call only when a source-open attempt actually begins (failure counts).
    consumeOpenSource() {
      if (!canOpenSource()) {
        return false;
      }
      opensUsed += 1;
      return true;
    },
    remainingTextChars,
    // Returns how many characters were actually allowed and consumes them.
    consumeText(requested) {
      const allowed = Math.max(0, Math.min(Math.floor(requested), remainingTextChars()));
      textCharsUsed += allowed;
      return allowed;
    },
  };
}

// Milliseconds of browser work still allowed, with the cleanup reserve excluded.
export function remainingWorkMs(activeMs, limits) {
  const totalMs = limits.activeTaskSeconds * 1000;
  const reserveMs = limits.cleanupReserveSeconds * 1000;
  return Math.max(0, totalMs - reserveMs - Math.max(0, activeMs));
}
