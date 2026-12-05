export function FitLines(Region: HTMLElement): () => void {
  const Fit = () => {
    for(const Line of Region.children) {
      const Text = Line.firstElementChild as HTMLElement;
      const Width = Text.offsetWidth;
      Text.style.transform = Width > Line.clientWidth
        ? `scaleX(${Line.clientWidth / Width})` : '';
    }
  };

  new ResizeObserver(Fit).observe(Region);
  document.fonts.addEventListener('loadingdone', Fit);
  return Fit;
}
