// spikes/omp-browser-search/bootstrap.js
// Минимальный проверенный bootstrap: загружается через %load, разрешает
// относительный импорт ./spike-lib/lib.js от своего каталога и публикует facade.
// В целевом скиле путь будет разрешаться относительно установленного skill,
// а не cwd пользователя; здесь это проверяется загрузкой копии вне cwd.
import { SPIKE_LIB_VERSION, fingerprint, echoData } from "./spike-lib/lib.js";

globalThis.__spike = {
  libVersion: SPIKE_LIB_VERSION,
  fingerprint,
  echoData,
  schemaVersion: 1,
};

print(JSON.stringify({ ok: true, lib: SPIKE_LIB_VERSION }));
