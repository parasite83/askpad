import { render } from "preact";
import { App } from "./app.js";
import "./styles.css";

try {
  const theme = localStorage.getItem("askpad:theme");
  if (theme === "light" || theme === "dark") document.documentElement.dataset.theme = theme;
} catch {
  /* follow the system */
}

render(<App />, document.getElementById("app")!);
