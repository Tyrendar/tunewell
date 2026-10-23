import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import App from "./App";
import { platform } from "./platform";
import "./index.css";

// Android-only styling (index.css) hangs off this.
if (platform.isAndroid) document.documentElement.dataset.platform = "android";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
