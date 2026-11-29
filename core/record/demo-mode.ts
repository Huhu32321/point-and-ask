/**
 * ?demo=1 for screen recording: hides `.debug` elements, enlarges type, and gives you
 * caption(text) for the English subtitle bar.
 *
 *   const demo = initDemoMode();
 *   demo.caption("The model hides the bystander's face", 3000);
 *
 * Also: press "c" in demo mode to clear the caption; captions can be scripted with
 * ?demo=1&captions=Problem|Interaction|Result  (advance with the → key).
 */
export interface DemoMode {
  isDemo: boolean;
  caption(text: string, ms?: number): void;
  clearCaption(): void;
}

export function initDemoMode(loc: Location = window.location): DemoMode {
  const params = new URLSearchParams(loc.search);
  const isDemo = params.get("demo") === "1";
  let bar: HTMLDivElement | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const ensureBar = () => {
    if (!bar) {
      bar = document.createElement("div");
      bar.className = "uk-caption";
      bar.setAttribute("aria-live", "polite");
      document.body.append(bar);
    }
    return bar;
  };
  const clearCaption = () => bar?.classList.remove("show");
  const caption = (text: string, ms?: number) => {
    if (!isDemo) return;
    const b = ensureBar();
    b.textContent = text;
    b.classList.add("show");
    clearTimeout(timer);
    if (ms) timer = setTimeout(clearCaption, ms);
  };

  if (isDemo) {
    document.documentElement.classList.add("demo");
    const script = params.get("captions")?.split("|").filter(Boolean) ?? [];
    let i = -1;
    window.addEventListener("keydown", (e) => {
      if ((e.target as HTMLElement)?.closest?.("input, textarea, select")) return;
      if (e.key === "c") clearCaption();
      if (e.key === "ArrowRight" && script.length) {
        i = Math.min(i + 1, script.length - 1);
        caption(script[i]);
      }
    });
  }
  return { isDemo, caption, clearCaption };
}
