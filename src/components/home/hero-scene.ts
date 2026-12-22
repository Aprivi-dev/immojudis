import {
  ceilingFigure,
  DOT_COLORS,
  DOT_COUNT,
  franceFigure,
  pageFigure,
  spread,
  valueFigure,
  valueTones,
  type Dot,
  type DotTone,
  type Figure,
  type HeroFigureName,
  type Zone,
} from "./hero-figures";
import { BORDEAUX, PAINTING_SIZE, SCREEN_DOTS } from "./hero-outlines";
import type { HomeExample } from "./home-example";
import { approach, clamp, isPinned, mix, smooth } from "./scene-motion";
import type { Scene } from "./use-scene";

/** Durée du vol des points de l'écran jusqu'au point d'interrogation du titre. */
const BIRTH_MS = 1_900;
/** Entre deux gestes, les points scintillent à 30 images par seconde : moins de travail, même effet. */
const IDLE_FRAME_MS = 30;
/** Au-delà de cette durée moyenne par image, l'appareil peine : la scène s'allège. */
const SLOW_FRAME_MS = 40;
const POINTER_REACH_PX = 84;
/** Sur écran étroit, la figure tient entre le texte et la tête de la Justice : écarts et hauteur (px). */
const BELOW_TEXT = 18;
const ABOVE_HEAD = 10;
const LEAST_FIGURE = 90;

/** Un hasard fixe par point : la nuée vole de la même façon à chaque visite. */
const SCATTER = Array.from({ length: DOT_COUNT }, (_, index) => {
  const value = Math.sin(index * 127.1 + 3.7) * 43_758.5453;
  return value - Math.floor(value);
});

/** Tous les points à leur place sur l'écran de l'ordinateur. */
const ON_SCREEN: Figure = Array.from({ length: DOT_COUNT }, () => null);

/** Entre deux temps (0 à 1) : les points et la peinture partent et arrivent ensemble. */
const passage = (share: number) => smooth(clamp((share - 0.2) / 0.62));

const screenDot = (index: number) => SCREEN_DOTS[index % SCREEN_DOTS.length] ?? [0, 0];

/**
 * Le premier écran et ses quatre temps : les points de l'écran de la Justice forment le point
 * d'interrogation du titre, puis, au fil du défilement, la figure que chaque temps demande. Les
 * éléments viennent du rendu serveur (`HomeHero`, attributs `data-hero` et `data-figure`).
 *
 * Si la scène n'est pas épinglée (`isPinned`), le texte est posé et les points restent à l'écran.
 */
export function createHeroScene(root: HTMLElement, example: HomeExample): Scene {
  const find = (name: string) => root.querySelector<HTMLElement>(`[data-hero="${name}"]`);
  const stage = find("stage");
  const opening = find("opening");
  const mark = find("mark");
  const painting = find("painting");
  const beats = [...root.querySelectorAll<HTMLElement>('[data-hero="beat"]')];
  const canvas = root.querySelector("canvas");
  const context = canvas?.getContext("2d");
  if (!stage || !opening || !mark || !painting || !canvas || !context) return { draw: () => false };

  const tones = valueTones(example);
  const cssValue = (variable: string) => getComputedStyle(root).getPropertyValue(variable).trim();
  const paper = cssValue("--background");
  const ink = cssValue(DOT_COLORS.ink);
  const accent = cssValue(DOT_COLORS.works);
  /** Rouge, vert et bleu de chaque sorte de point, pour passer d'une couleur à l'autre en vol. */
  const rgb = Object.fromEntries(
    Object.entries(DOT_COLORS).map(([tone, variable]) => {
      // La toile rend toute couleur opaque sous la forme « #rrggbb ».
      context.fillStyle = cssValue(variable);
      const hex = String(context.fillStyle);
      return [tone, [1, 3, 5].map((start) => parseInt(hex.slice(start, start + 2), 16))];
    }),
  ) as unknown as Record<DotTone, readonly [number, number, number]>;
  const listeners = new AbortController();
  const pointer = { x: -999, y: -999 };
  let animated = false;
  let narrow = false;
  let width = 0;
  let height = 0;
  let frame = { left: 0, top: 0, scale: 1 };
  let shift = { x: 0, y: 0 };
  let figures: Figure[] = [];
  /** La ville de l'exemple sur la carte, et le temps où la carte paraît. */
  let city = { x: 0, y: 0, step: 0 };
  let font = "";
  let progress = 0;
  let lettersReady = false;
  let birthStart = 0;
  let painted = 0;
  let frameAverage = 16;
  let light = false;

  const zoneOf = (beat: HTMLElement, reach: number): Zone => {
    if (narrow) {
      return {
        left: beat.offsetLeft,
        right: width - beat.offsetLeft,
        top: beat.offsetTop + beat.offsetHeight + BELOW_TEXT,
        // La peinture descend de `shift.y` : la figure s'arrête au-dessus de la tête de la Justice.
        bottom: frame.top + shift.y - ABOVE_HEAD,
        narrow,
      };
    }
    return {
      left: beat.offsetLeft + beat.offsetWidth + 30,
      right: frame.left + painting.offsetWidth * reach + shift.x,
      top: 100,
      bottom: height - 46,
      narrow,
    };
  };

  const figureOf: Record<HeroFigureName, (beat: HTMLElement, step: number) => Figure> = {
    france: (beat, step) => {
      const france = franceFigure(zoneOf(beat, 0.29));
      city = { ...france.city, step };
      return france.figure;
    },
    page: (beat) => pageFigure(zoneOf(beat, 0.262)),
    value: (beat) => valueFigure(zoneOf(beat, 0.262), tones),
    ceiling: (beat) => ceilingFigure(zoneOf(beat, 0.262), tones),
  };

  /** Le point d'interrogation du titre, à sa place et à sa taille réelles, rempli de points. */
  const markFigure = (): Figure => {
    const style = getComputedStyle(mark);
    const size = parseFloat(style.fontSize);
    const sheet = document.createElement("canvas");
    const sheetWidth = (sheet.width = Math.ceil(size * 0.8));
    const sheetHeight = (sheet.height = Math.ceil(size * 1.3));
    const pen = sheet.getContext("2d", { willReadFrequently: true });
    if (!pen || !size) return ON_SCREEN;
    pen.font = `${style.fontWeight} ${size}px ${style.fontFamily}`;
    pen.fillText("?", size * 0.1, size);
    const pixels = pen.getImageData(0, 0, sheetWidth, sheetHeight).data;
    // La ligne de base du signe : le bas d'une boîte vide posée à côté de lui.
    const probe = document.createElement("span");
    probe.style.cssText = "display:inline-block;width:0;height:0";
    mark.append(probe);
    const here = canvas.getBoundingClientRect();
    const baseline = probe.getBoundingClientRect().bottom - here.top;
    probe.remove();
    const left =
      mark.getBoundingClientRect().left - here.left + pen.measureText("\u00a0").width * 0.55;
    for (let step = 2.2; ; step += 0.2) {
      const dots: Dot[] = [];
      for (let y = step / 2; y < sheetHeight; y += step)
        for (let x = step / 2; x < sheetWidth; x += step)
          if ((pixels[(Math.floor(y) * sheetWidth + Math.floor(x)) * 4 + 3] ?? 0) > 110)
            dots.push({
              x: left + x - size * 0.1,
              y: baseline + y - size,
              size: step * 0.72,
              tone: "ink",
            });
      if (dots.length > SCREEN_DOTS.length) continue;
      // La première moitié des points reste sur l'écran, l'autre dessine le signe.
      return [...SCREEN_DOTS.map(() => null), ...spread(dots, SCREEN_DOTS.length)];
    }
  };

  const measure = (fontsReady: boolean) => {
    lettersReady = fontsReady;
    animated = isPinned(stage);
    width = canvas.clientWidth;
    height = canvas.clientHeight;
    narrow = cssValue("--figures") === "below";
    font = getComputedStyle(root).fontFamily;
    const density = light ? 1 : Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.round(width * density);
    canvas.height = Math.round(height * density);
    context.setTransform(density, 0, 0, density, 0, 0);
    frame = {
      left: painting.offsetLeft,
      top: painting.offsetTop,
      scale: painting.offsetWidth / PAINTING_SIZE.width,
    };
    // Sur écran étroit, la peinture descend de moitié, et assez pour la figure du texte le plus long.
    const lowestText = Math.max(...beats.map((beat) => beat.offsetTop + beat.offsetHeight));
    shift = narrow
      ? {
          x: 0,
          y: Math.max(
            painting.offsetHeight * 0.52,
            lowestText + BELOW_TEXT + LEAST_FIGURE + ABOVE_HEAD - frame.top,
          ),
        }
      : { x: painting.offsetWidth * 0.25, y: 0 };
    painted = 0;
    if (!animated) {
      progress = 0;
      figures = [ON_SCREEN];
      for (const element of [opening, painting, ...beats]) {
        element.style.opacity = "";
        element.style.transform = "";
        element.style.pointerEvents = "";
      }
      return;
    }
    // Le titre se mesure à sa place de départ.
    opening.style.transform = "";
    figures = [
      lettersReady ? markFigure() : ON_SCREEN,
      ...beats.map((beat, index) =>
        figureOf[beat.dataset.figure as HeroFigureName](beat, index + 1),
      ),
    ];
  };

  /** Le texte et la peinture suivent le défilement ; `step` : 0 pour le titre, 1 pour le premier temps… */
  const placeTexts = (step: number) => {
    const share = passage(step);
    const offset = { x: shift.x * share, y: shift.y * share };
    painting.style.transform = `translate(${offset.x}px, ${offset.y}px)`;
    const title = clamp(1 - (step - 0.16) / 0.3);
    opening.style.opacity = String(title);
    opening.style.transform = `translateY(${(title - 1) * 46}px)`;
    opening.style.pointerEvents = title > 0.6 ? "" : "none";
    beats.forEach((beat, index) => {
      const distance = step - (index + 1);
      const last = index === beats.length - 1;
      const shown = last && distance > 0 ? 1 : clamp(1 - (Math.abs(distance) - 0.2) / 0.2);
      beat.style.opacity = String(shown);
      beat.style.pointerEvents = shown > 0.6 ? "auto" : "none";
    });
    return offset;
  };

  const drawDots = (step: number, birth: number, seconds: number, offset: typeof shift) => {
    context.clearRect(0, 0, width, height);
    const from = Math.min(Math.max(figures.length - 2, 0), Math.floor(step));
    const flight = passage(step - from);
    const start = figures[from] ?? ON_SCREEN;
    const end = figures[from + 1];
    const still = !animated || light;
    const screenSize = Math.max(1.5, 4.3 * frame.scale);
    const here = canvas.getBoundingClientRect();
    const mouse = { x: pointer.x - here.left, y: pointer.y - here.top };
    let color = "";

    const home = (index: number): Dot => {
      const [x, y] = screenDot(index);
      // Une vague lente parcourt l'écran de l'ordinateur.
      const glow = still ? 1 : 0.8 + 0.34 * Math.sin(seconds * 2.3 - (x * 0.6 + y) * 0.017);
      return {
        x: frame.left + x * frame.scale + offset.x,
        y: frame.top + y * frame.scale + offset.y,
        size: screenSize * glow,
        tone: "screen",
      };
    };
    /** Le point quitte l'écran pour le titre, à l'ouverture de la page. */
    const born = (target: Dot, index: number): Dot => {
      const scatter = SCATTER[index] ?? 0;
      const share = smooth(clamp(birth * 1.5 - scatter * 0.5));
      if (share >= 1)
        return still
          ? target
          : {
              ...target,
              x: target.x + Math.sin(seconds * 1.4 + target.y * 0.05) * 0.6,
              y: target.y + Math.cos(seconds * 1.1 + target.x * 0.05) * 0.6,
            };
      const source = home(index);
      const bow = Math.sin(share * Math.PI) * 70 * (scatter - 0.2);
      return {
        x: mix(source.x, target.x, share) - bow,
        y: mix(source.y, target.y, share) - bow,
        size: mix(screenSize, target.size, share),
        tone: share > 0.12 ? "ink" : "screen",
      };
    };

    for (let index = 0; index < DOT_COUNT; index += 1) {
      const scatter = SCATTER[index] ?? 0;
      const startDot = start[index];
      const a = !startDot ? home(index) : from === 0 ? born(startDot, index) : startDot;
      let { x, y, size } = a;
      let [red, green, blue] = rgb[a.tone];
      let hollow = a.tone === "margin";
      const share =
        end && flight > 0
          ? smooth(clamp(flight * 1.5 - (scatter * 0.25 + (index / DOT_COUNT) * 0.25)))
          : 0;
      if (end && share > 0) {
        const endDot = end[index];
        const b = endDot ?? home(index);
        const bow = Math.sin(share * Math.PI) * (scatter - 0.5) * 130;
        x = mix(a.x, b.x, share) + bow * 0.7;
        y = mix(a.y, b.y, share) - Math.abs(bow);
        size = mix(a.size, b.size, share);
        // Clair sur l'écran noir, sombre sur le papier : la couleur change au bord de l'écran.
        const tint = !startDot ? clamp(share * 7) : !endDot ? clamp((share - 0.88) * 9) : share;
        const target = rgb[b.tone];
        red = mix(red, target[0], tint);
        green = mix(green, target[1], tint);
        blue = mix(blue, target[2], tint);
        hollow = (hollow && share < 0.4) || (b.tone === "margin" && share > 0.6);
      }
      if (animated) {
        // Les points s'écartent sous le curseur.
        const dx = x - mouse.x;
        const dy = y - mouse.y;
        const distance = Math.hypot(dx, dy);
        if (distance > 1 && distance < POINTER_REACH_PX) {
          const push = ((1 - distance / POINTER_REACH_PX) ** 2 * 20) / distance;
          x += dx * push;
          y += dy * push;
        }
      }
      const next = `rgb(${red | 0},${green | 0},${blue | 0})`;
      if (hollow) {
        context.strokeStyle = next;
        context.lineWidth = 1.6;
        context.strokeRect(x - size / 2 + 0.8, y - size / 2 + 0.8, size - 1.6, size - 1.6);
      } else {
        if (next !== color) context.fillStyle = color = next;
        context.fillRect(x - size / 2, y - size / 2, size, size);
      }
    }
  };

  const drawCity = (alpha: number, seconds: number) => {
    const { x, y } = city;
    const circle = (radius: number) => {
      context.beginPath();
      context.arc(x, y, radius, 0, Math.PI * 2);
    };
    const wave = (seconds * 0.6) % 1;
    context.globalAlpha = alpha;
    context.fillStyle = paper;
    circle(13);
    context.fill();
    context.fillStyle = accent;
    circle(7);
    context.fill();
    context.globalAlpha = alpha * (1 - wave);
    context.strokeStyle = accent;
    context.lineWidth = 2;
    circle(9 + wave * 26);
    context.stroke();
    context.globalAlpha = alpha;
    context.font = `600 15px ${font}`;
    const labelWidth = context.measureText(BORDEAUX.name).width;
    context.fillStyle = paper;
    context.fillRect(x - labelWidth - 30, y - 14, labelWidth + 14, 28);
    context.fillStyle = ink;
    context.textBaseline = "middle";
    context.fillText(BORDEAUX.name, x - labelWidth - 23, y + 1);
    context.globalAlpha = 1;
  };

  /** Défilement (px) entre deux temps de la scène. */
  const stepScroll = () => (root.offsetHeight - stage.offsetHeight) / beats.length;

  const draw = (now: number, elapsed: number): boolean => {
    if (!animated) {
      drawDots(0, 1, 0, { x: 0, y: 0 });
      return false;
    }
    const target = clamp(-root.getBoundingClientRect().top / stepScroll(), 0, beats.length);
    const moving = progress !== target;
    progress = approach(progress, target, elapsed, 75);
    if (lettersReady) birthStart ||= now;
    const birth = birthStart ? clamp((now - birthStart) / BIRTH_MS) : 0;
    frameAverage = mix(frameAverage, elapsed, 0.06);
    if (!light && frameAverage > SLOW_FRAME_MS) {
      light = true;
      measure(lettersReady);
    }
    const busy = moving || birth < 1;
    if (!busy && pointer.x < 0 && now - painted < IDLE_FRAME_MS) return true;
    painted = now;
    const seconds = now / 1000;
    drawDots(progress, birth, seconds, placeTexts(progress));
    const overCity = clamp(1 - (Math.abs(progress - city.step) - 0.1) / 0.16);
    if (overCity > 0) drawCity(overCity, seconds);
    return !light || busy;
  };

  root.addEventListener(
    "pointermove",
    (event) => {
      pointer.x = event.clientX;
      pointer.y = event.clientY;
    },
    { passive: true, signal: listeners.signal },
  );
  root.addEventListener(
    "pointerleave",
    () => {
      pointer.x = pointer.y = -999;
    },
    { signal: listeners.signal },
  );
  // Au clavier, un lien de la scène peut recevoir le focus pendant que son temps est effacé : la page
  // va jusqu'à lui.
  root.addEventListener(
    "focusin",
    (event) => {
      const link = event.target as HTMLElement;
      if (!animated || !link.matches(":focus-visible")) return;
      const step = beats.findIndex((beat) => beat.contains(link)) + 1;
      if (Math.abs(progress - step) > 0.2)
        window.scrollTo({
          top: window.scrollY + root.getBoundingClientRect().top + stepScroll() * step,
        });
    },
    { signal: listeners.signal },
  );

  return { measure, draw, dispose: () => listeners.abort() };
}
