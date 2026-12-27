// The phone page's entry (`dist/phone`): a small page of its own, with none
// of the app's store or bridge. It wears the app's Light or Carbon, as the
// phone is light or dark.
import { createRoot } from "react-dom/client";

import "../styles/tokens.css";
import "./phone.scss";
import { PhoneApp } from "./PhoneApp.tsx";

const dark = window.matchMedia("(prefers-color-scheme: dark)");
const wear = () => (document.documentElement.dataset.theme = dark.matches ? "carbon" : "light");
wear();
dark.addEventListener("change", wear);

createRoot(document.getElementById("root")!).render(<PhoneApp />);
