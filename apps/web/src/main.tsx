import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App.js";
import { boot } from "./client.js";
import { ensureLocalOcr } from "./vision/ocr.js";
import "./styles.css";

ensureLocalOcr();

void boot();
createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
