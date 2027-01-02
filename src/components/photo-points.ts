/**
 * La photo vient d'arriver : ses points grandissent une fois, puis le masque s'en va. Son élément porte la
 * classe `photo` de `photo-points.module.css`.
 */
export function formInPoints(image: HTMLImageElement) {
  image.dataset.forming = "";
  image.addEventListener("animationend", () => delete image.dataset.forming, { once: true });
}
