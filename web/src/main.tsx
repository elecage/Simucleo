import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { startPwa } from "./PwaUi";
import "./styles.css";
import "./lessons/classroom.css";
import "./share/share.css";
import "./phone/phone.css";
import { lang } from "./i18n";
import { currentView } from "./phone/view";

document.documentElement.lang = lang();

const root = createRoot(document.getElementById("root")!);
// Each screen is its own chunk: a phone does not load the editor.
if (currentView() === "phone") {
  void import("./phone/PhoneApp").then(({ PhoneApp }) => root.render(<StrictMode><PhoneApp /></StrictMode>));
} else {
  void import("./App").then(({ App }) => root.render(<StrictMode><App /></StrictMode>));
  startPwa(); // (The phone screen asks first: it is a large download.)
}
