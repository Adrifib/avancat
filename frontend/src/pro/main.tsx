import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "@fontsource-variable/plus-jakarta-sans/wght.css";
import "../styles.css";
import "./pro.css";
import "../brand.css";
import ProApp from "./ProApp";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <ProApp />
  </StrictMode>,
);
