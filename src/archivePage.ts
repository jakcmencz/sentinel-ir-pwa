// Only explicit pagination moves focus. Filtering and background renders must
// leave the user's current control alone.
export function focusArchivePage(list: HTMLElement): void {
  const first = list.querySelector<HTMLElement>("li");
  if (!first) return;
  first.tabIndex = -1;
  first.focus({ preventScroll: true });
  first.scrollIntoView({ block: "start", inline: "nearest" });
}
