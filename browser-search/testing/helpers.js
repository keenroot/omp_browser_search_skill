import { createFacade } from "../src/facade.js";

export function makeClock(start = 1_700_000_000_000) {
  let current = start;
  return {
    now: () => current,
    advance(ms) {
      current += ms;
    },
    set(ms) {
      current = ms;
    },
  };
}

export function hexSequence() {
  let value = 0;
  return () => {
    value += 1;
    return value.toString(16).padStart(16, "0");
  };
}

export function configText(engineMode = "both") {
  return JSON.stringify({ engineMode });
}

export function browserCounter() {
  const browser = {
    calls: 0,
    open() {
      browser.calls += 1;
      return { close() {} };
    },
  };
  return browser;
}

export function engineStub(engine, handler) {
  const stub = {
    engine,
    calls: 0,
    resumeCalls: 0,
    lastContext: null,
    lastResumeContext: null,
    resumeHandler: null,
    async search(context) {
      stub.calls += 1;
      stub.lastContext = context;
      if (context.browser) {
        context.browser.open();
      }
      return handler(context);
    },
    async resume(context) {
      stub.resumeCalls += 1;
      stub.lastResumeContext = context;
      if (context.browser) {
        context.browser.open();
      }
      return stub.resumeHandler(context);
    },
  };
  return stub;
}

export function readerStub(handler) {
  const stub = {
    openCalls: 0,
    resumeCalls: 0,
    lastContext: null,
    lastResumeContext: null,
    resumeHandler: null,
    async open(context) {
      stub.openCalls += 1;
      stub.lastContext = context;
      return handler(context);
    },
    async resume(context) {
      stub.resumeCalls += 1;
      stub.lastResumeContext = context;
      return stub.resumeHandler(context);
    },
  };
  return stub;
}

export function makeFacade(options = {}) {
  const clock = options.clock ?? makeClock();
  const browser = options.browser ?? browserCounter();
  const facade = createFacade({
    configSource: options.configSource ?? (() => configText(options.engineMode ?? "both")),
    engines: options.engines ?? [],
    reader: options.reader ?? null,
    browser,
    clock,
    randomHex: options.randomHex ?? hexSequence(),
  });
  return { facade, clock, browser };
}
