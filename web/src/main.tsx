// The page's start: the sheets, the face, the store, and the first drawing.
import "./styles/tokens.css";
import "./styles/fonts.css";
import "./styles/base.css";
import "./styles/app.css";
import { render } from "preact";
import { httpApi } from "./api";
import { Store } from "./core/store";
import { App } from "./ui/App";

const FACE = '1rem "Inbox Sans"';
const FACE_WAIT_MS = 300;

// The bundled face, if it comes in time: a face that arrived after the first drawing would move every line.
async function faceInTime(): Promise<boolean> {
  const fonts = document.fonts;
  if (fonts === undefined || typeof fonts.load !== "function") return false;
  const late = new Promise<boolean>((resolve) => setTimeout(() => resolve(false), FACE_WAIT_MS));
  const loaded = fonts.load(FACE).then((faces) => faces.length > 0 && faces.every((face) => face.status === "loaded"), () => false);
  return Promise.race([loaded, late]);
}

const store = new Store(httpApi);
const root = document.getElementById("app");

void faceInTime().then((inTime) => {
  if (inTime) document.documentElement.setAttribute("data-faces", "bundled");
  if (root !== null) render(<App store={store} />, root);
  void store.start();
});

// Ask again when the page is looked at again, and once a minute while it is: a host's tag makes that cheap.
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible") void store.refresh();
});
setInterval(() => {
  if (document.visibilityState === "visible") void store.refresh();
}, 60_000);
