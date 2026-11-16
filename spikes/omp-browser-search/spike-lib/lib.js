// spikes/omp-browser-search/spike-lib/lib.js
// Доверенный хелпер, загружается относительным импортом из bootstrap.js.
// Доказывает: относительный импорт разрешается от каталога скрипта, а не от cwd.
export const SPIKE_LIB_VERSION = "00.1";

// Обезличенный отпечаток строки: длина + сумма кодовых точек по mod 997.
// Не раскрывает содержимое; достаточно для проверки целостности передачи данных.
export function fingerprint(text) {
  const s = String(text);
  let sum = 0;
  for (const ch of s) sum = (sum + ch.codePointAt(0)) % 997;
  return { length: s.length, sum };
}

export function echoData(value) {
  return { roundtrip: value };
}
