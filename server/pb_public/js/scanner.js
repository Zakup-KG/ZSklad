// Сканер штрихкодов USB или Bluetooth работает как клавиатура: очень быстро набирает код и обычно жмёт Enter.
// Отличаем его от человека по скорости, поэтому сканировать можно в любой момент, где бы ни стоял курсор.
const GAP = 80; // мс между символами; человек так быстро подряд не печатает
let target = null; // какой экран сейчас принимает коды

// Экран принимает коды, пока его element на странице.
export function onScan(element, handler) {
  target = { element, handler };
}

let audio;
export function beep(ok = true) {
  try {
    audio ||= new AudioContext();
    const sound = audio.createOscillator(), volume = audio.createGain();
    sound.frequency.value = ok ? 1200 : 300;
    volume.gain.value = 0.08;
    sound.connect(volume).connect(audio.destination);
    sound.start();
    sound.stop(audio.currentTime + (ok ? 0.08 : 0.3));
  } catch { /* без звука */ }
}

// Символ не зависит от раскладки: при русской раскладке буквы кода приходят кириллицей.
function symbol(e) {
  if (e.ctrlKey || e.altKey || e.metaKey) return "";
  if (/^[0-9A-Za-z.-]$/.test(e.key)) return e.key;
  const m = /^(?:Digit|Numpad)([0-9])$|^Key([A-Z])$/.exec(e.code);
  return m ? m[1] || m[2] : "";
}

let buffer = "", last = 0, origin = null, timer, finished = 0;
function reset() {
  buffer = "";
  origin = null;
  clearTimeout(timer);
}

function finish() {
  const code = buffer, from = origin;
  reset();
  finished = performance.now();
  const field = from?.element.matches("[data-barcode]") ? from.element
    : document.querySelector("dialog[open] [data-barcode]");
  // Код набрался в поле, где стоял курсор (например, «Количество»): возвращаем, что там было.
  if (from?.element.isConnected && from.element !== field) {
    from.element.value = from.value;
    from.element.dispatchEvent(new Event(from.element.tagName === "SELECT" ? "change" : "input", { bubbles: true }));
  }
  if (field) {
    field.value = code;
    field.dispatchEvent(new Event("input", { bubbles: true }));
    beep();
  } else if (document.querySelector("dialog[open]")) beep(false);
  else if (target?.element.isConnected) target.handler(code);
}

document.addEventListener("keydown", (e) => {
  const now = performance.now();
  if (now - last > GAP || e.repeat) reset();
  if (e.key === "Enter" || e.key === "Tab") {
    const scanned = buffer.length >= 6 && /[0-9]/.test(buffer);
    // Второй случай: сканер жмёт Enter с задержкой, когда код уже принят.
    if (scanned || (e.key === "Enter" && now - finished < 400)) {
      e.preventDefault();
      e.stopPropagation();
    }
    if (scanned) finish(); else reset();
    return;
  }
  const c = symbol(e);
  if (!c) {
    if (e.key !== "Shift") reset();
    return;
  }
  if (!buffer) {
    const el = document.activeElement;
    origin = el?.matches("input, select, textarea") ? { element: el, value: el.value } : null;
  }
  buffer += c;
  last = now;
  // Сканер, который не жмёт Enter.
  clearTimeout(timer);
  timer = setTimeout(() => (/^[0-9]{8,}$/.test(buffer) ? finish() : reset()), 150);
}, true);
